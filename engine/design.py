from copy import deepcopy
from math import isfinite

import autograd.numpy as anp
import numpy as np

from .optimize import _projection


def _number(value, field):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not isfinite(value):
        raise ValueError(field, '须为有限数值')
    return value


def _mask(mask, field, shape):
    if mask is None:
        return None
    if mask.get('columns') != shape[0] or mask.get('rows') != shape[1]:
        raise ValueError(field, '掩膜尺寸须与设计区网格一致')
    values = mask.get('values')
    if not isinstance(values, list) or len(values) != np.prod(shape):
        raise ValueError(f'{field}.values', '掩膜元素数与网格不符')
    for i, value in enumerate(values):
        key = f'{field}.values.{i}'
        if not 0 <= _number(value, key) <= 1:
            raise ValueError(key, '掩膜密度须在 0 到 1 之间')
        if field == 'topologyMask' and value not in (0, 1):
            raise ValueError(key, '拓扑区域只能取 0 或 1')
    return np.array(values, dtype=float).reshape(shape[::-1]).T.copy()


def _blend(a, b, t):
    return a + (b - a) * t


def _coverage(distance):
    # 用二次曲线圆滑单元覆盖率的两个折角，保留紧支撑及边界处非零导数。
    t = distance + 0.5
    low = anp.where(t < 0.125, 2 * anp.maximum(t + 0.125, 0)**2, t)
    return anp.where(t > 0.875, 1 - 2 * anp.maximum(1.125 - t, 0)**2, low)


class Design:
    def __init__(self, config, g, *, validate_only=False):
        mode = config['mode']
        if mode not in ('forward', 'geometry', 'topology', 'joint'):
            raise ValueError('mode', '未知设计模式')
        self._guides = deepcopy(config.get('guides', []))
        variables = config.get('variables', [])
        if bool(variables) != (mode in ('geometry', 'joint')):
            raise ValueError('variables', '几何和联合模式必须指定几何变量，其他模式须留空')
        topology = mode in ('topology', 'joint')
        if not topology and config.get('topologyMask') is not None:
            raise ValueError('topologyMask', '仅拓扑和联合模式可指定自由像素区域')
        self.grid = g.grid
        nx, ny = g.shape
        if config['gridNm'] != self.grid or self.grid <= 0:
            raise ValueError('gridNm', '网格间距与布局不符')
        minimum = _number(config['minFeatureNm'], 'minFeatureNm')
        if minimum < self.grid:
            raise ValueError('minFeatureNm', '最小特征不能小于网格间距')
        self._variables = {}
        indices = {}
        for i, guide in enumerate(self._guides):
            name = guide['id']
            if not name.strip() or name in indices:
                raise ValueError(f'guides.{i}.id', '波导标识不能为空或重复')
            indices[name] = i
        initial = []
        for j, var in enumerate(variables):
            path = f'variables.{j}'
            if var['guide'] not in indices:
                raise ValueError(f'{path}.guide', '未知波导')
            i = indices[var['guide']]
            points = self._guides[i]['points']
            k, key = var['point'], var['parameter']
            if type(k) is not int or not 0 <= k < len(points):
                raise ValueError(f'{path}.point', '只能引用内部控制点')
            if key not in ('centerNm', 'widthNm') or (i, k, key) in self._variables:
                raise ValueError(f'{path}.parameter', '只允许选择未重复的宽度或中心位置')
            if var['unit'] != 'nm':
                raise ValueError(f'{path}.unit', '几何变量单位须为 nm')
            lo = _number(var.get('lower'), f'{path}.lower')
            hi = _number(var.get('upper'), f'{path}.upper')
            if lo >= hi:
                raise ValueError(f'{path}.upper', '上界须大于下界，锁定变量请从列表中移除')
            field = f'guides.{i}.points.{k}.{key}'
            value = _number(points[k].get(key), field)
            if not lo <= value <= hi:
                raise ValueError(field, '初值不在变量范围内')
            self._variables[i, k, key] = j, lo, hi
            initial.append((value - lo) / (hi - lo))

        ports = {p['id']: p for p in config['ports']}
        self._segments = []
        self._y = np.arange(ny)[None, :] + 0.5
        self._protected = np.zeros(g.shape, dtype=bool)
        self._ends = np.zeros((2, ny))
        for i, guide in enumerate(self._guides):
            endpoints = []
            for side, (key, edge) in enumerate((('start', 'left'), ('end', 'right'))):
                port = ports.get(guide[key])
                if not port or port['side'] != edge:
                    raise ValueError(f'guides.{i}.{key}', '波导必须连接左侧输入和右侧输出端口')
                if port['widthNm'] < minimum:
                    raise ValueError(f'guides.{i}.{key}', '端口宽度小于最小特征')
                endpoints.append(port)
                pad = g.offset[1]
                profile = g.profile(port['id'])[pad:pad + ny]
                self._ends[side] = np.maximum(self._ends[side], profile)
            self._prepare(i, guide['points'], endpoints, g.shape, minimum)

        base = _mask(config.get('initialMask'), 'initialMask', g.shape)
        area = _mask(config.get('topologyMask'), 'topologyMask', g.shape)
        if area is not None and np.any(area * self._protected):
            index = np.flatnonzero((area * self._protected).T)[0]
            raise ValueError(f'topologyMask.values.{index}', '自由像素不能覆盖波导可达范围或端点')
        self._active = (area.astype(bool) if area is not None else ~self._protected) & topology
        if topology and not self._active.any():
            raise ValueError('topologyMask', '没有可优化的自由像素')
        lo = _number(config.get('densityLower', 0), 'densityLower')
        hi = _number(config.get('densityUpper', 1), 'densityUpper')
        if not 0 <= lo < 1:
            raise ValueError('densityLower', '密度下界须在 [0, 1) 内')
        if not lo < hi <= 1:
            raise ValueError('densityUpper', '密度上界须大于下界且不超过 1')
        self._bounds = lo, hi
        if base is None:
            base = np.zeros(g.shape)
            rng = np.random.default_rng(config['seed'])
            base[self._active] = _blend(lo, hi, rng.uniform(0.45, 0.55, self._active.sum()))
        self._base = base
        pixels = self._normalize(base, 'initialMask')
        if validate_only:
            return
        self.initial = np.concatenate((initial, pixels))
        if topology:
            self._project = _projection(g.shape, minimum / self.grid)
            self._indices = np.zeros(g.shape, dtype=int)
            self._indices[self._active] = np.arange(len(initial), self.initial.size)

    def _prepare(self, i, points, endpoints, shape, minimum):
        nx, ny = shape
        x = [0]
        lower, upper = [], []
        for k, point in enumerate([endpoints[0], *points, endpoints[1]], -1):
            path = f'guides.{i}.points.{k}'
            if 0 <= k < len(points):
                pos = _number(point.get('xNm'), f'{path}.xNm') / self.grid
                if not x[-1] + 1 <= pos <= nx - 1:
                    raise ValueError(f'{path}.xNm', '控制点须按横坐标递增，与相邻点及端点至少相隔一个网格')
                x.append(pos)
            width = _number(point.get('widthNm'), f'{path}.widthNm')
            center = _number(point.get('centerNm'), f'{path}.centerNm')
            w, wmin, wmax = self._variables.get((i, k, 'widthNm'), (None, width, width))
            c, cmin, cmax = self._variables.get((i, k, 'centerNm'), (None, center, center))
            if wmin < minimum:
                field = f'variables.{w}.lower' if w is not None else f'{path}.widthNm'
                raise ValueError(field, '波导宽度不能小于最小特征')
            bottom, top = cmin - wmax / 2, cmax + wmax / 2
            if bottom < 0 or top > ny * self.grid:
                field = f'{path}.centerNm'
                if c is not None:
                    field = f'variables.{c}.' + ('lower' if bottom < 0 else 'upper')
                elif w is not None:
                    field = f'variables.{w}.upper'
                raise ValueError(field, '波导在允许的最大宽度下越出设计区')
            lower.append(bottom / self.grid)
            upper.append(top / self.grid)
        x.append(nx)
        # 各段采用同一单调三次插值，所以上下界也能逐列插值，且控制点处斜率连续。
        columns = np.arange(1, nx - 1) + 0.5
        segments = []
        for a, b in zip(x, x[1:]):
            t = (columns[(columns >= a) & (columns < b)] - a) / (b - a)
            t = (t * t * (3 - 2 * t))[:, None]
            segments.append(t)
        self._segments.append((endpoints, segments))
        bottom = self._interpolate(lower, segments)
        top = self._interpolate(upper, segments)
        self._protected[1:-1] |= (self._y >= bottom - 0.625) & (self._y <= top + 0.625)
        self._protected[[0, -1]] = self._ends > 0

    @staticmethod
    def _interpolate(values, segments):
        return anp.concatenate([_blend(a, b, t) for a, b, t in zip(values, values[1:], segments)])

    def _normalize(self, pixels, field):
        lo, hi = self._bounds
        selected = pixels[self._active]
        if not np.all((selected >= lo) & (selected <= hi)):
            raise ValueError(field, '自由像素密度不在指定上下界内')
        return (selected - lo) / (hi - lo)

    def guides(self, values):
        guides = deepcopy(self._guides)
        for (i, k, key), (j, lo, hi) in self._variables.items():
            guides[i]['points'][k][key] = _blend(lo, hi, values[j])
        return guides

    def pixels(self, values):
        if not self._active.any():
            return self._base.copy()
        return anp.where(self._active, _blend(*self._bounds, values[self._indices]), self._base)

    def density(self, values):
        # 固定区保留原始密度。只把投影结果写回自由像素，波导包络内由轮廓独占。
        pixels = self.pixels(values)
        if self._active.any():
            pixels = anp.where(self._active, self._project(pixels), pixels)
        if not self._segments:
            return pixels
        union = 0.0
        for guide, (ends, segments) in zip(self.guides(values), self._segments):
            points = [ends[0], *guide['points'], ends[1]]
            center = self._interpolate([p['centerNm'] for p in points], segments) / self.grid
            half = self._interpolate([p['widthNm'] for p in points], segments) / (2 * self.grid)
            coverage = _coverage(half - anp.abs(self._y - center))
            union = anp.maximum(union, coverage)
        contour = anp.concatenate((self._ends[:1], union, self._ends[1:]))
        return anp.where(self._protected, contour, pixels)

    def from_saved(self, guides, pixels):
        pixels = np.asarray(pixels)
        if pixels.shape != self._base.shape or not np.array_equal(
                pixels[~self._active], self._base[~self._active]):
            raise ValueError('pixels', '保存的像素尺寸或锁定区域不一致')
        values = self.initial.copy()
        values[len(self._variables):] = self._normalize(pixels, 'pixels')
        expected = deepcopy(self._guides)
        for (i, k, key), (j, lo, hi) in self._variables.items():
            try:
                value = guides[i]['points'][k][key]
            except (IndexError, KeyError, TypeError):
                raise ValueError('guides', '保存的控制点不完整') from None
            field = f'guides.{i}.points.{k}.{key}'
            if not lo <= _number(value, field) <= hi:
                raise ValueError(field, '保存的变量越界')
            expected[i]['points'][k][key] = value
            values[j] = (value - lo) / (hi - lo)
        if expected != guides:
            raise ValueError('guides', '保存的波导或锁定参数与配置不一致')
        return values
