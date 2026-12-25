from copy import deepcopy

import pytest

from engine.examples import bend, converter, forward, router, splitter, xor
from engine.mesh import mesh_size, recommendations
from engine.ports import layout
from schema.device import DeviceConfig


def options(config):
    normalized = DeviceConfig.model_validate(config).model_dump(exclude_none=True)
    result = recommendations(normalized)
    assert [o.preset for o in result] == ['quick', 'standard', 'fine', 'verify']
    assert all(a.gridNm >= b.gridNm for a, b in zip(result, result[1:]))
    return result


def check(config, grids, label):
    result = options(config)
    assert [o.gridNm for o in result] == grids
    assert all(any(label in reason for reason in o.limiting) for o in result)
    return result


def test_medium_and_cases():
    config = forward(bend())
    for port in config['ports']:
        port['widthNm'] = 680
    base = check(config, [90, 54, 38, 27], '介质波长')
    assert base[1].size.wavelengthCells == pytest.approx(543.528 / 54, abs=1e-4)
    check(config | dict(thicknessNm=500), [78, 47, 33, 23], '介质波长')
    nitride = options(config | dict(material='SiN'))
    assert all('介质波长' in o.limiting[0] and o.gridNm > b.gridNm for o, b in zip(nitride, base))
    config['cases'].append(dict(config['cases'][0], id='short', wavelength=1310))
    assert check(config, [73, 44, 31, 22], '1310 nm') == options(config | dict(cases=config['cases'][1:], objectives=[]))
    check(router(), [73, 44, 31, 22], '1310 nm')


def test_widths():
    config = forward(bend())
    config['ports'][1]['widthNm'] = 240
    check(config, [60, 40, 30, 20], '端口 OUT')
    config['ports'][1]['widthNm'] = 450
    config['guides'][0]['points'][0]['widthNm'] = 240
    check(config, [60, 40, 30, 20], '控制点')
    config = bend()
    config['variables'][0]['lower'] = 240
    result = check(config, [60, 40, 30, 20], '宽度下界')
    assert result[1].size.widthCells == 6
    config = converter()
    assert options(config)[1].gridNm == 54
    config['ports'][1]['widthNm'] = 600
    result = check(config, [75, 50, 37, 25], 'TE₁')
    assert result[1].size.widthCells == 450 / 50
    assert all(o.error is None for o in result)


@pytest.mark.parametrize('config', [splitter(), bend('joint')])
def test_feature(config, monkeypatch):
    monkeypatch.setattr('engine.design._projection', lambda *_: pytest.fail('预检不应构建投影'))
    result = check(config | dict(gridNm=50, minFeatureNm=50), [50, 25, 16, 12], '最小特征')
    assert all(o.error is None for o in result)


def test_spacing_and_short_side():
    config = splitter((0.3, 0.3, 0.4))
    config['ports'][3]['centerNm'] = 1140
    config['ports'].reverse()
    result = check(config, [60, 30, 20, 15], '净间隙')
    assert '间距不足' in result[0].error
    assert all(o.error is None for o in result[1:])
    check(splitter() | dict(widthUm=1), [62, 41, 31, 20], '短边')
    larger = options(splitter() | dict(widthUm=4))
    for before, after in zip(options(splitter()), larger):
        assert before.gridNm == after.gridNm and before.size.cells < after.size.cells


def test_name_and_load(monkeypatch):
    config = xor()
    before = options(config)
    monkeypatch.setattr('psutil.cpu_percent', lambda *_: 100)
    monkeypatch.setattr('psutil.virtual_memory', lambda: pytest.fail('建议不应读取系统内存'))
    assert before == options(config | dict(name='三路分光器'))


def test_clamping_and_repeated_steps():
    quick = options(forward(bend()) | dict(material='SiN'))[0]
    assert (quick.targetNm, quick.gridNm) == (112, 100)
    assert '上限' in quick.notes[0]
    config = splitter()
    config['ports'][1]['centerNm'] = config['ports'][2]['centerNm'] + 470
    result = check(config, [20, 10, 10, 10], '净间隙')
    assert [o.targetNm for o in result] == [20, 10, 6, 5]
    assert all(o.error is None and '同值' in o.notes[-1] for o in result[1:])
    assert all('未达到' in o.notes[0] and '10 nm' in o.notes[0] for o in result[2:])
    assert '不保证收敛' in ''.join(result[-1].notes)


def test_physical_errors():
    config = forward(bend())
    config['guides'][0]['points'][0]['xNm'] = 50
    result = options(config)
    assert all('points.0.xNm' in o.error for o in result[:2])
    assert all(o.error is None for o in result[2:])
    config = converter()
    config['ports'][1]['widthNm'] = 200
    assert all('TE1 截止' in o.error and o.size for o in options(config))
    config = splitter()
    config['ports'][1]['centerNm'] = config['ports'][2]['centerNm'] + 450
    assert all('间距不足' in o.error and o.size is None for o in options(config))


def test_rounding_and_size():
    config = splitter((0.3, 0.3, 0.4))
    for grid, expected in [(100, (24, 33, 70, 67, 4690)), (50, (48, 66, 132, 124, 16368))]:
        size = mesh_size(config, layout(config | dict(gridNm=grid)))
        assert (size.columns, size.rows, size.fullColumns, size.fullRows, size.cells) == expected
    size = options(config)[1].size
    assert (size.columns, size.rows, size.widthNm, size.heightNm) == (44, 61, 2376, 3294)


def test_masks_remain_intact():
    config = splitter()
    config['initialMask'] = dict(columns=24, rows=32, values=[0.5] * 768)
    config['topologyMask'] = dict(columns=24, rows=32, values=[1] * 768)
    before = deepcopy(config)
    for o in recommendations(config):
        assert o.error is None
        for key in ('initialMask', 'topologyMask'):
            assert any(key in line and '24 × 32' in line and f'{o.size.columns} × {o.size.rows}' in line
                       for line in o.notes)
    assert config == before
    config['topologyMask'] = dict(columns=44, rows=59, values=[0] * (44 * 59))
    assert '没有可优化' in options(config)[1].error
