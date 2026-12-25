from math import ceil, isfinite

import autograd.numpy as anp
import numpy as np

from .geometry import Layout
from .solver import _WaveguideSolver, _guided_mode, _project_mode


def _positive(value, key):
    if not isinstance(value, (int, float)) or not isfinite(value) or value <= 0:
        raise ValueError(key, '请输入有效正数')
    return value


def layout(config):
    for key in ('gridNm', 'widthUm', 'heightUm', 'thicknessNm', 'minFeatureNm'):
        _positive(config.get(key), key)
    if config.get('material') not in ('SOI', 'SiN'):
        raise ValueError('material', '材料须为 SOI 或 SiN')
    grid = config['gridNm']
    if config['minFeatureNm'] < grid:
        raise ValueError('minFeatureNm', '最小特征须大于或等于网格间距')
    nx, ny = (round(config[key] * 1000 / grid) for key in ('widthUm', 'heightUm'))
    if nx < 4 or ny < 4:
        raise ValueError('widthUm' if nx < 4 else 'heightUm', '设计区每个方向至少需要四个网格')
    centers, widths = {}, {}
    sides = {'left': [], 'right': []}
    height = min(ny * grid, config['heightUm'] * 1000)
    for i, port in enumerate(config['ports']):
        key = f'ports.{i}'
        name = port['id']
        if name in centers:
            raise ValueError(f'{key}.id', '端口标识重复')
        width = _positive(port['widthNm'], f'{key}.widthNm')
        center = _positive(port['centerNm'], f'{key}.centerNm')
        if width < 4 * grid:
            raise ValueError(f'{key}.widthNm', '端口宽度至少需要四个网格，请减小网格间距或增大宽度')
        if center - width / 2 < grid or center + width / 2 > height - grid:
            raise ValueError(f'{key}.centerNm', '端口须位于设计区内并距上下边界至少一个网格')
        same_side = sides[port['side']]
        for other in same_side:
            if abs(center - centers[other] * grid) < (width + widths[other]) / 2 + 2 * grid - 1e-9:
                raise ValueError(f'{key}.centerNm', f'与同侧端口 {other} 重叠或间距不足两个网格')
        same_side.append(name)
        centers[name], widths[name] = center / grid, width
    if not all(sides.values()):
        raise ValueError('ports', '左右两侧均须有端口')
    return Layout((nx, ny), grid, max(10, ceil(800 / grid)),
                  ceil(1280 / grid), ceil(640 / grid), centers, widths)


def _modes(config, g, wavelength):
    for i, port in enumerate(config['ports']):
        for mode in port['modes']:
            data = _guided_mode(config, g, wavelength, port['id'], mode, f'ports.{i}.modes')
            yield port['side'], (port['id'], mode), data


def validate_modes(config, g):
    for wavelength in dict.fromkeys(case['wavelength'] for case in config['cases']):
        for _ in _modes(config, g, wavelength):
            pass


class CaseSolver(_WaveguideSolver):
    def __init__(self, config, case, checkpoint=lambda: None, cache=None):
        g = layout(config)
        wavelength = case['wavelength']
        inputs = {(item['port'], item['mode']): item['amplitude'] * np.exp(1j * np.deg2rad(item['phaseDeg']))
                  for item in case['inputs']}
        self.incident_power = float(sum(item['amplitude']**2 for item in case['inputs']))
        self.reference_power = (self.incident_power or 1.0) if case['normalization'] == 'incident' else 1.0
        self.outputs = {}
        if cache is None:
            cache = {}
        for index, (side, channel, data) in enumerate(_modes(config, g, wavelength)):
            checkpoint()
            core, clad, slab, straight, k0, q, h = data
            if index == 0:
                self._initialize(g, straight, k0, clad, slab)
                self.parameters = dict(wavelengthNm=wavelength, coreIndex=core, cladIndex=clad,
                                       slabIndex=slab, gridNm=g.grid, pmlCells=g.pml, cells=g.cells,
                                       sourceX=self.source_x, monitorX=self.monitor_x,
                                       incidentPower=self.incident_power, referencePower=self.reference_power)
            name, mode = channel
            prefix = f'{name}.{mode}.'
            self.parameters[prefix + 'modeIndex'] = q / k0
            if not self.incident_power:
                if side == 'right':
                    self.outputs[channel] = None
                continue
            key = (wavelength, g.grid, g.full_shape, g.offset, straight.tobytes(), mode)
            if key not in cache:
                cache[key] = self._calibrate(straight, q, h)
            e, h, mode_power, rows, power, beta = cache[key]
            self.parameters.update({prefix + 'modePower': mode_power, prefix + 'referencePower': power,
                                    prefix + 'betaPerM': beta})
            if side == 'right':
                self.outputs[channel] = (e, h, mode_power)
            elif channel in inputs:
                self.source[self.source_x - 1:self.source_x + 1] += inputs[channel] * rows / np.sqrt(power)
        checkpoint()
        x, _ = g.offset
        for port in config['ports']:
            lead = self.fixed[:x] if port['side'] == 'left' else self.fixed[-x:]
            lead += g.profile(port['id'])

    def _fields(self, density):
        if self.incident_power:
            return super()._fields(density)
        if density.shape != self.geometry.shape:
            raise ValueError('density', '材料矩阵与设计区网格尺寸不符')
        return tuple(np.zeros_like(self.source) for _ in range(3))

    def _powers(self, fields):
        if not self.incident_power:
            return dict.fromkeys(self.outputs, 0.0)
        return {channel: _project_mode(fields, self.monitor_x, self.dx, *mode) / self.reference_power
                for channel, mode in self.outputs.items()}

    def powers(self, density):
        if not self.incident_power:
            if density.shape != self.geometry.shape:
                raise ValueError('density', '材料矩阵与设计区网格尺寸不符')
            return dict.fromkeys(self.outputs, 0.0 * anp.sum(density))
        return super().powers(density)

    def solve(self, density):
        fields = self._fields(density)
        field, arrays = self._display(fields)
        return self._powers(fields), field, arrays, self.power_balance(fields)
