from itertools import pairwise
from math import floor, pi

from schema.estimate import MeshOption, MeshSize
from .design import Design
from .ports import layout, validate_modes
from .solver import _slab


# 介质波长、波导宽度、特征或间隙、设计区短边的目标格数。
_PRESETS = {
    'quick': (6, 4, 1, 16),
    'standard': (10, 6, 2, 24),
    'fine': (14, 8, 3, 32),
    'verify': (20, 12, 4, 48),
}


def _wavelength(config):
    def medium(nm):
        _, _, index = _slab(config['material'], config['thicknessNm'] * 1e-9, 2 * pi / (nm * 1e-9))
        return nm / index, nm

    return min(medium(nm) for nm in {case['wavelength'] for case in config['cases']})


def _widths(config):
    for port in config['ports']:
        high = 'TE1' in port['modes']
        label = f"端口 {port['id']} 宽度" + ('（TE₁ 双瓣）' if high else '')
        yield port['widthNm'], 2 if high else 1, label
    for guide in config['guides']:
        for i, point in enumerate(guide['points']):
            yield point['widthNm'], 1, f"波导 {guide['id']} 控制点 {i + 1} 宽度"
    for var in config['variables']:
        if var['parameter'] == 'widthNm':
            yield var['lower'], 1, f"波导 {var['guide']} 控制点 {var['point'] + 1} 宽度下界"


def _features(config):
    if config['mode'] in ('topology', 'joint'):
        yield config['minFeatureNm'], '最小特征'
    for side in ('left', 'right'):
        ports = sorted((p for p in config['ports'] if p['side'] == side), key=lambda p: p['centerNm'])
        for a, b in pairwise(ports):
            gap = b['centerNm'] - a['centerNm'] - (a['widthNm'] + b['widthNm']) / 2
            if gap > 0:
                yield gap, f"端口 {a['id']} 与 {b['id']} 净间隙"


def mesh_size(config, g) -> MeshSize:
    wavelength, _ = _wavelength(config)
    width = min(w for w, _, _ in _widths(config))
    nx, ny = g.shape
    fx, fy = g.full_shape
    return MeshSize(columns=nx, rows=ny, fullColumns=fx, fullRows=fy, cells=g.cells,
                    widthNm=nx * g.grid, heightNm=ny * g.grid,
                    wavelengthCells=wavelength / g.grid, widthCells=width / g.grid)


def _check(config, grid, notes):
    candidate = {**config, 'gridNm': grid}
    size = None
    try:
        g = layout(candidate)
        size = mesh_size(candidate, g)
        for key in ('initialMask', 'topologyMask'):
            mask = candidate.get(key)
            if mask and (mask['columns'], mask['rows']) != g.shape:
                notes.append(f"{key} 掩膜 {mask['columns']} × {mask['rows']} 与新网格 "
                             f'{size.columns} × {size.rows} 不符，应用前须确认清除')
                del candidate[key]
        Design(candidate, g, validate_only=True)
        validate_modes(candidate, g)
    except ValueError as exc:
        return size, ' '.join(map(str, exc.args))
    return size, None


def recommendations(config) -> list[MeshOption]:
    wavelength, nm = _wavelength(config)
    short = min(config['widthUm'], config['heightUm']) * 1000
    options = []
    for preset, (wave, width, feature, edge) in _PRESETS.items():
        scales = [(wavelength, wave, f'{nm} nm 工况介质波长'), (short, edge, '设计区短边')]
        scales.extend((w, width * factor, label) for w, factor, label in _widths(config))
        scales.extend((value, feature, label) for value, label in _features(config))
        limit = min(value / count for value, count, _ in scales)
        limiting = [f'{label} {value:g} nm / {count} 格' for value, count, label in scales
                    if value / count == limit]
        target = floor(limit)
        grid = min(100, max(10, target))
        notes = []
        if target < 10:
            notes.append(f'目标 {target} nm 低于可选下限 10 nm，未达到采样目标')
        elif target > 100:
            notes.append(f'目标 {target} nm 超过上限，采用 100 nm')
        if preset == 'verify':
            notes.append('验证档仅用于对比，不保证收敛')
        size, error = _check(config, grid, notes)
        options.append(MeshOption(preset=preset, targetNm=target, gridNm=grid, limiting=limiting,
                                  notes=notes, error=error, size=size))
    for option in options:
        if sum(other.gridNm == option.gridNm for other in options) > 1:
            option.notes.append('受整数取整或间距范围限制，与其他档位同值')
    return options
