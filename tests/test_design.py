import autograd.numpy as anp
import numpy as np
import pytest
from autograd import grad

from engine.design import Design
from engine.optimize import _projection


class Layout:
    shape = (21, 24)
    grid = 50
    offset = (2, 3)

    def profile(self, port):
        y = np.arange(30) - self.offset[1] - {'L': 12, 'R': 12, 'B': 4}[port]
        return np.maximum(0, np.minimum(y + 1, 2.25) - np.maximum(y, -2.25))


def config(mode='joint'):
    ports = [dict(id=name, side='left' if name == 'L' else 'right', centerNm=center,
                  widthNm=225, modes=['TE0']) for name, center in [('L', 600), ('R', 600), ('B', 200)]]
    guide = dict(id='bend', start='L', end='R', points=[dict(xNm=525, centerNm=675, widthNm=255)])
    variables = [dict(guide='bend', point=0, parameter=key, lower=lo, upper=hi, unit='nm')
                 for key, lo, hi in [('widthNm', 200, 350), ('centerNm', 450, 850)]]
    return dict(mode=mode, gridNm=50, seed=13, minFeatureNm=100, ports=ports, guides=[guide],
                variables=variables if mode in ('geometry', 'joint') else [])


def mask(data):
    return dict(columns=21, rows=24, values=data.T.ravel().tolist())


def test_joint_mask_gradients_and_roundtrip():
    cfg = config()
    design = Design(cfg, Layout())
    x = design.initial
    weights = np.random.default_rng(7).normal(size=Layout.shape)

    def scalar(z):
        return anp.sum(design.density(z) * weights)

    derivative = grad(scalar)(x)
    for index in [0, 1, 12]:
        step = np.zeros_like(x)
        step[index] = 1e-6
        numerical = (scalar(x + step) - scalar(x - step)) / 2e-6
        assert abs(numerical) > 1e-6
        np.testing.assert_allclose(derivative[index], numerical, rtol=1e-3, atol=1e-9)
    changed = np.linspace(0.1, 0.9, x.size)
    guides, pixels = design.guides(changed), design.pixels(changed)
    rebuilt = Design(cfg, Layout())
    saved = rebuilt.from_saved(guides, pixels)
    np.testing.assert_allclose(saved, changed)
    np.testing.assert_allclose(rebuilt.density(saved), design.density(changed))
    assert cfg['guides'][0]['points'][0]['centerNm'] == 675
    pixels[10, 12] = 1
    with pytest.raises(ValueError, match='pixels'):
        rebuilt.from_saved(guides, pixels)
    guides[0]['points'][0]['xNm'] += 1
    with pytest.raises(ValueError, match='guides'):
        rebuilt.from_saved(guides, design.pixels(changed))


@pytest.mark.parametrize('locked', [0, 1])
def test_locked_parameter_fixed_pixels_and_endpoints(locked):
    cfg = config('geometry')
    fixed = cfg['variables'].pop(locked)['parameter']
    var = cfg['variables'][0]
    base = np.zeros(Layout.shape)
    base[3, 1] = 0.37
    design = Design(dict(cfg, initialMask=mask(base)), Layout())
    assert design.initial.shape == (1,)
    for x, bound in [(np.zeros(1), 'lower'), (np.ones(1), 'upper')]:
        point = design.guides(x)[0]['points'][0]
        assert point[fixed] == cfg['guides'][0]['points'][0][fixed]
        assert point[var['parameter']] == var[bound]
        np.testing.assert_array_equal(design.pixels(x), base)
        density = design.density(x)
        assert density[3, 1] == 0.37
        assert np.all((0 <= density) & (density <= 1))
        for edge, port in [(0, 'L'), (-1, 'R')]:
            np.testing.assert_array_equal(density[edge], Layout().profile(port)[3:-3])
    assert not np.allclose(design.density(np.zeros(1)), design.density(np.ones(1)))


@pytest.mark.parametrize('mode', ['forward', 'geometry', 'topology', 'joint'])
def test_mode_requires_matching_freedom(mode):
    cfg = config(mode)
    cfg['variables'] = [] if cfg['variables'] else config()['variables']
    with pytest.raises(ValueError, match='variables'):
        Design(cfg, Layout())


def test_branch_union_preserves_shared_port():
    cfg = config('forward')
    cfg['guides'].append(dict(id='branch', start='L', end='B', points=[]))
    design = Design(cfg, Layout())
    assert design.initial.size == 0
    density = design.density(design.initial)
    profile = Layout().profile
    np.testing.assert_array_equal(density[0], profile('L')[3:-3])
    np.testing.assert_array_equal(density[-1], (profile('R') + profile('B'))[3:-3])
    assert density.max() == 1


def test_forward_raw_mask_and_topology_original_projection():
    data = np.random.default_rng(4).uniform(size=Layout.shape)
    cfg = dict(config('forward'), guides=[], initialMask=mask(data))
    design = Design(cfg, Layout())
    np.testing.assert_array_equal(design.density(design.initial), data)
    cfg['mode'] = 'topology'
    design = Design(cfg, Layout())
    np.testing.assert_array_equal(design.initial, data.ravel())
    np.testing.assert_allclose(design.density(design.initial), _projection(Layout.shape, 2)(data))
    del cfg['initialMask']
    design = Design(cfg, Layout())
    expected = np.random.default_rng(13).uniform(0.45, 0.55, Layout.shape)
    np.testing.assert_array_equal(design.pixels(design.initial), expected)


def test_joint_protects_entire_reachable_envelope_and_respects_density_bounds():
    cfg = dict(config(), densityLower=0.2, densityUpper=0.7)
    design = Design(cfg, Layout())
    x = np.zeros_like(design.initial)
    y = x.copy()
    y[2:] = 1
    assert design.pixels(x)[10, 1] == 0.2
    assert design.pixels(y)[10, 1] == 0.7
    for values in (x, y):
        assert design.density(values)[10, 19] == 0
        values[:2] = 1
        assert design.density(values)[10, 19] == 1
        np.testing.assert_array_equal(design.density(values)[0, 9:15], Layout().profile('L')[12:18])
    area = np.zeros(Layout.shape)
    area[10, 19] = 1
    with pytest.raises(ValueError, match='topologyMask.values.409'):
        Design(dict(cfg, topologyMask=mask(area)), Layout())
    area[10, 19] = 0
    area[10, 1] = 1
    design = Design(dict(cfg, topologyMask=mask(area)), Layout())
    assert design.initial.size == 3
    assert design.density(design.initial)[10, 2] == 0


@pytest.mark.parametrize('path,value', [
    ('variables.0.lower', 50), ('variables.1.upper', 1100), ('variables.1.lower', 120),
    ('variables.0.unit', 'um'), ('variables.0.point', -1), ('variables.0.guide', 'unknown'),
    ('variables.1.parameter', 'widthNm'), ('guides.0.end', 'L'), ('guides.0.start', 'R'),
    ('guides.0.points.0.xNm', 1050), ('guides.0.points.0.widthNm', np.nan),
    ('guides.0.points.0.centerNm', 900), ('densityLower', -0.1), ('densityUpper', 0),
    ('variables', []), ('initialMask.values.3', -0.1), ('initialMask.values.2', np.inf),
    ('topologyMask.values.1', 0.2), ('topologyMask', mask(np.zeros(Layout.shape))),
])
def test_invalid_fields(path, value):
    area = np.zeros(Layout.shape)
    area[2, 1] = 1
    cfg = dict(config(), initialMask=mask(np.zeros(Layout.shape)), topologyMask=mask(area))
    node = cfg
    keys = [int(key) if key.isdigit() else key for key in path.split('.')]
    for key in keys[:-1]:
        node = node[key]
    node[keys[-1]] = value
    with pytest.raises(ValueError) as error:
        Design(cfg, Layout())
    assert len(error.value.args) == 2 and error.value.args[0] == path
