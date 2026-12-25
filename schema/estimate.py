from typing import Literal

from pydantic import Field

from .models import Contract, Count, Positive, Size


class EstimateRequest(Contract):
    configVersion: Count
    config: dict[str, object]


class MeshSize(Contract):
    columns: Size
    rows: Size
    fullColumns: Size
    fullRows: Size
    cells: Size
    widthNm: Size
    heightNm: Size
    wavelengthCells: Positive
    widthCells: Positive


class MeshOption(Contract):
    preset: Literal['quick', 'standard', 'fine', 'verify']
    gridNm: int = Field(ge=10, le=100)
    targetNm: Count
    limiting: list[str]
    notes: list[str]
    error: str | None
    size: MeshSize | None


class HostSnapshot(Contract):
    sampledAt: str
    totalBytes: Count | None
    availableBytes: Count | None
    diskFreeBytes: Count | None
    cpuCount: Size | None
    cpuPercent: float | None


class Interval(Contract):
    low: float = Field(ge=0)
    high: float = Field(ge=0)


class Workload(Contract):
    calibrations: Count
    forward: Count
    adjoint: Count
    cellSolves: Count


class ResourceEstimate(Contract):
    workload: Workload
    peakBytes: Interval | None
    outputBytes: Interval | None
    writeBytes: Interval | None
    seconds: Interval | None
    basis: str
    extrapolated: bool


class Budget(Contract):
    reserved: float
    budget: float
    deficit: float


class Decision(Contract):
    risk: Literal['normal', 'tight', 'insufficient']
    conservative: bool
    memory: Budget | None
    disk: Budget | None
    reasons: list[str]
    suggestions: list[str]


class EstimateResponse(Contract):
    configVersion: Count
    presets: list[MeshOption]
    gridNm: int | None
    size: MeshSize | None
    snapshot: HostSnapshot
    estimate: ResourceEstimate | None
    decision: Decision | None
    errors: dict[str, str]
