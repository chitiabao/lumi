from copy import deepcopy
import gzip
import json
from math import pi
from pathlib import Path

import pytest

from engine.chip import simulate
from engine.chip_comparison import compare, validate_result
from engine.chip_templates import template
from engine.routing import key
from schema.chip import ChipComparison, ChipConfig, ChipModel


def test_frozen_sweep_comparison():
    with gzip.open(Path(__file__).with_name('benes_v1.json.gz')) as stream:
        frozen = json.load(stream)
    original = ChipConfig.model_validate(frozen['config'])
    original.control.table = {}
    base = simulate(original)
    for count, passed, failures, loss, xt in [(1, 0, 1806, 6.214, 2.269), (12, 24, 0, 1.808, -26.291)]:
        c = ChipConfig.model_validate(frozen['config'])
        model = ChipModel.model_validate(frozen['model'])
        c.design.models.append(model)
        paths = [f's{s}/c{i}' for s in range(1, 7) for i in (1, 2)][:count]
        c.design.overrides = dict.fromkeys(paths, model.id)
        result = simulate(c)
        result['records'].reverse()
        result['matrices'].reverse()
        report = compare(original, base, c, result, paths, 'fixed')
        assert isinstance(report, ChipComparison) and report.kind == 'fixed', report.reasons
        assert report.before['passed'] == 1 and report.before['failures'] == 1554
        assert report.after['passed'] == passed and report.after['failures'] == failures
        assert report.after['worstLoss']['lossDb'] == pytest.approx(loss, abs=.001)
        assert report.after['worstXt']['xtDb'] == pytest.approx(xt, abs=.001)
        assert sum(report.counts.values()) == len(report.rows) == 2016
        assert report.counts['持续失败'] + report.counts['新增失败'] == failures
        assert report.counts['持续失败'] + report.counts['恢复达标'] == 1554
        for row in report.rows:
            assert 'portPowers' not in row['before'] and 'portPowers' not in row['after']
            assert row['before']['word'] == row['after']['word']


def test_manual_word_overrides_table_and_reroute_is_explicit():
    c = template('benes')
    auto = simulate(c)
    assert compare(c, auto, c, auto, [], 'reroute').kind == 'reroute'
    manual = c.model_copy(deep=True)
    manual.control.table = auto['table']
    manual.control.word = '000000'
    wrong = simulate(manual)
    assert wrong['word'] != auto['word'] and wrong['failures']
    replay = c.model_copy(deep=True)
    replay.control.table = wrong['table']
    repeat = simulate(replay)
    assert compare(manual, wrong, replay, repeat, [], 'fixed').kind == 'fixed'
    assert compare(manual, wrong, c, auto, [], 'fixed').kind == 'incompatible'
    assert compare(manual, wrong, c, auto, [], 'reroute').kind == 'reroute'
    assert compare(manual, wrong, replay, repeat, [], 'reroute').kind == 'incompatible'
    with pytest.raises(ValueError, match='控制'):
        validate_result(manual, auto)


def test_rank_for_untested_target_and_old_evidence():
    c = template('benes')
    result = simulate(c)
    assert validate_result(c, result) is None
    for field in ('test', 'switches'):
        with pytest.raises(ValueError, match='重算'):
            validate_result(c, {k: v for k, v in result.items() if k != field})
    state = next(s for s in result['states'] if s['target'] != c.control.target
                 and s['word'] != result['table'][key(s['target'])])
    state['xtDb'] = -1000.
    with pytest.raises(ValueError, match='控制'):
        validate_result(c, result)


@pytest.mark.parametrize('damage', [
    lambda r: r['test'].update(power=2),
    lambda r: r['switches'].reverse(),
    lambda r: r.update(solver='other'),
    lambda r: r['models']['s1/c1'].update(version='2'),
    lambda r: r['samples'].pop(),
    lambda r: r['matrices'][0]['outputIds'].reverse(),
    lambda r: r['matrices'][0]['powers'][0].reverse(),
    lambda r: r['matrices'].append(r['matrices'][0]),
    lambda r: r['states'].pop(),
    lambda r: r['records'].pop(),
    lambda r: r['records'].__setitem__(1, r['records'][0]),
    lambda r: r['records'][0].update(outputId='OUT2'),
    lambda r: r['records'][0].update(word='000000'),
    lambda r: r['records'][0].update(passed=False),
    lambda r: r['records'][0].update(xtDb=None),
])
def test_invalid_evidence_on_both_sides(damage):
    c = template('benes')
    broken = simulate(c)
    damage(broken)
    with pytest.raises(ValueError):
        validate_result(c, broken)
    report = compare(c, broken, c, broken, [], 'fixed')
    assert report.kind == 'incompatible' and len(report.reasons) == 2 and not report.rows


def test_expanded_conditions_and_display_only_changes():
    c = template('benes')
    base = simulate(c)
    other = c.model_copy(deep=True)
    other.name = '新名称'
    other.view = {'zoom': 4}
    other.design.layout = {'x': 10}
    other.design.circuits[0].instances[0].name = '别名'
    assert compare(c, base, other, simulate(other), [], 'fixed').kind == 'fixed'
    other.control.table = base['table']
    other.design.models[0].params['ratio'] = .49
    report = compare(c, base, other, simulate(other), ['s1/c1'], 'fixed')
    assert report.kind == 'incompatible' and '非目标' in report.reasons[0]
    for change in (lambda x: setattr(x.rules, 'maxLossDb', 4),
                   lambda x: setattr(x.test, 'power', 3),
                   lambda x: setattr(x.design.circuits[1].links[0], 'lengthUm', 1),
                   lambda x: x.design.switches.reverse()):
        candidate = c.model_copy(deep=True)
        change(candidate)
        assert compare(c, base, candidate, simulate(candidate), [], 'fixed').kind == 'incompatible'


def test_single_phase_and_missing_reference():
    c = template('mzi')
    c.control.phases['p'] = pi/2
    result = simulate(c)
    other = c.model_copy(deep=True)
    other.design.models[2].params['lengthUm'] = 1550/4800
    report = compare(c, result, other, simulate(other), ['w'], 'fixed')
    assert report.reference == 'OUT1' and report.rows[0]['deltaPhase'] == 0
    assert abs(report.rows[1]['deltaPhase']) == pytest.approx(pi)
    assert compare(c, result, c, result, [], 'reroute').kind == 'incompatible'
    other.control.phases['p'] = 0
    assert compare(c, result, other, simulate(other), ['w', 'p'], 'fixed').kind == 'incompatible'
    broken = deepcopy(result)
    broken['coherent']['outputs']['OUT1']['power'] = 0
    with pytest.raises(ValueError, match='相干'):
        validate_result(c, broken)
    c.test.inputs.clear()
    dark = simulate(c)
    report = compare(c, dark, c, dark, [], 'fixed')
    assert report.kind == 'fixed' and report.reference == ''
    assert all(r['beforePhase'] is r['afterPhase'] is r['deltaPhase'] is None for r in report.rows)


def test_zero_target_zero_leakage_and_loss_tolerance():
    c = template('benes')
    c.design.models[0].params['ratio'] = 0
    c.test.mode = 'all'
    base = simulate(c)
    paths = [p for p, m in base['models'].items() if m['kind'] == 'coupler']
    for loss, degraded in [(1e-10, 0), (1e-9, 24)]:
        other = c.model_copy(deep=True)
        other.control.table = base['table']
        other.design.models[0].params['lossDb'] = loss
        report = compare(c, base, other, simulate(other), paths, 'fixed')
        assert report.kind == 'fixed', report.reasons
        assert report.counts['仍通过但退化'] == degraded
        assert report.counts['持续失败'] == 72
        assert report.before['worstLoss']['state'] == report.after['worstXt']['state'] == 'zero-target'
        assert all(row['after']['xtDb'] is None for row in report.rows)
        assert all(row['after']['state'] == 'zero-leakage' for row in report.rows if row['after']['passed'])
