from pydantic import ValidationError

from engine import resources
from engine.device import validate_config
from engine.mesh import mesh_size, recommendations
from schema.device import DeviceConfig
from schema.estimate import EstimateResponse


def check(config, root, conditions=None):
    prediction = resources.estimate(config, conditions)
    host = resources.snapshot(root)
    decision = resources.decide(config, host, prediction, fixed=conditions is not None)
    if decision.risk == 'insufficient' and conditions is None:
        decision = resources.decide(config, host, prediction, options=recommendations(config))
    return prediction, decision


def preview(body, root, timings):
    raw = body.config
    grid = raw.get('gridNm')
    if type(grid) is not int or not 10 <= grid <= 100:
        grid = None
    errors, presets = {}, []
    size = prediction = decision = None
    host = resources.snapshot(root)
    try:
        config = DeviceConfig.model_validate(raw).model_dump(exclude_none=True)
        presets = recommendations(config)
        size = mesh_size(config, validate_config(config))
        prediction = resources.estimate(config, timings=timings)
        decision = resources.decide(config, host, prediction, options=presets)
    except ValidationError as exc:
        for issue in exc.errors():
            message = issue['msg'].removeprefix('Value error, ')
            key = '.'.join(map(str, issue['loc'])) or message.partition(' ')[0]
            errors[key] = message
        if grid is None:
            errors['gridNm'] = '网格间距须为 10–100 nm 的整数'
        # 仅为提取物理尺度校验独立副本，绝不将替代间距用于估算或提交。
        try:
            physical = {k: v for k, v in raw.items() if k not in ('initialMask', 'topologyMask')}
            scales = DeviceConfig.model_validate(dict(physical, gridNm=10)).model_dump(exclude_none=True)
        except ValidationError:
            pass
        else:
            presets = recommendations(scales)
    except ValueError as exc:
        errors[exc.args[0]] = exc.args[-1]
    return EstimateResponse(configVersion=body.configVersion, gridNm=grid, presets=presets, size=size,
                            snapshot=host, estimate=prediction, decision=decision, errors=errors)
