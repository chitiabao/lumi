import autograd.numpy as anp
import numpy as np
from ceviche import fdfd_hz
from ceviche.constants import C_0, EPSILON_0
from scipy.linalg import eigh_tridiagonal
from scipy.optimize import brentq
from threadpoolctl import threadpool_limits


class _Hz(fdfd_hz):
    @threadpool_limits.wrap(limits=1, user_api='blas')
    def solve(self, source_z):
        return super().solve(source_z)

    def _grid_average_2d(self, eps_vec):
        # Ceviche 0.1.3 uses forward differences for E. Average eps on those
        # same edges, so a mirrored dielectric also mirrors the Yee operator.
        eps = eps_vec.reshape(self.shape)
        return tuple(((eps + anp.roll(eps, -1, axis=axis)) / 2).flatten()
                     for axis in (1, 0))


def _slab(material, thickness, k0):
    # Lossless telecom-band index approximation. TE even slab dispersion.
    core = {'SOI': 3.48, 'SiN': 2.0}[material]
    clad = 1.444
    v = k0 * thickness / 2 * np.sqrt(core**2 - clad**2)
    u = brentq(lambda x: x - v * np.cos(x), 0, min(v, np.pi / 2))
    return core, clad, np.sqrt(core**2 - (2 * u / (thickness * k0))**2)


def _guided_mode(config, g, wavelength, port, mode, key):
    if not 1200 <= wavelength <= 1700:
        raise ValueError('wavelength', '波长须在 1200 至 1700 nm 之间')
    dx = g.grid * 1e-9
    k0 = 2 * np.pi / (wavelength * 1e-9)
    core, clad, slab = _slab(config['material'], config['thicknessNm'] * 1e-9, k0)
    straight = clad**2 + (slab**2 - clad**2) * g.profile(port)
    # 将横截面广义特征方程变换为对称三对角形式，沿用 Ceviche 的介电常数偏移。
    eps = straight + 1e-5
    edge = 2 / (eps[:-1] + eps[1:])
    diag = eps * ((k0 * dx)**2 - np.r_[1 / eps[0], edge] - np.r_[edge, 1 / eps[-1]])
    off = edge * np.sqrt(eps[:-1] * eps[1:])
    if mode not in ('TE0', 'TE1'):
        raise ValueError(key, '仅支持 TE0 和 TE1 模式')
    index = len(eps) - 1 - int(mode[-1])
    eigen, vec = eigh_tridiagonal(diag, off, select='i', select_range=(index, index))
    if not (k0 * clad * dx)**2 < eigen[0] < 4:
        raise ValueError(key, f'端口 {port} 在 {wavelength} nm 的 {mode} 截止或网格无法解析，请调整宽度、厚度或网格')
    q = np.sqrt(eigen[0]) / dx
    h = vec[:, 0] * np.sqrt(eps)
    # TE0 为正，TE1 固定下瓣为正，避免本征矢量任意符号改变相干输入相位。
    if mode == 'TE1':
        lower = np.arange(len(h)) + 0.5 < g.offset[1] + g.centers[port]
        h /= np.copysign(abs(h).max(), h[lower].sum())
    else:
        h /= h[np.argmax(abs(h))]
    return core, clad, slab, straight, k0, q, h


def _project_mode(fields, x, dx, e, h, mode_power):
    _, ey, hz = fields
    # Real mode profiles. Reciprocal overlap cancels the backward wave.
    overlap = anp.sum(0.5 * (ey[x - 1] + ey[x]) * h + hz[x] * e)
    return (dx / 4)**2 * anp.abs(overlap)**2 / mode_power


class _WaveguideSolver:
    def _initialize(self, g, straight, k0, clad, slab):
        self.geometry = g
        self.dx = g.grid * 1e-9
        self.omega = k0 * C_0
        self.background = clad**2
        self.contrast = slab**2 - self.background
        self.sim = _Hz(self.omega, self.dx, np.tile(straight, (g.full_shape[0], 1)),
                       [g.pml, g.pml])
        self.source_x = g.pml + g.lead // 3
        self.monitor_x = g.full_shape[0] - self.source_x - 1
        self.fixed = np.zeros(g.full_shape)
        self.source = np.zeros(g.full_shape, complex)

    def _calibrate(self, straight, q, h):
        eps = straight + 1e-5
        theta = 2 * np.arcsin(q * self.dx / 2)
        e = h * q * np.cos(theta / 2) / (self.omega * EPSILON_0 * eps)
        mode_power = 0.5 * self.dx * np.dot(e, h)
        # Residual of H(x)=step(x-s) exp(-i theta (x-s)) h(y) on two rows.
        first = h / (1j * self.omega * EPSILON_0 * eps * self.dx**2)
        rows = np.stack((first, -np.exp(1j * theta) * first))
        source = np.zeros_like(self.source)
        source[self.source_x - 1:self.source_x + 1] = rows
        self.sim.eps_r = np.tile(straight, (self.geometry.full_shape[0], 1))
        reference = self.sim.solve(source)
        power = float(_project_mode(reference, self.monitor_x, self.dx, e, h, mode_power))
        if not np.isfinite(power) or power <= 0:
            raise ValueError('gridNm', '直波导参考功率无效，请检查网格')
        return e, h, mode_power, rows, power, theta / self.dx

    def power_balance(self, fields):
        # 在无源区的四个 Yee 网格面计算净通量，包含辐射和非基模功率。
        ex, ey, hz = fields
        p = self.geometry.pml + 1
        left, right = self.source_x + 2, self.monitor_x
        bottom, top = p, hz.shape[1] - p - 2
        xs, ys = slice(left + 1, right + 1), slice(bottom + 1, top + 1)

        def flux(e, h1, h2):
            return 0.25 * self.dx * np.vdot(h1 + h2, e).real / self.reference_power

        incoming = flux(ey[left, ys], hz[left, ys], hz[left + 1, ys])
        outgoing = flux(ey[right, ys], hz[right, ys], hz[right + 1, ys])
        sides = (flux(ex[xs, bottom], hz[xs, bottom], hz[xs, bottom + 1])
                 - flux(ex[xs, top], hz[xs, top], hz[xs, top + 1]))
        return dict(netInput=incoming, netRight=outgoing, netSides=sides,
                    residual=incoming - outgoing - sides)

    def _fields(self, density):
        g = self.geometry
        if density.shape != g.shape:
            raise ValueError('density', '材料矩阵与设计区网格尺寸不符')
        x, y = g.offset
        mask = self.fixed + anp.pad(density, ((x, x), (y, y)), mode='constant')
        self.sim.eps_r = self.background + self.contrast * mask
        return self.sim.solve(self.source)

    def powers(self, density):
        return self._powers(self._fields(density))

    def _display(self, fields):
        arrays = dict(zip(('Ex', 'Ey', 'Hz'), fields))
        g = self.geometry
        p = g.pml
        ex, ey = arrays['Ex'], arrays['Ey']
        ex = ((ex + np.roll(ex, 1, axis=1)) / 2)[p:-p, p:-p]
        ey = ((ey + np.roll(ey, 1, axis=0)) / 2)[p:-p, p:-p]
        intensity = abs(ex)**2 + abs(ey)**2
        scale = g.grid / 1000
        field = dict(columns=ey.shape[0], rows=ey.shape[1], component='Ey',
                     origin='lower-left', normalization='peak',
                     xMinUm=-g.lead * scale, yMinUm=-g.margin * scale,
                     widthUm=ey.shape[0] * scale, heightUm=ey.shape[1] * scale,
                     real=(ey.real / (abs(ey).max() or 1)).T.ravel().tolist(),
                     intensity=(intensity / (intensity.max() or 1)).T.ravel().tolist())
        return field, arrays
