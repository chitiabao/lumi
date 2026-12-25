import numpy as np
import pytest
from autograd import grad
from threadpoolctl import threadpool_limits

from engine.examples import router
from engine.ports import CaseSolver, layout
from engine.solver import _project_mode


def straight(material, grid=80):
    config = router()
    config.update(material=material, gridNm=grid, objectives=[], mode='forward', iterations=0)
    config['ports'] = config['ports'][:2]
    config['ports'][1]['centerNm'] = config['ports'][0]['centerNm']
    return config


def bend(g):
    nx, ny = g.shape
    x = (np.arange(nx) + 0.5) / nx
    y = np.arange(ny) + 0.5
    center = ny / 2 + (g.centers['A'] - ny / 2) * (1 - np.cos(np.pi * x[:, None])) / 2
    return np.clip(g.widths['IN'] / (2 * g.grid) + 0.5 - abs(y - center), 0, 1)


def test_structure_and_clearance():
    config = router()
    g = layout(config)
    assert {p: y * g.grid / 1000 for p, y in g.centers.items()} == pytest.approx(dict(IN=1.6, A=2.64, B=0.56))
    assert g.cells == np.prod(g.full_shape)
    for key, value, expected in [('heightUm', 1, 'ports.0.centerNm'), ('minFeatureNm', 50, 'minFeatureNm')]:
        with pytest.raises(ValueError) as error:
            layout({**config, key: value})
        assert error.value.args[0] == expected


@pytest.mark.parametrize('case', router()['cases'])
@pytest.mark.parametrize('material', ['SOI', 'SiN'])
def test_straight_power(material, case):
    s = CaseSolver(straight(material), case)
    g = s.geometry
    params = s.parameters
    assert params['cladIndex'] < params['IN.TE0.modeIndex'] < params['slabIndex'] < params['coreIndex']
    assert g.pml < s.source_x < g.offset[0] < g.full_shape[0] - g.offset[0] < s.monitor_x
    fields = s.sim.solve(s.source)
    _, ey, hz = fields
    mode = s.outputs['A', 'TE0']
    assert params['IN.TE0.referencePower'] > 0
    assert _project_mode(fields, s.source_x - 3, s.dx, *mode) < s.reference_power * 1e-4
    for x in (g.offset[0] - 2, g.full_shape[0] // 2, s.monitor_x):
        flux = 0.25 * s.dx * np.sum(((ey[x - 1] + ey[x]) * hz[x].conj()).real)
        assert flux > 0
        assert flux == pytest.approx(s.reference_power, rel=0.005)
        assert _project_mode(fields, x, s.dx, *mode) == pytest.approx(s.reference_power, rel=0.005)


@pytest.mark.parametrize('case', router()['cases'])
def test_bend_passivity_orientation_and_phase(case):
    config = router()
    cache = {}
    s = CaseSolver(config, case, cache=cache)
    g = s.geometry
    d = bend(g)
    out, field, arrays, balance = s.solve(d)
    a, b = ('A', 'TE0'), ('B', 'TE0')
    assert 0.9 < out[a] <= 1 and 0 <= out[b] < 0.01
    assert abs(balance['residual']) < 1e-10
    assert sum(out.values()) <= balance['netRight'] <= 1
    assert s.powers(d[:, ::-1]) == pytest.approx({a: out[b], b: out[a]}, abs=0.001)
    shifted = dict(case, inputs=[dict(case['inputs'][0], phaseDeg=90)])
    rotated, other, raw, _ = CaseSolver(config, shifted, cache=cache).solve(d)
    assert rotated == pytest.approx(out)
    assert field['component'] == 'Ey' and field['origin'] == 'lower-left'
    assert field['columns'] == g.full_shape[0] - 2 * g.pml
    assert field['rows'] == g.full_shape[1] - 2 * g.pml
    np.testing.assert_allclose(other['intensity'], field['intensity'], atol=1e-12)
    for key in ('Ex', 'Ey', 'Hz'):
        assert arrays[key].shape == g.full_shape
        np.testing.assert_allclose(raw[key], 1j * arrays[key], atol=1e-8)
    p = g.pml
    ey = (arrays['Ey'][p:-p, p:-p] + arrays['Ey'][p - 1:-p - 1, p:-p]) / 2
    np.testing.assert_allclose(field['real'], (ey.real / abs(ey).max()).T.ravel())


@pytest.mark.parametrize('case', router()['cases'])
def test_modal_convergence(case):
    beta = [CaseSolver(straight('SOI', grid), case).parameters['IN.TE0.betaPerM']
            for grid in (80, 40, 20)]
    assert abs(beta[2] - beta[1]) < abs(beta[1] - beta[0])


@threadpool_limits.wrap(limits=1, user_api='blas')
def test_port_gradient():
    config = router()
    s = CaseSolver(config, config['cases'][-1])
    d = np.full(s.geometry.shape, 0.5)
    direction = np.random.default_rng(42).normal(size=d.shape)
    direction /= np.linalg.norm(direction)
    derivative = np.sum(grad(lambda x: s.powers(x)['B', 'TE0'])(d) * direction)
    delta = 1e-4 * direction
    central = (s.powers(d + delta)['B', 'TE0'] - s.powers(d - delta)['B', 'TE0']) / 2e-4
    assert abs(central) > 1e-8
    assert derivative == pytest.approx(central, rel=1e-5)
