import json
from copy import deepcopy

import numpy as np
import pytest
from autograd import grad
from threadpoolctl import threadpool_limits

from engine.device import objective
from engine.examples import router
from engine.optimize import _projection, fixed_test, optimize
from engine.ports import CaseSolver, layout


@threadpool_limits.wrap(limits=1, user_api='blas')
def test_directional_derivative():
    config = router()
    shape = layout(config).shape
    project = _projection(shape, config['minFeatureNm'] / config['gridNm'])
    np.testing.assert_allclose(project(np.full(shape, 0.5)), 0.5)
    solvers = [(CaseSolver(config, case), [o for o in config['objectives'] if o['case'] == case['id']])
               for case in config['cases']]

    def loss(values):
        density = project(values)
        return sum(objective(terms, solver.powers(density)) for solver, terms in solvers)

    rng = np.random.default_rng(7)
    values = rng.uniform(0.45, 0.55, shape)
    direction = rng.normal(size=shape)
    direction /= np.linalg.norm(direction)
    step = 1e-4
    central = (loss(values + step * direction) - loss(values - step * direction)) / (2 * step)
    derivative = np.sum(grad(loss)(values) * direction)
    assert abs(central) > 1e-9
    assert derivative == pytest.approx(central, rel=1e-3, abs=1e-9)


def test_repeatable_optimization_and_fixed_phase():
    config = router()
    events = []
    result, arrays = optimize(config, 'task', 'v1', 2, events.append, lambda: False)
    repeat, data = optimize(config, 'task', 'v1', 2, lambda payload: None, lambda: False)
    json.dumps(result, allow_nan=False)
    assert result['metadata']['seed'] == repeat['metadata']['seed']
    np.testing.assert_allclose(arrays['density'], data['density'], atol=1e-10)
    curve = result['curve']
    assert [e['iteration'] for e in events] == list(range(config['iterations'] + 1))
    assert [e['point'] for e in events] == curve
    assert [e['log'] for e in events] == result['logs']
    assert all(e['format'] == 'photonic-v1' for e in events)
    assert curve[-1]['loss'] < curve[0]['loss']
    assert events[-1]['structure'] == result['structure']
    assert result['structure']['mask']['values'] == arrays['density'].T.ravel().tolist()
    for start, end in zip(curve[0]['terms'], curve[-1]['terms']):
        if end['objective']['kind'] == 'min':
            assert end['measured'][0] > start['measured'][0]
    for case, expected in zip(config['cases'], result['cases']):
        assert np.iscomplexobj(arrays[f"Ey_{case['id']}"])
        assert abs(expected['balance']['residual']) < 1e-10
        assert expected['total'] <= expected['balance']['netRight'] <= 1
        conditions = deepcopy(case)
        conditions['inputs'][0]['phaseDeg'] = 90
        request = dict(format=result['format'], structureVersion='v1', sequence=1, conditions=conditions)
        shifted = fixed_test(config, arrays['density'], request)['result']
        np.testing.assert_allclose([o['power'] for o in shifted['outputs']],
                                   [o['power'] for o in expected['outputs']], atol=1e-8)
        np.testing.assert_allclose(shifted['field']['intensity'], expected['field']['intensity'], atol=1e-8)
        assert not np.allclose(shifted['field']['real'], expected['field']['real'])


def test_cancellation_between_cases(monkeypatch):
    calls = []

    def powers(self, density):
        calls.append(self)
        return {channel: density[0, i] for i, channel in enumerate(self.outputs)}

    monkeypatch.setattr(CaseSolver, 'powers', powers)
    with pytest.raises(InterruptedError):
        optimize(router(), 'task', 'v1', 2, lambda event: pytest.fail(), lambda: bool(calls))
    assert len(calls) == 1
