from time import perf_counter

import autograd.numpy as anp
import numpy as np
from autograd import make_vjp
from pydantic import ValidationError
from threadpoolctl import threadpool_limits

from schema.device import DeviceConfig
from .design import Design
from .ports import CaseSolver, layout, validate_modes
from .optimize import _BETA

FORMAT = 'photonic-v1'
MODEL = '二维 FDFD Hz，SiO₂ 对称包层，平板 TE₀ 有效折射率，材料无损且忽略色散'


def validate_config(config):
    g = layout(config)
    targets = {obj['case'] for obj in config['objectives']}
    if config['iterations'] and not any(c['id'] in targets and any(i['amplitude'] for i in c['inputs'])
                                        for c in config['cases']):
        raise ValueError('cases', '逆向设计至少需要一个带目标且有输入的工况')
    Design(config, g, validate_only=True)
    validate_modes(config, g)
    return g


def validate_test(config, conditions):
    try:
        test = DeviceConfig.model_validate({**config, 'cases': [conditions], 'objectives': [],
                                            'mode': 'forward', 'variables': [], 'iterations': 0})
    except ValidationError as exc:
        raise ValueError('conditions', exc.errors()[0]['msg']) from exc
    validate_modes(test.model_dump(exclude_none=True), layout(config))


def _measure(obj, powers):
    channels = [powers[o['port'], o['mode']] for o in obj['outputs']]
    total = sum(channels)
    if obj['kind'] == 'ratio':
        measured = anp.array(channels) / anp.maximum(total, 1e-15)
        error = measured - anp.array(obj['ratios'])
    else:
        measured = anp.array([total])
        error = measured - obj['target']
        if obj['kind'] == 'min':
            error = anp.minimum(error, 0.0)
        elif obj['kind'] == 'max':
            error = anp.maximum(error, 0.0)
    return obj['weight'] * anp.sum(error**2), measured, error, total


def objective(terms, powers):
    return sum(_measure(obj, powers)[0] for obj in terms)


def _term(obj, powers):
    loss, measured, error, total = _measure(obj, powers)
    met = bool(np.max(abs(error)) <= obj['tolerance'])
    if obj['kind'] == 'ratio' and total <= 1e-15:
        met = False
    item = dict(objective=obj, measured=measured.tolist(), loss=float(loss), met=met)
    if 'threshold' in obj:
        item['decision'] = bool(total > obj['threshold'])
        item['met'] &= bool(total > obj['threshold'] if obj['kind'] == 'min' else total < obj['threshold'])
    return item


def _case_metrics(case, solver, powers):
    return dict(id=case['id'], wavelength=case['wavelength'], normalization=case['normalization'],
                incidentPower=solver.incident_power, referencePower=solver.reference_power,
                outputs=[dict(port=p, mode=m, power=float(v)) for (p, m), v in powers.items()],
                total=float(sum(powers.values())))


def fixed_case(config, density, request):
    case = request['conditions']
    solver = CaseSolver(config, case)
    powers, field, _, balance = solver.solve(density)
    result = dict(**_case_metrics(case, solver, powers), field=field, balance=balance)
    return dict(**request, source='live', result=result)


def _structure(g, config, design, values, density, version):
    nx, ny = g.shape
    return dict(version=version, gridNm=g.grid, widthUm=nx * g.grid / 1000,
                heightUm=ny * g.grid / 1000, ports=config['ports'], guides=design.guides(values),
                mask=dict(columns=nx, rows=ny, values=density.T.ravel().tolist()))


def verify_arrays(result, arrays):
    config, structure = result['config'], result['structure']
    g = layout(config)
    design = Design(config, g)
    if 'pixels' not in arrays or 'density' not in arrays:
        raise ValueError('缺少复算密度')
    values = design.from_saved(structure['guides'], arrays['pixels'])
    density = arrays['density']
    rebuilt = _structure(g, config, design, values, density, structure['version'])
    rebuilt['guides'] = structure['guides']  # from_saved 已校验尺寸和锁定值，避免归一化往返的末位舍入。
    if (density.dtype.kind != 'f' or density.shape != g.shape
            or not np.allclose(design.density(values), density, rtol=0, atol=1e-12)
            or rebuilt != structure):
        raise ValueError('保存的几何、像素与结构不一致')
    for case in result['cases']:
        for component in ('Ex', 'Ey', 'Hz'):
            key = f"{component}_{case['id']}"
            if key not in arrays:
                raise ValueError(f'缺少工况场 {key}')
            data = arrays[key]
            if data.shape != g.full_shape or data.dtype.kind != 'c' or not np.isfinite(data).all():
                raise ValueError(f'工况场无效 {key}')


def _point(config, structure, iteration, metrics, terms):
    guides = {guide['id']: guide for guide in structure['guides']}
    values = [guides[v['guide']]['points'][v['point']][v['parameter']] for v in config['variables']]
    point = dict(iteration=iteration, structure=structure, valuesNm=values, cases=metrics,
                 terms=terms, loss=sum(t['loss'] for t in terms))
    if terms:
        point['met'] = all(t['met'] for t in terms)
    high, low = [], []
    for term in terms:
        if 'decision' in term:
            (high if term['objective']['kind'] == 'min' else low).append(term['measured'][0])
    if high and low:
        point['highLowGap'] = min(high) - max(low)
    return point


def _evaluate(solver, density, channels, objectives):
    def evaluate(rho):
        powers = solver.powers(rho)
        return anp.array([objective(objectives, powers), *(powers[k] for k in channels)])

    pullback, measured = make_vjp(evaluate)(density)
    return pullback, dict(zip(channels, measured[1:]))


@threadpool_limits.wrap(limits=1, user_api='blas')
def run(config, task_id, version, config_version, progress, cancelled, source):
    started = perf_counter()

    def checkpoint():
        if cancelled():
            raise InterruptedError

    checkpoint()
    config = DeviceConfig.model_validate(config).model_dump(exclude_none=True)
    g = layout(config)
    design = Design(config, g)
    values = design.initial
    total = config['iterations']
    parameters = dict(cells=g.cells, filterRadiusCells=config['minFeatureNm'] / g.grid,
                      projectionBeta=_BETA, learningRate=config['learningRate'])
    cache, solvers = {}, {}
    channels = [(p['id'], mode) for p in config['ports'] if p['side'] == 'right' for mode in p['modes']]
    targets = {}
    for case in config['cases']:
        checkpoint()
        key = case['id']
        solver = CaseSolver(config, case, checkpoint, cache)
        solvers[key] = solver
        targets[key] = [obj for obj in config['objectives'] if obj['case'] == key]
        parameters.update({f'{name}_{key}': float(v) for name, v in solver.parameters.items()})

    curve, logs, results, arrays = [], [], [], {}
    m = v = 0.0
    for iteration in range(total + 1):
        checkpoint()
        final = iteration == total
        if final:
            density = design.density(values)
            arrays['density'] = density
            arrays['pixels'] = design.pixels(values)
        else:
            backprop, density = make_vjp(design.density)(values)
            gradient = np.zeros_like(density)
        metrics, terms = [], []
        for case in config['cases']:
            checkpoint()
            key = case['id']
            solver = solvers[key]
            if final:
                powers, field, raw, balance = solver.solve(density)
                results.append(dict(**_case_metrics(case, solver, powers), field=field, balance=balance))
                arrays.update({f'{k}_{key}': a for k, a in raw.items()})
            elif targets[key] and solver.incident_power:
                pullback, powers = _evaluate(solver, density, channels, targets[key])
                checkpoint()
                gradient += pullback(np.r_[1., np.zeros(len(channels))])
            else:
                powers = solver.powers(density)
            metrics.append(_case_metrics(case, solver, powers))
            terms.extend(_term(obj, powers) for obj in targets[key])
        checkpoint()
        structure = _structure(g, config, design, values, density, version)
        point = _point(config, structure, iteration, metrics, terms)
        summary = config['name']
        point['elapsedSec'] = perf_counter() - started
        log = dict(sequence=iteration + 1, iteration=iteration, level='info',
                   message=f"迭代 {iteration}/{total}，{summary}，损失 {point['loss']:.6f}，累计 {point['elapsedSec']:.2f} 秒")
        curve.append(point)
        logs.append(log)
        progress(dict(format=FORMAT, iteration=iteration, total=total, point=point, log=log, structure=structure))
        checkpoint()
        if not final:
            grad = backprop(gradient)
            t = iteration + 1
            m = 0.9 * m + 0.1 * grad
            v = 0.999 * v + 0.001 * grad**2
            update = (m / (1 - 0.9**t)) / (np.sqrt(v / (1 - 0.999**t)) + 1e-8)
            values = np.clip(values - config['learningRate'] * update, 0.0, 1.0)

    result = dict(source=source, taskId=task_id, configVersion=config_version,
                  format=FORMAT, cases=results, config=config, structure=structure, curve=curve, logs=logs,
                  metadata=dict(engineVersion='0.2.0', seed=config['seed'],
                                elapsedSec=point['elapsedSec'], model=MODEL, parameters=parameters))
    checkpoint()
    return result, arrays
