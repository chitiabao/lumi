from math import log10

from schema.chip import ChipMetric, ChipConfig
from .circuit import compile_circuit, validate

SOLVER = 'lumi-forward-te0/1'


def metrics(incident, target, leak, rules):
    loss = xt = None
    if incident <= 0:
        state = 'off'
    elif target <= 0:
        state = 'zero-target'
    else:
        loss = -10 * log10(target / incident)
        state = 'ok' if leak else 'zero-leakage'
        if leak:
            xt = 10 * log10(leak / target)
    return ChipMetric(state=state, lossDb=loss, xtDb=xt, passed=loss is not None and
                      loss <= rules.maxLossDb and (xt is None or xt <= rules.maxXtDb)).model_dump()


def wavelengths(c):
    return list(dict.fromkeys([c.test.centerNm] + (c.test.wavelengths if c.test.mode == 'sweep' else [])))


def inspect(c: ChipConfig):
    issues = validate(c.design, wavelengths(c))
    if issues:
        return issues
    net = compile_circuit(c.design, wavelengths(c))

    def issue(field, message, action):
        issues.append(dict(path=c.design.root, field=field, message=message, action=action))

    for port in c.test.inputs.keys() - set(net.inputs):
        issue('test.inputs.' + port, '输入端口不存在', '选择当前外部输入')
    for key in c.control.phases:
        if key not in net.models or net.models[key].kind != 'phase':
            issue('control.phases.' + key, '缺少移相器', '检查层级路径')
    if not net.inputs or not net.outputs:
        issue('ports', '没有输入或输出', '添加端口并进行映射')
    if c.test.mode != 'single':
        from .routing import validate_route
        validate_route(c, net, issue)
    return issues


def observation(net, nm, inputs, phases):
    outputs, internal = net.solve(nm, inputs, phases)

    def encode(mapping):
        return {k: dict(re=float(v.real), im=float(v.imag), power=float(abs(v)**2)) for k, v in mapping.items()}

    return dict(wavelengthNm=nm, inputs=encode(inputs), outputs=encode(outputs), internal=encode(internal),
                reference='facet', direction='forward', mode='TE0', reflection='neglected', phases=phases)


def simulate(c: ChipConfig, progress=lambda done, total: None):
    issues = inspect(c)
    if issues:
        raise ValueError(issues[0]['field'], issues[0]['message'])
    net = compile_circuit(c.design, wavelengths(c))
    nm = c.test.centerNm
    inputs = {key: complex(v.re, v.im) for key, v in c.test.inputs.items()}
    result = dict(mode=c.test.mode, inputIds=net.inputs, outputIds=net.outputs,
                  models={k: dict(id=m.id, version=m.version, kind=m.kind) for k, m in net.models.items()},
                  wavelengths=wavelengths(c), rules=c.rules.model_dump(), solver=SOLVER,
                  test=c.test.model_dump(), switches=list(c.design.switches))
    phases = c.control.phases
    if c.test.mode != 'single':
        from .routing import route_tests, settings
        result.update(route_tests(c, net, progress))
        phases = settings(c, result['word'])
    if inputs or c.test.mode == 'single':
        result['coherent'] = observation(net, nm, inputs, phases)
    return result
