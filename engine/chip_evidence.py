import hashlib
import json
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, TypeAdapter, model_validator

from schema.chip import ChipConfig, Id, Nm
from schema.models import Contract, Positive

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=512)]
Version = Annotated[str, Field(pattern=r'^[0-9a-f]{64}$')]
Nonnegative = Annotated[float, Field(ge=0)]
UNITS = {'process': 'nm', 'dispersion': '1', 'thermal': 'K', 'power': 'mW', '3d': '1'}


def _digest(data: dict) -> str:
    # Layout and calibration are arbitrary JSON. Browsers round-trip 1.0 as 1.
    def normalize(value):
        if isinstance(value, float) and value.is_integer():
            return int(value)
        if isinstance(value, dict):
            return {k: normalize(v) for k, v in value.items()}
        if isinstance(value, list):
            return [normalize(v) for v in value]
        return value

    payload = json.dumps(normalize(data), sort_keys=True, separators=(',', ':'), allow_nan=False)
    return hashlib.sha256(payload.encode()).hexdigest()


class _Conditions(Contract):
    corner: Text
    temperatureK: Positive
    structure: Text
    modelId: Id
    modelVersion: Text
    mode: Literal['TE0', 'TE1']
    operatingVersion: Version


class _Sample(Contract):
    wavelengthNm: Nm
    value: Nonnegative
    error: Nonnegative


class _Record(Contract):
    id: Id
    kind: Literal['process', 'dispersion', 'thermal', 'power', '3d']
    geometryVersion: Version
    conditions: _Conditions
    unit: str
    parameters: dict[Annotated[str, Field(pattern=r'^[a-zA-Z][a-zA-Z0-9_]*$')], float] = Field(min_length=1)
    parameterUnits: dict[str, Literal['nm', 'um', 'K', '1', 'V', 'A', 'mA', 'ohm', 'mW', 'K/mW', 'rad', 'dB', '1/nm']]
    source: Text
    sourceVersion: Text
    calibration: Text
    samples: list[_Sample] = Field(max_length=501)
    planned: bool = False

    @model_validator(mode='after')
    def check_samples(self):
        if self.unit != UNITS[self.kind] or self.parameters.keys() != self.parameterUnits.keys():
            raise ValueError('结果单位或参数单位不匹配')
        suffixes = {'Nm': 'nm', 'Um': 'um', 'Mw': 'mW', 'Ohm': 'ohm', 'PerNm': '1/nm',
                    'KPerMw': 'K/mW', 'Rad': 'rad', 'Db': 'dB', 'K': 'K', 'V': 'V'}
        for name, unit in self.parameterUnits.items():
            suffix = max((s for s in suffixes if name.endswith(s)), key=len, default=None)
            if suffix and suffixes[suffix] != unit:
                raise ValueError(f'{name} 单位应为 {suffixes[suffix]}')
        if self.planned != (not self.samples):
            raise ValueError('仅待测计划允许且必须使用空 samples')
        if len({s.wavelengthNm for s in self.samples}) != len(self.samples):
            raise ValueError('记录内波长重复')
        for sample in self.samples:
            if self.kind in ('process', 'dispersion') and sample.value <= 0:
                raise ValueError('线宽或材料折射率必须为正')
            if self.kind == '3d' and sample.value > 1:
                raise ValueError('三维无源功率透射比应在 0 至 1 之间')
        return self


_records = TypeAdapter(list[_Record])


def assess(config: ChipConfig) -> dict:
    if not isinstance(config, ChipConfig):
        raise ValueError('需要 ChipConfig')
    geometry = _digest(config.design.model_dump(mode='json'))
    operating = _digest({'control': config.control.model_dump(mode='json'),
                         'inputs': config.test.model_dump(mode='json', include={'inputs', 'power', 'mode'})})
    requested = set(config.test.wavelengths) | {config.test.centerNm}
    records = _records.validate_python(config.evidence, strict=True)
    if len({r.id for r in records}) != len(records):
        raise ValueError('证据 id 重复')
    groups = {kind: {} for kind in UNITS}
    for r in records:
        c = r.conditions
        reasons = []
        if r.geometryVersion != geometry:
            reasons.append('几何版本已变更')
        if c.operatingVersion != operating:
            reasons.append('控制或激励已变更')
        models = [m for m in config.design.models if m.id == c.modelId]
        if r.geometryVersion == geometry:
            if len(models) != 1 or models[0].version != c.modelVersion:
                raise ValueError(f'{r.id} 对应模型或版本不匹配')
            model = models[0]
            if c.mode not in {p.mode for p in model.ports}:
                raise ValueError(f'{r.id} 模式不匹配')
            if any(not model.minNm <= s.wavelengthNm <= model.maxNm for s in r.samples):
                raise ValueError(f'{r.id} 波长超出模型适用范围')
        scope = {'conditions': c.model_dump(), 'parameters': r.parameters, 'parameterUnits': r.parameterUnits,
                 'geometryVersion': r.geometryVersion, 'source': r.source, 'sourceVersion': r.sourceVersion,
                 'calibration': r.calibration}
        group = groups[r.kind].setdefault(_digest(scope), {'ids': [], 'points': set(), 'reasons': reasons})
        group['ids'].append(r.id)
        group['points'].update(s.wavelengthNm for s in r.samples)

    coverage = []
    for kind, scopes in groups.items():
        for group in scopes.values() or [{'ids': [], 'points': set(), 'reasons': []}]:
            points, reasons = group['points'], group['reasons']
            valid = set() if reasons else requested & points
            status = ('stale' if reasons else 'missing' if not valid else
                      'partial' if valid != requested else 'covered')
            coverage.append({'kind': kind, 'ids': group['ids'], 'status': status, 'reasons': reasons,
                             'coveredNm': sorted(valid), 'staleNm': sorted(points & requested) if reasons else [],
                             'missingNm': sorted(requested - points), 'outsideNm': sorted(points - requested)})
    return {'geometryVersion': geometry, 'operatingVersion': operating, 'requestedNm': sorted(requested),
            'coverage': coverage, 'manufacturingSignoff': False}


class _Process(Contract):
    kind: Literal['process']
    widthNm: Positive
    thicknessNm: Positive
    widthBiasNm: float
    thicknessBiasNm: float
    neff: Positive
    dnDwPerNm: float
    dnDhPerNm: float


class _Dispersion(Contract):
    kind: Literal['dispersion']
    referenceNm: Nm
    n: Positive
    dnPerNm: float
    d2nPerNm2: float
    wavelengthsNm: list[Nm] = Field(min_length=1, max_length=501)


class _Heating(Contract):
    kind: Literal['thermal', 'power']
    voltageV: list[float] = Field(min_length=1, max_length=256)
    resistanceOhm: list[Positive] = Field(min_length=1, max_length=256)
    thermalKPerMw: list[list[Nonnegative]] | None = None


_experiment = TypeAdapter(Annotated[_Process | _Dispersion | _Heating, Field(discriminator='kind')])


def experiment(payload: dict) -> dict:
    p = _experiment.validate_python(payload, strict=True)
    result = {'source': 'teaching', 'manufacturingSignoff': False, 'kind': p.kind}
    if isinstance(p, _Process):
        width = p.widthNm + p.widthBiasNm
        thickness = p.thicknessNm + p.thicknessBiasNm
        neff = p.neff + p.widthBiasNm * p.dnDwPerNm + p.thicknessBiasNm * p.dnDhPerNm
        if min(width, thickness, neff) <= 0:
            raise ValueError('线性近似下尺寸和有效折射率必须为正')
        result.update(widthNm=width, thicknessNm=thickness, neff=neff)
    elif isinstance(p, _Dispersion):
        if len(set(p.wavelengthsNm)) != len(p.wavelengthsNm):
            raise ValueError('波长重复')
        samples = []
        for wavelength in p.wavelengthsNm:
            delta = wavelength - p.referenceNm
            n = p.n + delta * (p.dnPerNm + 0.5 * delta * p.d2nPerNm2)
            if n <= 0:
                raise ValueError('二阶近似下折射率必须为正')
            samples.append({'wavelengthNm': wavelength, 'n': n,
                            'groupIndex': n - wavelength * (p.dnPerNm + delta * p.d2nPerNm2)})
        result['samples'] = samples
    else:
        size = len(p.voltageV)
        if size != len(p.resistanceOhm):
            raise ValueError('电压与电阻通道数量不符')
        powers = [v * v / r * 1000 for v, r in zip(p.voltageV, p.resistanceOhm)]
        result.update(powerMw=powers, totalMw=sum(powers))
        matrix = p.thermalKPerMw
        if p.kind == 'thermal':
            if not matrix or len(matrix) != size or any(len(row) != size or row[i] <= 0 for i, row in enumerate(matrix)):
                raise ValueError('热阻必须为通道数对应的非负方阵，自热热阻须为正')
            result['riseK'] = [sum(a * b for a, b in zip(row, powers)) for row in matrix]
            result['crosstalkK'] = [sum(a * b for j, (a, b) in enumerate(zip(row, powers)) if j != i)
                                    for i, row in enumerate(matrix)]
        elif matrix is not None:
            raise ValueError('功耗计算不使用热阻矩阵')
    json.dumps(result, allow_nan=False)
    return result
