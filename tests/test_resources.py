import json
from pathlib import Path

import pytest

from engine import device, resources
from engine.examples import forward, router, splitter, xor
from engine.optimize import optimize, fixed_test
from engine.ports import layout
from engine.resource_samples import configuration as sample
from engine.solver import _WaveguideSolver, _Hz


def test_sample_bounds_and_time_provenance():
    data = json.loads((Path(resources.__file__).parent / 'resource_samples.json').read_bytes())
    for row in data['samples']:
        config = sample(row['kind'], row['gridNm'])
        result = resources.estimate(config)
        assert result.seconds is None and not result.extrapolated
        for interval, value in [(result.peakBytes, row['peakRssBytes']), (result.outputBytes, row['archiveBytes']),
                                (result.writeBytes, row['archiveBytes'] + row['tempBytes'])]:
            assert interval.low <= value <= interval.high, (row['kind'], row['gridNm'], interval, value)
    config = splitter()
    e = resources.estimate(config)
    timings = {resources.timing_key(config, e.workload): [(4620, 76, 3.0)]}
    assert resources.estimate(config, timings=timings).seconds.low > 0
    assert resources.estimate(forward(config), timings=timings).seconds is None
    assert resources.estimate(dict(config, gridNm=25)).extrapolated
    assert resources.estimate(dict(config, gridNm=10)).peakBytes is None
    assert resources.estimate(dict(config, iterations=300)).peakBytes.high < 2 * e.peakBytes.high


def test_three_way_work():
    for grid, cells in [(100, 4690), (80, 6314), (50, 16368), (40, 25256)]:
        c = dict(splitter((.2, .3, .5)), gridNm=grid, iterations=32)
        e = resources.estimate(c)
        assert e.workload.model_dump() == dict(calibrations=3, forward=33, adjoint=32, cellSolves=68 * cells)
    config = router()
    assert resources.estimate(config).workload.cellSolves == 48 * 7752
    assert resources.estimate(config, config['cases'][0]).workload.cellSolves == 4 * 7752


@pytest.mark.parametrize('config', [dict(xor(), iterations=1), sample('multi', 100), forward(splitter())])
def test_observed_solve_counts(monkeypatch, config):
    counts = dict(calibrations=0, forward=0, adjoint=0)
    calibrate, solve, evaluate = _WaveguideSolver._calibrate, _Hz.solve, device._evaluate

    def reference(*args):
        counts['calibrations'] += 1
        return calibrate(*args)

    def field(*args):
        counts['forward'] += 1
        return solve(*args)

    def record(*args):
        pullback, powers = evaluate(*args)

        def backward(seed):
            counts['adjoint'] += 1
            return pullback(seed)
        return backward, powers

    monkeypatch.setattr(_WaveguideSolver, '_calibrate', reference)
    monkeypatch.setattr(_Hz, 'solve', field)
    monkeypatch.setattr(device, '_evaluate', record)
    if config['name'] == '相干 XOR':
        config['cases'].append(dict(config['cases'][1], id='duplicate'))
    _, arrays = optimize(config, 'run', 'v', 1, lambda _: None, lambda: False)
    for case in [None, config['cases'][0], config['cases'][-1]]:
        if case:
            counts.update(calibrations=0, forward=0, adjoint=0)
            fixed_test(config, arrays['density'], dict(conditions=case))
        counts['forward'] -= counts['calibrations']
        e = resources.estimate(config, case)
        assert e.workload.model_dump() == dict(**counts, cellSolves=sum(counts.values()) * layout(config).cells)
        if case:
            assert e.outputBytes.high == e.writeBytes.high == 0


def test_host_detection(tmp_path, monkeypatch):
    path = tmp_path / 'missing'
    snap = resources.snapshot(path)
    assert snap.totalBytes >= snap.availableBytes > 0 and snap.cpuCount and snap.diskFreeBytes
    assert not path.exists()
    for fn in ('virtual_memory', 'cpu_percent', 'disk_usage'):
        monkeypatch.setattr(resources.psutil, fn, lambda *args: (_ for _ in ()).throw(OSError()))
    snap = resources.snapshot(path)
    assert snap.totalBytes is snap.availableBytes is snap.diskFreeBytes is snap.cpuPercent is None


def host(**changes):
    return resources.HostSnapshot(**(dict(sampledAt='now', totalBytes=10**10, availableBytes=10**10,
                                         diskFreeBytes=10**10, cpuCount=8, cpuPercent=99.) | changes))


@pytest.mark.parametrize('ratio,risk', [(.7999999, 'normal'), (.8, 'tight'), (1, 'tight'), (1.000001, 'insufficient')])
@pytest.mark.parametrize('disk', [True, False])
def test_exact_thresholds(disk, ratio, risk):
    c = splitter()
    prediction = resources.estimate(c)
    item = prediction.writeBytes if disk else prediction.peakBytes
    item.high = (9 if disk else 8) * 10**9 * ratio
    d = resources.decide(c, host(), prediction)
    assert d.risk == risk and not d.conservative
    assert d.memory.reserved == 2e9 and d.disk.reserved == 1e9
    if risk != 'normal':
        assert ('结果盘' if disk else '释放内存') in ''.join(d.suggestions)
    assert 'CPU' in ''.join(d.suggestions)


def test_conservative_path_and_recovery():
    from copy import deepcopy
    for c in [dict(splitter(), gridNm=40, iterations=32), dict(router(), iterations=300)]:
        before = deepcopy(c)
        e = resources.estimate(c)
        for h in [host(availableBytes=None), host(diskFreeBytes=None)]:
            d = resources.decide(c, h, e)
            assert d.conservative and d.risk == 'insufficient'
        assert resources.decide(c, host(cpuPercent=None, cpuCount=None), e).risk == 'normal'
        assert resources.decide(c, host(), e.model_copy(update={'peakBytes': None})).conservative
        assert c == before
    c = dict(splitter(), iterations=1)
    e = resources.estimate(c)
    assert resources.decide(c, host(availableBytes=None, diskFreeBytes=0), e).risk == 'insufficient'
    assert resources.decide(c, host(availableBytes=0, diskFreeBytes=None), e).risk == 'insufficient'
    assert resources.decide(c, host(availableBytes=None), e).risk == 'tight'
    assert resources.decide(c, host(), e).risk == 'normal'
    replay = resources.estimate(c, c['cases'][0])
    assert resources.decide(c, host(diskFreeBytes=None), replay, fixed=True).risk == 'normal'
    assert resources.decide(c, host(availableBytes=1), e, options=[]).suggestions[0].startswith('没有')
