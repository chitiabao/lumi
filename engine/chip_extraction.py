"""Power-normalized forward TE0 extraction at the design facets."""

import numpy as np

from schema.chip import ChipModel, ChipPort
from schema.device import DeviceConfig
from .chip_evidence import _digest as _json_digest
from .device import MODEL
from .examples import _config, _input, _port
from .ports import CaseSolver, layout


_LIMITS = dict(amplitudeError=1e-6, powerError=1e-6, reflectionPower=0.01,
               maxSingularValue=1 + 1e-9, incidentError=0.01)
_NAMES = ('IN1', 'IN2', 'OUT1', 'OUT2')
_METHOD = 'facet-te0-v2'
_MAX_CONDITION = 1e8


def _channels(ports):
    n = sum(p['side'] == 'left' for p in ports)
    return ([f'IN{i + 1}' for i in range(n)], [f'OUT{i + 1}' for i in range(len(ports) - n)])


def suggested_mapping(ports: list[dict]) -> dict:
    result = {}
    for side, names in zip(('left', 'right'), _channels(ports)):
        group = [p for p in ports if p['side'] == side]
        reserved = {p['id'] for p in group if p['id'] in names}
        free = iter(name for name in names if name not in reserved)
        for p in sorted(group, key=lambda p: (-p['centerNm'], p['id'])):
            name = p['id']
            result[name] = name if name in reserved else next(free)
    return {p['id']: result[p['id']] for p in ports}


def coupler_config(iterations=8) -> dict:
    ports, guides, variables, cases, objectives = [], [], [], [], []
    channels = [dict(port=name, mode='TE0') for name in _NAMES[2:]]
    for i, sign in enumerate((1, -1)):
        name = _NAMES[i]
        center = 1200 + sign * 600
        ports.append(_port(name, center, 'left', 400))
        # Number the opposite output first for the circuit's +i cross convention.
        ports.append(_port(_NAMES[3 - i], center, 'right', 400))
        points = [dict(xNm=x, centerNm=1200 + sign * 310, widthNm=400) for x in (2240, 4320)]
        guides.append(dict(id=name, start=name, end=_NAMES[3 - i], points=points))
        for j in range(len(points)):
            variables.append(dict(guide=name, point=j, parameter='centerNm', unit='nm',
                                  lower=1200 + sign * 310 - 30, upper=1200 + sign * 310 + 30))
        cases.append(dict(id=name, wavelength=1550, inputs=[_input(name)]))
        objectives.extend([dict(id='split-' + name, case=name, outputs=channels, kind='ratio',
                                ratios=[0.5, 0.5], tolerance=0.03),
                           dict(id='through-' + name, case=name, outputs=channels, kind='min',
                                target=0.95, weight=4)])
    return _config(name='2×2 定向耦合器', mode='geometry' if iterations else 'forward',
                   widthUm=6.56, heightUm=2.4, gridNm=80, minFeatureNm=80,
                   ports=sorted(ports, key=lambda p: p['id']), guides=guides,
                   variables=variables if iterations else [], cases=cases, objectives=objectives,
                   iterations=iterations, learningRate=0.06)


def _overlap(fields, x, dx, mode, direction):
    _, ey, hz = fields
    e, h, power = mode
    return dx / (4 * np.sqrt(power)) * np.sum(hz[x] * e + direction * (ey[x-1] + ey[x]) * h / 2)


class _FacetSolver(CaseSolver):
    def __init__(self, config, nm, inputs, cache, calibration_progress=None):
        self.calibration_progress = calibration_progress
        self.nm = nm
        self.left, self.right = _channels(config['ports'])
        case = dict(wavelength=nm, normalization='incident', inputs=[
            _input(name, abs(z), np.angle(z, deg=True)) for name, z in zip(self.left, inputs) if z])
        super().__init__(config, case, cache=cache)
        self.modes = {}
        for name in self.left + self.right:
            straight = self.background + self.contrast * self.geometry.profile(name)
            key = (nm, self.geometry.grid, self.geometry.full_shape, self.geometry.offset,
                   straight.tobytes(), 'TE0')
            self.modes[name] = cache[key][:3]

    def _calibrate(self, straight, q, h):
        if self.calibration_progress:
            self.calibration_progress(self.nm, 'calibration')
        return super()._calibrate(straight, q, h)

    def theta(self, name):
        return self.parameters[name + '.TE0.betaPerM'] * self.dx

    def measure(self, density):
        fields = self._fields(density)
        g = self.geometry
        # Hz samples are cell-centred. Both facets lie half a cell outside the mask.
        def project(names, x, facet, direction):
            return np.array([_overlap(fields, x, self.dx, self.modes[name], direction)
                             * np.exp(-1j * direction * self.theta(name) * (facet - x))
                             for name in names])

        left = self.source_x + 2
        return (project(self.left, left, g.offset[0] - 0.5, 1),
                project(self.left, left, g.offset[0] - 0.5, -1),
                project(self.right, self.monitor_x, g.full_shape[0] - g.offset[0] - 0.5, 1))


def _phasors(a):
    if a.ndim == 0:
        return dict(re=float(a.real), im=float(a.imag))
    return [_phasors(x) for x in a]


def _errors(a, b):
    return dict(amplitudeError=float(np.max(abs(a - b))),
                powerError=float(np.max(abs(abs(a)**2 - abs(b)**2))))


def _condition(incident):
    if not np.isfinite(incident).all() or np.linalg.matrix_rank(incident) != len(incident):
        raise ValueError('入射基底非有限或不满秩')
    condition = float(np.linalg.cond(incident))
    if not condition <= _MAX_CONDITION:
        raise ValueError(f'入射基底病态 conditionNumber={condition:.8g} 超出容差 {_MAX_CONDITION:g}')
    return condition


def _measure(solvers, density, phase, nm, stage, progress):
    def solve(solver):
        if progress is not None:
            progress(nm, stage)
        waves = solver.measure(density)
        if any(not np.isfinite(w).all() for w in waves):
            raise ValueError(f'{nm:g} nm {stage} 端口复振幅非有限')
        return waves

    waves = [solve(s) for s in solvers[:-1]]
    incident, reflected, transmitted = (np.column_stack(group) for group in zip(*waves))
    try:
        condition = _condition(incident)
        t = np.linalg.solve(incident.T, transmitted.T).T
        r = np.linalg.solve(incident.T, reflected.T).T
    except (ValueError, np.linalg.LinAlgError) as exc:
        raise ValueError(f'{nm:g} nm {stage} {exc}') from exc
    if not np.isfinite(t).all() or not np.isfinite(r).all():
        raise ValueError(f'{nm:g} nm {stage} 透射或反射矩阵非有限')
    incoming, back, out = solve(solvers[-1])
    prediction = t @ incoming
    data = dict(incident=_phasors(incident), reflected=_phasors(r), transmission=_phasors(t),
                transmitted=_phasors(transmitted), conditionNumber=condition,
                incidentError=float(np.linalg.norm(incident - np.diag(phase), 2)),
                reflectionPower=float(np.linalg.norm(r, 2)**2),
                maxSingularValue=float(np.linalg.norm(np.vstack([t, r]), 2)),
                coherent=dict(inputs=_phasors(incoming), fdfd=_phasors(out),
                              predicted=_phasors(prediction), reflected=_phasors(back)),
                **_errors(prediction, out))
    return t, data


def _straight(config, nm, cache, phase, progress):
    port = next(p for p in config['ports'] if p['side'] == 'left')
    reference = dict(config, ports=[port, dict(port, side='right', id='OUT1')])
    solver = _FacetSolver(reference, nm, [1], cache)
    g = solver.geometry
    y = g.offset[1]
    density = np.broadcast_to(g.profile('IN1')[y:-y], g.shape)
    if progress is not None:
        progress(nm, 'straight')
    incoming, back, out = solver.measure(density)
    # 从实测入射端面验证传播相位，将光源相位误差单独记录。
    expected = incoming * np.exp(-1j * solver.theta('IN1') * g.shape[0])
    errors = _errors(out, expected)
    errors['powerError'] = max(errors['powerError'], float(abs(abs(incoming[0])**2 - 1)))
    return dict(incident=_phasors(incoming), reflected=_phasors(back), transmission=_phasors(out),
                expected=_phasors(expected), incidentError=float(abs(incoming[0] - phase[0])),
                reflectionPower=float(abs(back[0])**2), **errors)


def _sample(config, density, solid, nm, progress, calibration_progress=None):
    cache = {}
    left, _ = _channels(config['ports'])
    n = len(left)
    solvers = [_FacetSolver(config, nm, v, cache, calibration_progress) for v in np.eye(n)]
    first = solvers[0]
    phase = np.exp(-1j * np.array([first.theta(name) for name in left])
                   * (first.geometry.offset[0] - 0.5 - first.source_x))
    if n == 1:
        drive = np.array([0.7 * np.exp(0.71j)])
    elif n == 2:
        drive = np.array([0.6, 0.8 * np.exp(0.71j)])
    else:
        drive = np.linspace(1, 2, n) * np.exp(2j * np.pi * np.arange(n) / n)
        drive /= np.linalg.norm(drive)
    drive /= phase
    solvers.append(_FacetSolver(config, nm, drive, cache))
    before, continuous = _measure(solvers, density, phase, nm, 'continuous', progress)
    after, contour = _measure(solvers, solid, phase, nm, 'solid', progress)
    record = dict(wavelengthNm=nm, parameters=first.parameters, coherentDrive=_phasors(drive),
                  continuous=continuous, solid=contour, contourDelta=_errors(after, before))
    if n == 1:
        record['straight'] = _straight(config, nm, cache, phase, progress)
    return record


def _ports(config):
    left, right = _channels(config['ports'])
    return ([ChipPort(id=name, direction='in') for name in left] +
            [ChipPort(id=name, direction='out') for name in right])


def _device(config, port_map):
    config = DeviceConfig.model_validate(config).model_dump(exclude_none=True)
    ports = config['ports']
    left, right = _channels(ports)
    if not left or not right or len({p['id'] for p in ports}) != len(ports):
        raise ValueError('需要两侧各至少一个端口，且端口标识必须唯一')
    if port_map is None:
        port_map = suggested_mapping(ports)
    if (not isinstance(port_map, dict) or set(port_map) != {p['id'] for p in ports}
            or not all(isinstance(v, str) for v in port_map.values())
            or set(port_map.values()) != set(left + right)):
        raise ValueError('portMap 必须将全部器件端口一一映射至 ' + '、'.join(left + right))
    for port in ports:
        port['id'] = port_map[port['id']]
        side = 'left' if port['id'] in left else 'right'
        if port['side'] != side or port['modes'] != ['TE0']:
            raise ValueError('portMap 方向或模式错误，需要左入右出的单模 TE0 端口')
    for guide in config['guides']:
        guide['start'] = port_map[guide['start']]
        guide['end'] = port_map[guide['end']]
    for group, field in (('cases', 'inputs'), ('objectives', 'outputs')):
        for item in config[group]:
            for channel in item[field]:
                channel['port'] = port_map[channel['port']]
    return config


def _failures(records, single=False):
    stages = ('continuous', 'solid', 'straight') if single else ('continuous', 'solid')
    return [f'{nm} nm {stage}.{key}={values[key]:.12g} 超出容差 {limit:.12g}'
            for nm, record in records.items() for stage in stages
            for values in [record[stage]] for key, limit in _LIMITS.items()
            if not (stage == 'straight' and key == 'maxSingularValue')
            and not 0 <= values[key] <= limit]


def _digest(model):
    data = model.model_dump(exclude={'id': True, 'calibration': {'digest'}})
    return _json_digest(data)


def extract(config: dict, density: np.ndarray, version: str, wavelengths: list[float],
            port_map: dict[str, str] | None = None, progress=None, calibration_progress=None) -> ChipModel:
    original = DeviceConfig.model_validate(config).model_dump(exclude_none=True)['ports']
    config = _device(config, port_map)
    mapping = {p['id']: q['id'] for p, q in zip(original, config['ports'])}
    g = layout(config)
    density = np.asarray(density)
    if (density.shape != g.shape or density.dtype.kind not in 'fbiu'
            or not np.all((density >= 0) & (density <= 1))):
        raise ValueError('结构密度须与网格一致且在 [0,1] 范围内')
    if (not 1 <= len(wavelengths) <= 501
            or any(not 1200 <= nm <= 1700 or float(f'{nm:g}') != nm for nm in wavelengths)
            or len(set(wavelengths)) != len(wavelengths)):
        raise ValueError('需要唯一且可精确表示的 1200–1700 nm 采样点')
    solid = (density >= 0.5).astype(float)
    records = {f'{nm:g}': _sample(config, density, solid, float(nm), progress, calibration_progress) for nm in wavelengths}
    failures = _failures(records, len(_channels(config['ports'])[0]) == 1)
    structure = dict(version=version, gridNm=g.grid, columns=g.shape[0], rows=g.shape[1],
                     density=density.T.ravel().tolist(), threshold=0.5, solid=solid.T.ravel().tolist())
    calibration = dict(verified=not failures, failures=failures, tolerances=_LIMITS.copy(),
                       method=_METHOD, maxConditionNumber=_MAX_CONDITION, originalPorts=original,
                       portMap=mapping, config=config, structure=structure, solver=MODEL, records=records,
                       scope='二维 TE0 前向透射块，仅限已采样波长。反射为左端 TE0 最坏相干功率比，级联忽略反射。',
                       normalization='|a|² = modal power; exp(-iβx); design facets; output rows, input columns')
    model = ChipModel(id='extracted', kind='extracted', version=version, ports=_ports(config),
                      minNm=min(wavelengths), maxNm=max(wavelengths), reference='facet',
                      samples={nm: rec['solid']['transmission'] for nm, rec in records.items()},
                      calibration=calibration)
    digest = _digest(model)
    model.id = 'extracted_' + digest[:24]
    model.calibration['digest'] = digest
    return model


def _waves(data, shape):
    def decode(row):
        return [complex(z['re'], z['im']) for z in row]

    waves = np.array(decode(data) if len(shape) == 1 else [decode(row) for row in data])
    if waves.shape != shape or not np.isfinite(waves).all():
        raise ValueError('校准复振幅维度错误或非有限')
    return waves


def _check_record(record, n, m, legacy):
    _waves(record['coherentDrive'], (n,))
    for stage in ('continuous', 'solid'):
        values = record[stage]
        a = _waves(values['incident'], (n, n))
        t = _waves(values['transmission'], (m, n))
        r = _waves(values['reflected'], (n, n))
        if not legacy:
            transmitted = _waves(values['transmitted'], (m, n))
            if (not 1 <= values['conditionNumber'] <= _MAX_CONDITION
                    or not np.isclose(values['conditionNumber'], _condition(a), rtol=1e-10, atol=0)
                    or not np.allclose(t @ a, transmitted, rtol=0, atol=_LIMITS['amplitudeError'])):
                raise ValueError('入射基底条件数或透射矩阵与校准不一致')
        coherent = values['coherent']
        incoming = _waves(coherent['inputs'], (n,))
        _waves(coherent['reflected'], (n,))
        out = _waves(coherent['fdfd'], (m,))
        predicted = _waves(coherent['predicted'], (m,))
        errors = _errors(t @ incoming, out)
        if (not np.allclose(predicted, t @ incoming, rtol=0, atol=_LIMITS['amplitudeError'])
                or any(value > _LIMITS[key] for key, value in errors.items())
                or np.linalg.norm(r, 2)**2 > _LIMITS['reflectionPower']
                or np.linalg.norm(np.vstack([t, r]), 2) > _LIMITS['maxSingularValue']):
            raise ValueError('相干校验、反射或无源性不符合要求')
    if n == 1:
        straight = record['straight']
        incoming = _waves(straight['incident'], (1,))
        back = _waves(straight['reflected'], (1,))
        out = _waves(straight['transmission'], (1,))
        expected = _waves(straight['expected'], (1,))
        if (abs(abs(incoming[0])**2 - 1) > _LIMITS['powerError']
                or abs(back[0])**2 > abs(incoming[0])**2 * _LIMITS['reflectionPower']
                or any(v > _LIMITS[k] for k, v in _errors(out, expected).items())):
            raise ValueError('直波导复数记录不符合要求')


def check_calibration(model: ChipModel):
    if (model.kind != 'extracted' or model.reference != 'facet'
            or model.direction != 'forward' or model.reflection != 'neglected'
            or model.units != 'nm,um,rad,dB' or model.params):
        raise ValueError('要求 TE0 前向透射块，端口、单位、方向和 facet 参考面必须一致')
    c = model.calibration
    try:
        if c['tolerances'] != _LIMITS:
            raise ValueError('提取容差不匹配')
        legacy = 'method' not in c
        config = c['config']
        left, right = _channels(config['ports'])
        n, m = len(left), len(right)
        if (model.ports != _ports(config) or (legacy and (n, m) != (2, 2))
                or _device(config, {name: name for name in left + right}) != config):
            raise ValueError('提取模型端口顺序或方向不匹配')
        if not legacy:
            if c['method'] != _METHOD or c['maxConditionNumber'] != _MAX_CONDITION:
                raise ValueError('提取方法或条件数容差不匹配')
            original, mapping = c['originalPorts'], c['portMap']
            if (set(mapping) != {p['id'] for p in original} or
                    [dict(p, id=mapping[p['id']]) for p in original] != config['ports']):
                raise ValueError('原始端口或 portMap 不匹配')
        g = layout(config)
        structure = c['structure']
        density = np.asarray(structure['density'])
        if (structure['gridNm'] != g.grid or (structure['columns'], structure['rows']) != g.shape
                or structure['threshold'] != 0.5 or density.shape != (g.shape[0] * g.shape[1],)
                or not np.all((density >= 0) & (density <= 1))
                or not np.array_equal(density >= 0.5, structure['solid'])):
            raise ValueError('结构网格、密度或固化记录不一致')
        records = c['records']
        failures = _failures(records, n == 1)
        if failures:
            raise ValueError('；'.join(failures))
        if c['verified'] is not True or c['failures'] != []:
            raise ValueError('提取模型未通过校准')
        wavelengths = [r['wavelengthNm'] for r in records.values()]
        if (not 1 <= len(records) <= 501 or any(not 1200 <= nm <= 1700 or round(nm, 2) != nm for nm in wavelengths)
                or records.keys() != model.samples.keys() or min(wavelengths) != model.minNm
                or max(wavelengths) != model.maxNm or any(f"{r['wavelengthNm']:g}" != key
                                                        for key, r in records.items())):
            raise ValueError('校准波段或采样点不一致')
        for nm, rows in model.samples.items():
            _check_record(records[nm], n, m, legacy)
            matrix = np.array([[complex(z.re, z.im) for z in row] for row in rows])
            if (matrix.shape != (m, n) or not np.isfinite(matrix).all()
                    or np.linalg.norm(matrix, 2) > _LIMITS['maxSingularValue']
                    or _phasors(matrix) != records[nm]['solid']['transmission']):
                raise ValueError(f'{nm} nm 复数样本不匹配或违反无源约束')
        prefix = 'coupler_' if legacy else 'extracted_'
        if (c['structure']['version'] != model.version or c['digest'] != _digest(model)
                or model.id != prefix + c['digest'][:24]):
            raise ValueError('结构、配置或标定数据已变更，请重新提取')
    except (AttributeError, KeyError, TypeError, IndexError, OverflowError) as exc:
        raise ValueError('缺少有效的复振幅校准记录') from exc
