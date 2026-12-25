import argparse
import json
import platform
from pathlib import Path
from time import perf_counter
from uuid import uuid4

import numpy as np
import psutil
from autograd import value_and_grad
from threadpoolctl import threadpool_limits

from engine.design import Design
from engine.device import _structure, validate_config
from engine.examples import router
from engine.ports import CaseSolver
from engine.resources import workload
from schema.device import DeviceConfig, DeviceResult


def wire_bytes(payload):
    return len(json.dumps(payload, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode())


def profile(config):
    geo = validate_config(config)
    design = Design(config, geo)
    density = design.density(design.initial)
    structure = _structure(geo, config, design, design.initial, density, uuid4().hex)
    timings, cache = [], {}
    for case in config['cases']:
        start = perf_counter()
        solver = CaseSolver(config, case, cache=cache)
        reference = perf_counter()
        powers, field, _, balance = solver.solve(density)
        forward = perf_counter()
        power, gradient = value_and_grad(lambda d: sum(solver.powers(d).values()))(density)
        end = perf_counter()
        np.testing.assert_allclose(power, sum(powers.values()), rtol=1e-8)
        if not np.isfinite(gradient).all() or solver.reference_power <= 0:
            raise ArithmeticError('梯度或参考功率异常')
        outputs = [dict(port=p, mode=m, power=float(v)) for (p, m), v in powers.items()]
        timings.append(dict(id=case['id'], wavelength=case['wavelength'], balance=balance,
                            referencePower=solver.reference_power, referenceSec=reference-start,
                            forwardSec=forward-reference, valueAndGradSec=end-forward,
                            outputs=outputs, fieldBytes=wire_bytes(field)))
    return dict(cells=geo.cells, work=workload(config, geo).cellSolves,
                frameBytes=wire_bytes(structure), timings=timings)


def run_design(config, save):
    from engine.optimize import optimize, fixed_test
    task_id, version = uuid4().hex, uuid4().hex
    frames = []
    result, arrays = optimize(config, task_id, version, 1, lambda p: frames.append(wire_bytes(p)),
                              lambda: False, source='precomputed' if save else 'live')
    DeviceResult.model_validate(result)
    tests = []
    for index, (case, expected) in enumerate(zip(config['cases'], result['cases']), 1):
        request = dict(format=result['format'], structureVersion=version, sequence=index, conditions=case)
        start = perf_counter()
        outputs = fixed_test(config, arrays['density'], request)['result']['outputs']
        tests.append(dict(**request, outputs=outputs, elapsedSec=perf_counter()-start))
        np.testing.assert_allclose([o['power'] for o in outputs],
                                   [o['power'] for o in expected['outputs']], rtol=1e-8)
    if save:
        from backend.storage import Store
        Store(save).save_result(result, arrays)
    return dict(taskId=task_id, structureVersion=version, initial=result['curve'][0],
                final=result['curve'][-1], metadata=result['metadata'], tests=tests,
                resultBytes=wire_bytes(result), progressBytes=sum(frames))


def run_devices(directory):
    from backend.storage import Store
    from engine.resources import decide, estimate, snapshot
    from engine.examples import bend, converter, splitter, xor
    from engine.optimize import fixed_test, optimize
    from schema.device import DeviceRequest

    custom = Path(__file__).parents[1] / 'examples' / 'splitter-20-30-50.json'
    configs = {'router': router(), 'equal': splitter(), 'biased': splitter((0.7, 0.3)),
               'converter': converter(), 'xor': xor(), 'geometry': bend(), 'joint': bend('joint'),
               'custom': DeviceRequest.model_validate_json(custom.read_bytes()).config.model_dump(exclude_none=True)}
    store = Store(directory)
    if any(store.directory(key).exists() for key in configs):
        raise FileExistsError('指定目录已有算例，请提供新的输出目录')
    summary = {}
    for key, config in configs.items():
        validate_config(config)
        decision = decide(config, snapshot(directory), estimate(config))
        if decision.risk == 'insufficient':
            raise ValueError('；'.join(decision.reasons + decision.suggestions))
        version = uuid4().hex
        result, arrays = optimize(config, key, version, 1, lambda _: None, lambda: False, source='precomputed')
        store.save_result(result, arrays)
        saved, density = store.replay(key)
        errors = []
        for i, (case, expected) in enumerate(zip(config['cases'], saved.cases), 1):
            request = dict(format=saved.format, sequence=i, structureVersion=version, conditions=case)
            replay = fixed_test(config, density, request)['result']
            errors.extend(abs(a['power'] - b.power) for a, b in zip(replay['outputs'], expected.outputs))
        first, last = result['curve'][0], result['curve'][-1]
        summary[key] = dict(initialLoss=first['loss'], loss=last['loss'], met=last['met'],
                            valuesNm=last['valuesNm'], measured=[t['measured'] for t in last['terms']],
                            cells=result['metadata']['parameters']['cells'], elapsedSec=last['elapsedSec'],
                            maxPowerError=max(errors), residual=max(abs(k.balance['residual']) for k in saved.cases))
    return summary


def main():
    parser = argparse.ArgumentParser(description='光子器件 CPU 基准、优化与固定结构复算')
    parser.add_argument('action', choices=['profile', 'optimize', 'example', 'devices'])
    parser.add_argument('--output', type=Path, help='example 或 devices 的新算例存储目录')
    parser.add_argument('--grid', type=int, default=80)
    parser.add_argument('--iterations', type=int, default=10)
    args = parser.parse_args()
    if args.action in ('example', 'devices') and args.output is None:
        parser.error('请用 --output 指定新的算例目录')
    start = perf_counter()
    with threadpool_limits(limits=1):
        if args.action == 'devices':
            stats = dict(devices=run_devices(args.output))
        else:
            config = DeviceConfig.model_validate(dict(router(), gridNm=args.grid, iterations=args.iterations))
            config = config.model_dump(exclude_none=True)
            stats = profile(config) if args.action == 'profile' else run_design(
                config, args.output if args.action == 'example' else None)
            stats['config'] = config
    memory = psutil.Process().memory_info()
    if hasattr(memory, 'peak_wset'):
        peak = memory.peak_wset
    else:
        import resource
        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if platform.system() == 'Darwin' else 1024)
    print(json.dumps(dict(**stats, elapsedSec=perf_counter()-start, peakMiB=peak/2**20),
                     ensure_ascii=False, indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
