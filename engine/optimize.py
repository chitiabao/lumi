import autograd.numpy as anp
import numpy as np
from autograd.scipy.signal import convolve


_BETA = 3.0


def _projection(shape, radius):
    pad = int(np.ceil(radius)) - 1
    x, y = np.ogrid[-pad:pad + 1, -pad:pad + 1]
    kernel = np.maximum(radius - np.hypot(x, y), 0.0)

    def filtered(values):
        full = convolve(values, kernel)
        return full[pad:pad + shape[0], pad:pad + shape[1]]

    weights = filtered(np.ones(shape))
    scale = np.tanh(_BETA / 2)

    def project(values):
        smooth = filtered(values) / weights
        projected = 0.5 * (1 + anp.tanh(_BETA * (smooth - 0.5)) / scale)
        return anp.where(projected < 0, 0., anp.where(projected > 1, 1., projected))

    return project


def optimize(config, task_id, version, config_version, progress, cancelled, source='live'):
    from .device import run
    return run(config, task_id, version, config_version, progress, cancelled, source)


def fixed_test(config, density, request):
    from .device import fixed_case
    return fixed_case(config, density, request)
