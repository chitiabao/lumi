from typing import Annotated, Literal

from pydantic import ConfigDict, Field, model_validator

from .models import Contract, Count, Positive, Size

Id = Annotated[str, Field(pattern=r'^[a-zA-Z][a-zA-Z0-9_-]{0,63}$')]
Nm = Annotated[float, Field(ge=1200, le=1700)]


class ChipWire(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)


class Phasor(ChipWire):
    re: float
    im: float


class ChipPort(ChipWire):
    id: Id
    direction: Literal['in', 'out']
    mode: Literal['TE0', 'TE1'] = 'TE0'


class ChipModel(ChipWire):
    id: Id
    version: str = Field(min_length=1)
    kind: Literal['coupler', 'waveguide', 'phase', 'extracted']
    ports: list[ChipPort]
    params: dict[str, float] = {}
    minNm: Nm = 1200
    maxNm: Nm = 1700
    reference: str = 'facet'
    direction: Literal['forward'] = 'forward'
    reflection: Literal['neglected'] = 'neglected'
    units: Literal['nm,um,rad,dB'] = 'nm,um,rad,dB'
    # 波长 nm 字符串 → 输出行、输入列的前向复振幅传输块。
    samples: dict[str, list[list[Phasor]]] = {}
    calibration: dict = {}


class ChipLibraryEntry(ChipWire):
    id: Id
    version: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=128)
    model: ChipModel
    deviceProjectId: str
    taskId: str
    structureVersion: str
    structureDigest: str
    portMap: dict[str, str]
    references: list[str]


class ChipInstance(ChipWire):
    id: Id
    ref: Id
    name: str = ''
    params: dict[str, float] = {}


class ChipLink(ChipWire):
    id: Id
    source: str
    target: str
    lengthUm: float = Field(default=0, ge=0)
    neff: Positive = 2.4
    lossDb: float = Field(default=0, ge=0)


class Circuit(ChipWire):
    id: Id
    ports: list[ChipPort]
    instances: list[ChipInstance]
    links: list[ChipLink]
    # 外部端口 → 本层 instance.port，层级路径使用 / 分隔，不含根定义。
    bindings: dict[str, str]


class ChipDesign(ChipWire):
    root: Id
    circuits: list[Circuit]
    models: list[ChipModel]
    switches: list[str] = []
    # 叶实例路径覆盖共享定义，模型 id 在同一设计内唯一。
    overrides: dict[str, Id] = {}
    layout: dict = {}


class ChipControl(ChipWire):
    target: list[int] = []
    word: str = ''
    phases: dict[str, float] = {}
    table: dict[str, str] = {}


class ChipTest(ChipWire):
    mode: Literal['single', 'route', 'all', 'sweep'] = 'single'
    centerNm: Nm = 1550
    wavelengths: list[Nm] = Field(default_factory=lambda: list(range(1540, 1561)), max_length=501)
    inputs: dict[str, Phasor] = {}
    power: Positive = 1


class ChipRules(ChipWire):
    maxLossDb: float = 3
    maxXtDb: float = -20
    boundary: Literal['on-chip'] = 'on-chip'


class ChipConfig(ChipWire):
    format: Literal['chip-v1']
    name: str = Field(min_length=1, max_length=128)
    requirement: str = ''
    assumptions: list[str] = []
    design: ChipDesign
    control: ChipControl = ChipControl()
    test: ChipTest = ChipTest()
    rules: ChipRules = ChipRules()
    view: dict = {}
    evidence: list[dict] = []


class ChipSnapshot(ChipWire):
    projectId: str
    revision: Size
    designVersion: Size
    parent: Count
    config: ChipConfig


class ChipRequest(ChipWire):
    projectId: str
    revision: Size
    requestId: str = Field(min_length=1, max_length=128)
    fresh: bool = False


class ChipMetric(ChipWire):
    state: Literal['ok', 'zero-leakage', 'zero-target', 'off']
    lossDb: float | None
    xtDb: float | None
    passed: bool

    @model_validator(mode='after')
    def check_values(self):
        if (self.lossDb is not None) != (self.state in ('ok', 'zero-leakage')) or (
                self.xtDb is not None) != (self.state == 'ok'):
            raise ValueError('指标状态与 dB 数值不符')
        if self.passed and self.lossDb is None:
            raise ValueError('无有效目标不能判为达标')
        return self


class ChipMatrix(ChipWire):
    inputIds: list[Id]
    outputIds: list[Id]
    wavelengthNm: Nm
    word: str
    target: list[int]
    powers: list[list[Annotated[float, Field(ge=0)]]]
    normalization: Literal['output/incident'] = 'output/incident'

    @model_validator(mode='after')
    def check_axes(self):
        if len(self.powers) != len(self.inputIds) or any(len(row) != len(self.outputIds) for row in self.powers):
            raise ValueError('功率矩阵必须为输入行、输出列')
        return self


class ChipRun(ChipWire):
    taskId: str
    projectId: str
    revision: Size
    designVersion: Size
    solver: str
    source: Literal['live', 'cache', 'archive']
    origin: str
    result: dict


RequestKey = Annotated[str, Field(min_length=1, max_length=128, pattern=r'\S')]


class ChipBaselineRequest(ChipWire):
    sourceRevision: Size
    sourceRunId: str


class ChipBaseline(ChipBaselineRequest):
    baselineId: str
    projectId: str
    solver: str
    conditions: dict
    digest: str


class ChipModelChangeIntent(ChipWire):
    expectedRevision: Size
    operation: Literal['replace', 'place', 'revert'] = 'replace'
    baselineId: str = ''
    modelId: str = ''
    version: str = ''
    path: str = ''
    scope: Literal['current', 'all'] = 'current'
    revertId: str = ''


class ChipModelChangePreview(ChipWire):
    intent: ChipModelChangeIntent
    paths: list[str]
    before: dict
    after: dict
    missing: list[float]
    conflicts: list[str]
    staleRuns: list[str]
    canRetest: bool
    digest: str
    restoredPaths: list[str] = []
    instanceId: str = ''


class ChipModelChangeRequest(ChipWire):
    intent: ChipModelChangeIntent
    digest: str
    requestId: RequestKey
    retest: bool = False


class ChipComparison(ChipWire):
    kind: Literal['fixed', 'reroute', 'incompatible']
    reasons: list[str] = []
    before: dict = {}
    after: dict = {}
    counts: dict[str, int] = {}
    rows: list[dict] = []
    reference: str = ''


class ChipModelChangeRunRequest(ChipWire):
    mode: Literal['fixed', 'reroute']
    requestId: RequestKey


class ChipModelChangeAttempt(ChipModelChangeRunRequest):
    attemptId: str
    taskId: str
    status: Literal['queued', 'running', 'cancelling', 'cancelled', 'interrupted', 'failed', 'complete']
    reason: str = ''
    report: ChipComparison | None = None


class ChipModelChange(ChipWire):
    changeId: str
    projectId: str
    revision: Size
    preview: ChipModelChangePreview
    attempts: list[ChipModelChangeAttempt] = []


class ChipModelChangeCreate(ChipWire):
    modelId: Id
    version: str
    digest: str
    name: str = Field(min_length=1, max_length=128)
    requestId: RequestKey


class ChipExtractionRequest(ChipWire):
    deviceProjectId: str
    revision: Size
    taskId: str
    structureVersion: str
    id: Id
    name: str = Field(min_length=1, max_length=128)
    version: str = Field(min_length=1, max_length=128)
    portMap: dict[str, str] = {}
    wavelengths: list[Nm] = Field(min_length=1, max_length=501)
    chipProjectId: str = ''
    chipRevision: Count = 0
    mergeVersion: str = ''


class ChipExtractionPreflight(ChipWire):
    portMap: dict[str, str]
    wavelengths: list[Nm]
    missing: list[Nm]
    solves: Count
    resources: dict
    issues: list[str]
    digest: str


class ChipExtractionCreate(ChipWire):
    requestId: RequestKey
    request: ChipExtractionRequest
    digest: str


class ChipExtractionPublish(ChipWire):
    digest: str


class ChipExtraction(ChipExtractionCreate):
    taskId: str
    status: Literal['queued', 'running', 'cancelled', 'failed', 'interrupted', 'complete', 'published']
    done: Count
    total: Count
    stage: str = ''
    reason: str = ''
    previewDigest: str = ''
    entry: ChipLibraryEntry | None = None
    evidence: dict = {}
