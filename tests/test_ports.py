import numpy as np
import pytest
from autograd import grad
from threadpoolctl import threadpool_limits

from engine.ports import CaseSolver, layout, validate_modes


def port(name, side, center, width=480, modes=('TE0',)):
    return dict(id=name, side=side, centerNm=center, widthNm=width, modes=list(modes))


def excitation(name, amplitude=1, phase=0, mode='TE0'):
    return dict(port=name, mode=mode, amplitude=amplitude, phaseDeg=phase)


def case(*inputs, normalization='incident'):
    return dict(id='trial', wavelength=1550, inputs=list(inputs), normalization=normalization)


CONFIG = dict(material='SOI', thicknessNm=220, widthUm=2.4, heightUm=3.2,
              gridNm=80, minFeatureNm=100,
              ports=[port('low', 'left', 960), port('high', 'left', 2240), port('out', 'right', 1600)])
OUT = ('out', 'TE0')


def junction(g):
    x = (np.arange(g.shape[0]) + 0.5) / g.shape[0]
    y = np.arange(g.shape[1]) + 0.5
    offset = 4 * (1 + np.cos(np.pi * x[:, None]))
    return np.clip(3.5 - abs(abs(y - 20) - offset), 0, 1)


def test_layout_and_cutoff():
    config = dict(CONFIG, ports=[port('low', 'left', 971, 450), port('out', 'right', 1600, 800)])
    g = layout(config)
    assert g.cells == np.prod(g.full_shape)
    assert g.profile('low').sum() * g.grid == pytest.approx(450)
    assert g.profile('out').sum() * g.grid == pytest.approx(800)
    for key, value, expected in [('gridNm', 130, 'minFeatureNm'), ('widthUm', 0.1, 'widthUm'),
                                 ('heightUm', 1, 'ports.0.centerNm')]:
        with pytest.raises(ValueError) as error:
            layout(dict(CONFIG, **{key: value}))
        assert error.value.args[0] == expected
    for key, value in [('widthNm', 300), ('centerNm', 1540)]:
        ports = CONFIG['ports'].copy()
        ports[1] = dict(ports[1], **{key: value})
        with pytest.raises(ValueError) as error:
            layout(dict(CONFIG, ports=ports))
        assert error.value.args[0] == f'ports.1.{key}'
    config['cases'] = [case(excitation('low'))]
    config['ports'][1].update(widthNm=320, modes=['TE0', 'TE1'])
    with pytest.raises(ValueError, match='截止') as error:
        validate_modes(config, layout(config))
    assert error.value.args[0] == 'ports.1.modes'


@pytest.mark.parametrize('mode,other', [('TE0', 'TE1'), ('TE1', 'TE0')])
def test_straight_modes_and_phase(mode, other):
    config = dict(CONFIG, ports=[port(name, side, 1600, 800, ('TE0', 'TE1'))
                                 for name, side in [('in', 'left'), ('out', 'right')]])
    cache = {}
    s = CaseSolver(config, case(excitation('in', 2, 0, mode)), cache=cache)
    g = s.geometry
    p = g.offset[1]
    d = np.tile(g.profile('in')[p:-p], (g.shape[0], 1))
    powers, field, raw, balance = s.solve(d)
    assert s.reference_power == s.incident_power == 4
    assert s.parameters['in.TE0.modeIndex'] > s.parameters['in.TE1.modeIndex']
    assert powers['out', mode] == pytest.approx(1, abs=1e-10)
    assert powers['out', other] < 1e-12
    assert balance['netRight'] == pytest.approx(1, abs=1e-5)
    assert abs(balance['residual']) < 1e-10
    rotated = CaseSolver(config, case(excitation('in', 2, 90, mode)), cache=cache)
    assert len(cache) == 2
    outputs, display, arrays, _ = rotated.solve(d)
    assert outputs == pytest.approx(powers)
    np.testing.assert_allclose(display['intensity'], field['intensity'], atol=1e-12)
    for key in raw:
        np.testing.assert_allclose(arrays[key], 1j * raw[key], atol=1e-8)


def test_checkpoint_between_calibrations():
    cache = {}

    def checkpoint():
        if cache:
            raise InterruptedError

    with pytest.raises(InterruptedError):
        CaseSolver(CONFIG, case(excitation('low')), checkpoint, cache=cache)
    assert len(cache) == 1


def test_coherent_junction():
    d = junction(layout(CONFIG))
    cache = {}

    def run(low, high, phase=0):
        inputs = [excitation('low', low), excitation('high', high, phase)]
        solver = CaseSolver(CONFIG, case(*inputs, normalization='single'), cache=cache)
        assert solver.reference_power == 1
        power, _, raw, balance = solver.solve(d)
        assert abs(balance['residual']) < 1e-10
        assert power[OUT] <= solver.incident_power + 1e-5
        return power[OUT], raw

    a, left = run(1, 0)
    b, right = run(0, 1)
    bright, summed = run(1, 1)
    dark, difference = run(1, 1, 180)
    assert a == pytest.approx(b, rel=1e-6)
    assert a > 0.1 and dark < 1e-10
    assert bright == pytest.approx(4 * a, rel=1e-6)
    for key in left:
        np.testing.assert_allclose(summed[key], left[key] + right[key], atol=1e-8)
        np.testing.assert_allclose(difference[key], left[key] - right[key], atol=1e-8)


@pytest.mark.parametrize('normalization', ['single', 'incident'])
def test_zero_input(normalization):
    s = CaseSolver(CONFIG, case(excitation('low', 0), excitation('high', 0), normalization=normalization))
    assert s.incident_power == 0 and s.reference_power == 1
    d = junction(s.geometry)
    power, field, raw, balance = s.solve(d)
    assert power == {OUT: 0} and not any(balance.values())
    assert not any(field['real']) and not any(field['intensity'])
    assert all(not array.any() for array in raw.values())
    assert not grad(lambda x: s.powers(x)[OUT])(d).any()


@threadpool_limits.wrap(limits=1, user_api='blas')
def test_case_gradient():
    s = CaseSolver(CONFIG, case(excitation('low'), excitation('high', 0.5, 60)))
    d = np.full(s.geometry.shape, 0.5)
    direction = np.random.default_rng(42).normal(size=d.shape)
    direction /= np.linalg.norm(direction)
    derivative = np.sum(grad(lambda x: s.powers(x)[OUT])(d) * direction)
    delta = 1e-4 * direction
    central = (s.powers(d + delta)[OUT] - s.powers(d - delta)[OUT]) / 2e-4
    assert abs(central) > 1e-8
    assert derivative == pytest.approx(central, rel=1e-5)
