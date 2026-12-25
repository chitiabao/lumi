from copy import deepcopy

import numpy as np
import pytest
from autograd import grad
from threadpoolctl import threadpool_limits

from engine.design import Design
from engine.device import objective, verify_arrays
from engine.examples import bend, forward, router, splitter, xor
from engine.optimize import fixed_test, optimize
from engine.ports import CaseSolver, layout


def solve(config):
    events = []
    result, arrays = optimize(config, 'design', 'v', 1, events.append, lambda: False)
    assert [e['point'] for e in events] == result['curve']
    assert all(e['point']['structure'] == e['structure'] for e in events)
    verify_arrays(result, arrays)
    return result, arrays


@threadpool_limits.wrap(limits=1, user_api='blas')
def test_total_derivatives():
    c = bend('joint')
    d = Design(c, layout(c))
    solver = CaseSolver(c, c['cases'][0])

    def loss(x):
        return objective(c['objectives'], solver.powers(d.density(x)))

    x = d.initial
    analytic = grad(loss)(x)
    pixels = np.random.default_rng(7).normal(size=x.shape)
    pixels[:2] = 0
    pixels /= np.linalg.norm(pixels)
    for direction in [*np.eye(2, len(x)), pixels]:
        h = 1e-5
        ref = (loss(x + h * direction) - loss(x - h * direction)) / (2 * h)
        assert abs(ref) > 1e-9
        assert analytic @ direction == pytest.approx(ref, rel=1e-3, abs=1e-9)


@pytest.mark.parametrize('mode,lock', [('joint', None), ('geometry', None),
                                       ('geometry', 'widthNm'), ('geometry', 'centerNm')])
def test_bend_trajectory(mode, lock):
    c = bend(mode)
    c['variables'] = [v for v in c['variables'] if v['parameter'] != lock]
    result, data = solve(c)
    design = Design(c, layout(c))
    curve = result['curve']
    start, end = curve[0], curve[-1]
    controls = c['guides'][0]['points'][0]
    assert end['loss'] < start['loss']
    assert all(a != b for a, b in zip(start['valuesNm'], end['valuesNm']))
    assert not np.allclose(data['density'], design.density(design.initial))
    if mode == 'joint':
        assert not np.allclose(data['pixels'], design.pixels(design.initial))
    else:
        np.testing.assert_array_equal(data['pixels'], design.pixels(design.initial))
        if not lock:
            width, center = np.subtract(end['valuesNm'], start['valuesNm'])
            assert abs(center) + abs(width) / 2 >= c['gridNm']
    solver = CaseSolver(c, c['cases'][0])
    for point in curve:
        s = point['structure']
        assert s['ports'] == c['ports']
        current = s['guides'][0]['points'][0]
        if lock:
            assert current[lock] == controls[lock]
        for v, value in zip(c['variables'], point['valuesNm']):
            assert value == current[v['parameter']] and v['lower'] <= value <= v['upper']
        rho = np.reshape(s['mask']['values'], data['density'].shape[::-1]).T
        if mode == 'geometry':
            x = design.from_saved(s['guides'], data['pixels'])
            np.testing.assert_allclose(design.density(x), rho, atol=1e-12)
        if point['iteration'] in (0, 7, 14):
            assert objective(c['objectives'], solver.powers(rho)) == pytest.approx(point['loss'], abs=1e-10)


def test_branch_controls_propagate_to_loss():
    c = splitter((0.7, 0.3))
    c.update(mode='geometry', iterations=8, guides=[], variables=[])
    for label, center in [('A', 1850), ('B', 1250)]:
        c['guides'].append(dict(id=label, start='IN', end=label,
                                points=[dict(xNm=1200, centerNm=center, widthNm=500)]))
        for key, lo, hi in [('widthNm', 400, 750), ('centerNm', center - 200, center + 200)]:
            c['variables'].append(dict(guide=label, point=0, parameter=key, lower=lo, upper=hi, unit='nm'))
    result, _ = solve(c)
    start, end = result['curve'][0], result['curve'][-1]
    assert end['loss'] < start['loss']
    assert all(a != b for a, b in zip(start['valuesNm'], end['valuesNm']))
    assert start['structure']['mask'] != end['structure']['mask']


def test_shutdown_and_no_objectives(monkeypatch):
    c = forward(splitter())
    c['cases'][0]['inputs'][0]['amplitude'] = 0
    c['objectives'][0]['tolerance'] = 1.0
    monkeypatch.setattr('engine.device.make_vjp', lambda *a: pytest.fail('正向任务不应求梯度'))
    r, _ = solve(c)
    assert len(r['curve']) == 1 and not r['curve'][0]['terms'][0]['met']
    r, _ = solve(dict(c, objectives=[]))
    assert not r['curve'][0]['terms'] and 'met' not in r['curve'][0]


def test_cancel_between_cases(monkeypatch):
    seen = []
    original = CaseSolver.solve

    def stop(self, density):
        seen.append(self)
        return original(self, density)

    monkeypatch.setattr(CaseSolver, 'solve', stop)
    with pytest.raises(InterruptedError):
        optimize(forward(xor()), 'task', 'v', 1, lambda e: pytest.fail(), lambda: bool(seen))
    assert len(seen) == 1


def test_reordered_ports_and_case_ids():
    c = forward(splitter((0.2, 0.3, 0.5)))
    renamed = deepcopy(c)
    names = dict(IN='source', A='C', B='top', C='A')
    for p in renamed['ports']:
        p['id'] = names[p['id']]
    renamed['ports'].reverse()
    renamed['cases'][0]['inputs'][0]['port'] = 'source'
    for obj in renamed['objectives']:
        for o in obj['outputs']:
            o['port'] = names[o['port']]
    result, data = solve(c)
    other, arrays = solve(renamed)
    expected = {names[o['port']]: o['power'] for o in result['cases'][0]['outputs']}
    assert {o['port']: o['power'] for o in other['cases'][0]['outputs']} == pytest.approx(expected)
    np.testing.assert_allclose(data['Ey_main'], arrays['Ey_main'], atol=1e-10)
    assert result['curve'][0]['loss'] == pytest.approx(other['curve'][0]['loss'])


def test_swapped_targets():
    c = router()
    for obj in c['objectives']:
        channel = obj['outputs'][0]
        channel['port'] = {'A': 'B', 'B': 'A'}[channel['port']]
    result, arrays = solve(c)
    start, end = result['curve'][0], result['curve'][-1]
    assert end['loss'] < start['loss']
    initial, _ = solve(forward(c))
    assert initial['curve'][0]['loss'] == pytest.approx(start['loss'], abs=1e-7)
    for i, (case, expected) in enumerate(zip(c['cases'], result['cases']), 1):
        request = dict(format=result['format'], structureVersion='v', sequence=i, conditions=case)
        replay = fixed_test(c, arrays['density'], request)['result']
        powers = {(o['port'], o['mode']): o['power'] for o in replay['outputs']}
        assert powers == pytest.approx({(o['port'], o['mode']): o['power'] for o in expected['outputs']})
        for term in end['terms']:
            obj = term['objective']
            if obj['case'] == case['id']:
                channel = obj['outputs'][0]
                assert term['measured'] == pytest.approx([powers[channel['port'], channel['mode']]])
