from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

Fraction = Annotated[float, Field(ge=0, le=1)]
Positive = Annotated[float, Field(gt=0)]
Count = Annotated[int, Field(ge=0)]
Size = Annotated[int, Field(gt=0)]


class Contract(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, allow_inf_nan=False)


class Mask(Contract):
    columns: Size
    rows: Size
    values: list[Fraction]

    @model_validator(mode='after')
    def check_size(self) -> Self:
        if len(self.values) != self.columns * self.rows:
            raise ValueError('材料矩阵尺寸不匹配')
        return self


class FieldMatrix(Contract):
    columns: Size
    rows: Size
    origin: Literal['lower-left']
    normalization: Literal['peak']
    xMinUm: float
    yMinUm: float
    widthUm: Positive
    heightUm: Positive
    real: list[Annotated[float, Field(ge=-1, le=1)]]
    intensity: list[Fraction]
    component: Literal['Ey', 'Ez'] | None = None

    @model_validator(mode='after')
    def check_size(self) -> Self:
        if not self.columns * self.rows == len(self.real) == len(self.intensity):
            raise ValueError('光场矩阵尺寸不匹配')
        return self


class LogEntry(Contract):
    sequence: Count
    iteration: Count
    message: str
    level: Literal['info', 'warning', 'error']


class Metadata(Contract):
    engineVersion: str
    seed: int
    elapsedSec: float
    model: str
    parameters: dict[str, float]


class TaskIdentity(Contract):
    taskId: str
    sequence: Size


class Complete(TaskIdentity):
    kind: Literal['complete']
    structureVersion: str


class Failed(TaskIdentity):
    kind: Literal['failed']
    reason: str


class Cancelled(TaskIdentity):
    kind: Literal['cancelled']


class Health(Contract):
    status: Literal['ok']
    model: str
    maxCells: int
    maxWork: int
