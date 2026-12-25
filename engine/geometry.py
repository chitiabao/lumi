from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class Layout:
    shape: tuple[int, int]
    grid: float  # nm
    pml: int
    lead: int
    margin: int
    centers: dict[str, float]  # 相对设计区底边的网格坐标
    widths: dict[str, float]  # nm

    @property
    def offset(self):
        return self.pml + self.lead, self.pml + self.margin

    @property
    def full_shape(self):
        return tuple(n + 2 * pad for n, pad in zip(self.shape, self.offset))

    @property
    def cells(self):
        return self.full_shape[0] * self.full_shape[1]

    def profile(self, port):
        y = np.arange(self.full_shape[1]) - self.offset[1] - self.centers[port]
        half = self.widths[port] / (2 * self.grid)
        return np.clip(np.minimum(y + 1, half) - np.maximum(y, -half), 0, 1)
