from math import isclose
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from .models import (Contract, Count, FieldMatrix, Fraction, LogEntry, Mask, Metadata,
                     Positive, Size, TaskIdentity)

Identifier = Annotated[str, Field(min_length=1, max_length=64, pattern=r'^[\w-]+$')]
Mode = Literal['TE0', 'TE1']
Nonnegative = Annotated[float, Field(ge=0)]


def unique(keys, path):
    seen = set()
    for index, key in enumerate(keys):
        if key in seen:
            raise ValueError(f'{path}.{index} 标识或引用重复 {key}')
        seen.add(key)


class Port(Contract):
    id: Identifier
    side: Literal['left', 'right']
    centerNm: Positive
    widthNm: Positive
    modes: list[Mode] = Field(min_length=1, max_length=2)

    @model_validator(mode='after')
    def distinct_modes(self) -> Self:
        unique(self.modes, 'modes')
        return self


class Channel(Contract):
    port: Identifier
    mode: Mode


class Excitation(Channel):
    amplitude: float = Field(ge=0, le=1e6)
    phaseDeg: float = Field(ge=-360, le=360)


class OperatingCase(Contract):
    id: Identifier
    wavelength: int = Field(ge=1200, le=1700)
    inputs: list[Excitation] = Field(min_length=1)
    normalization: Literal['incident', 'single'] = 'incident'

    @model_validator(mode='after')
    def distinct_inputs(self) -> Self:
        unique(((i.port, i.mode) for i in self.inputs), 'inputs')
        return self


class Objective(Contract):
    id: Identifier
    case: Identifier
    kind: Literal['min', 'max', 'target', 'ratio']
    outputs: list[Channel] = Field(min_length=1)
    weight: Positive = 1.0
    target: Nonnegative | None = None
    ratios: list[Fraction] | None = None
    tolerance: Nonnegative = 0.0
    threshold: Positive | None = None

    @model_validator(mode='after')
    def check_target(self) -> Self:
        unique(((o.port, o.mode) for o in self.outputs), 'outputs')
        if self.kind == 'ratio':
            if (self.target is not None or not self.ratios or len(self.outputs) < 2
                    or len(self.outputs) != len(self.ratios) or not isclose(sum(self.ratios), 1)):
                raise ValueError('ratios 须逐项对应至少两个输出且合计为 1')
        elif self.target is None or self.ratios is not None:
            raise ValueError('功率目标须指定 target')
        if self.threshold is not None and self.kind not in ('min', 'max'):
            raise ValueError('threshold 仅用于高低态判决')
        return self


class ControlPoint(Contract):
    xNm: Positive
    centerNm: Positive
    widthNm: Positive


class Guide(Contract):
    id: Identifier
    start: Identifier
    end: Identifier
    points: list[ControlPoint] = Field(max_length=128)


class Variable(Contract):
    guide: Identifier
    point: Count
    parameter: Literal['widthNm', 'centerNm']
    lower: Positive
    upper: Positive
    unit: Literal['nm']

    @model_validator(mode='after')
    def bounds(self) -> Self:
        if self.lower >= self.upper:
            raise ValueError('lower 必须小于 upper')
        return self


class DeviceConfig(Contract):
    name: str = Field(min_length=1, max_length=128, pattern=r'\S')
    mode: Literal['forward', 'topology', 'geometry', 'joint']
    material: Literal['SOI', 'SiN'] = 'SOI'
    thicknessNm: int = Field(default=220, ge=100, le=500)
    widthUm: float = Field(ge=1, le=12)
    heightUm: float = Field(ge=1, le=10)
    gridNm: int = Field(ge=10, le=100)
    minFeatureNm: int = Field(default=100, ge=50, le=300)
    ports: list[Port] = Field(min_length=2, max_length=64)
    cases: list[OperatingCase] = Field(min_length=1, max_length=64)
    objectives: list[Objective] = Field(default_factory=list, max_length=256)
    guides: list[Guide] = Field(default_factory=list, max_length=64)
    variables: list[Variable] = Field(default_factory=list)
    initialMask: Mask | None = None
    topologyMask: Mask | None = None
    densityLower: Fraction = 0.0
    densityUpper: Fraction = 1.0
    seed: int = Field(default=42, ge=0, le=2**32 - 1)
    iterations: int = Field(default=0, ge=0, le=300)
    learningRate: float = Field(default=0.025, gt=0, le=1)

    @model_validator(mode='after')
    def validate_references(self) -> Self:
        for key in ('ports', 'cases', 'objectives', 'guides'):
            unique((v.id for v in getattr(self, key)), key)
        if (self.mode == 'forward') != (self.iterations == 0):
            raise ValueError('iterations 正向为 0，逆向须大于 0')
        if self.mode != 'forward' and not self.objectives:
            raise ValueError('objectives 逆向设计须给出目标')
        if self.minFeatureNm < self.gridNm:
            raise ValueError('minFeatureNm 不得小于网格间距')
        if self.densityLower >= self.densityUpper:
            raise ValueError('densityLower 必须小于 densityUpper')
        if (self.mode in ('geometry', 'joint')) != bool(self.variables):
            raise ValueError('variables 仅几何与联合优化须提供几何自由变量')
        unique(((v.guide, v.point, v.parameter) for v in self.variables), 'variables')
        ports = {p.id: p for p in self.ports}
        if {p.side for p in self.ports} != {'left', 'right'}:
            raise ValueError('ports 需要左侧输入和右侧输出')
        for i, guide in enumerate(self.guides):
            for key, side in [('start', 'left'), ('end', 'right')]:
                port = ports.get(getattr(guide, key))
                if port is None or port.side != side:
                    raise ValueError(f'guides.{i}.{key} 端口缺失或方向错误')
        for i, case in enumerate(self.cases):
            for j, entry in enumerate(case.inputs):
                port = ports.get(entry.port)
                if port is None or port.side != 'left' or entry.mode not in port.modes:
                    raise ValueError(f'cases.{i}.inputs.{j} 输入端口或模式无效')
        for i, obj in enumerate(self.objectives):
            if obj.case not in {c.id for c in self.cases}:
                raise ValueError(f'objectives.{i}.case 引用了未知工况')
            for j, entry in enumerate(obj.outputs):
                port = ports.get(entry.port)
                if port is None or port.side != 'right' or entry.mode not in port.modes:
                    raise ValueError(f'objectives.{i}.outputs.{j} 输出端口或模式无效')
        return self


class DeviceProject(Contract):
    projectId: Identifier
    revision: Size
    designVersion: Size
    config: DeviceConfig
    taskId: Identifier | None = None
    structureVersion: str | None = Field(default=None, min_length=1)


class DeviceRequest(Contract):
    requestId: str
    configVersion: int
    config: DeviceConfig


class DeviceStructure(Contract):
    version: str = Field(min_length=1)
    widthUm: Positive
    heightUm: Positive
    gridNm: Positive
    ports: list[Port]
    guides: list[Guide]
    mask: Mask


class Measurement(Channel):
    power: Nonnegative


class CaseMetrics(Contract):
    id: Identifier
    wavelength: int
    normalization: Literal['incident', 'single']
    incidentPower: Nonnegative
    referencePower: Nonnegative
    outputs: list[Measurement]
    total: Nonnegative


class CaseResult(CaseMetrics):
    field: FieldMatrix
    balance: dict[str, float]


class Term(Contract):
    objective: Objective
    measured: list[Nonnegative]
    loss: Nonnegative
    met: bool
    decision: bool | None = None


class DevicePoint(Contract):
    iteration: Count
    elapsedSec: Nonnegative
    structure: DeviceStructure
    valuesNm: list[float]
    cases: list[CaseMetrics]
    terms: list[Term]
    loss: Nonnegative
    met: bool | None = None
    highLowGap: float | None = None


class DeviceResult(Contract):
    format: Literal['photonic-v1']
    source: Literal['live', 'precomputed']
    taskId: str
    configVersion: int
    config: DeviceConfig
    structure: DeviceStructure
    cases: list[CaseResult]
    curve: list[DevicePoint]
    logs: list[LogEntry]
    metadata: Metadata

    @model_validator(mode='after')
    def consistent(self) -> Self:
        ids = [(c.id, c.wavelength) for c in self.config.cases]
        if ([(c.id, c.wavelength) for c in self.cases] != ids
                or [p.iteration for p in self.curve] != list(range(self.config.iterations + 1))
                or self.curve[-1].structure != self.structure
                or self.structure.ports != self.config.ports):
            raise ValueError('结构、工况或迭代序列与配置不一致')
        if self.curve[-1].cases != [CaseMetrics.model_validate(c.model_dump(exclude={'field', 'balance'}))
                                    for c in self.cases]:
            raise ValueError('末轮指标与场结果不一致')
        return self


class DeviceSnapshot(Contract):
    kind: Literal['snapshot']
    format: Literal['photonic-v1']
    taskId: str
    structureVersion: str
    configVersion: int
    status: Literal['queued', 'running', 'cancelling', 'complete', 'failed', 'cancelled']
    sequence: Count
    iteration: Count
    total: Count
    curve: list[DevicePoint]
    logs: list[LogEntry]
    structure: DeviceStructure | None = None
    reason: str | None = None


class DeviceProgress(TaskIdentity):
    format: Literal['photonic-v1']
    kind: Literal['progress']
    iteration: Count
    total: Count
    point: DevicePoint
    log: LogEntry
    structure: DeviceStructure


class DeviceTestRequest(Contract):
    format: Literal['photonic-v1']
    sequence: Size
    structureVersion: str
    conditions: OperatingCase


class DeviceTestResult(DeviceTestRequest):
    source: Literal['live']
    result: CaseResult
