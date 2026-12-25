from typing import Literal

from .chip import ChipConfig, ChipPort, ChipRules, ChipTest
from .device import DeviceConfig, Objective, OperatingCase, Port
from .models import Contract


class TemplatePreviewPort(Contract):
    id: str
    side: Literal['left', 'right']
    centerNm: float


class TemplatePreview(Contract):
    ports: list[TemplatePreviewPort]
    nodes: list[str]


class TemplateStep(Contract):
    label: str
    target: Literal['project', 'simulation', 'setup', 'ports', 'guides', 'cases', 'goals', 'run', 'results']


class TemplateMeta(Contract):
    id: str
    kind: Literal['chip', 'device', 'circuit']
    category: str
    name: str
    summary: str
    description: str
    study: str
    estimateHint: str
    assumptions: list[str]
    limits: list[str]
    preview: TemplatePreview
    defaults: dict[str, str | int | float]
    ports: list[Port] | list[ChipPort]
    cases: list[OperatingCase] | list[ChipTest]
    objectives: list[Objective] | list[ChipRules]
    nextSteps: list[TemplateStep]
    example: str | None = None


class TemplateDetail(Contract):
    meta: TemplateMeta
    config: ChipConfig | DeviceConfig
