import json
from datetime import datetime, timezone
from pathlib import Path

import psutil

from engine.ports import layout
from schema.estimate import Budget, Decision, HostSnapshot, Interval, ResourceEstimate, Workload

# 仅供历史健康字段和关键资源不可测时使用。
REFERENCE_CELLS = 20_008
REFERENCE_WORK = REFERENCE_CELLS * 10


def _probe(read):
    try:
        return read()
    except (psutil.Error, OSError, NotImplementedError, AttributeError):
        return None


def disk_free(root):
    path = Path(root).resolve()
    while not path.exists() and path.parent != path:
        path = path.parent
    return psutil.disk_usage(str(path)).free


def snapshot(root):
    memory = _probe(psutil.virtual_memory)
    cores = _probe(lambda: len(psutil.Process().cpu_affinity())) or _probe(psutil.cpu_count)
    return HostSnapshot(sampledAt=datetime.now(timezone.utc).isoformat(),
                        totalBytes=memory.total if memory else None, availableBytes=memory.available if memory else None,
                        diskFreeBytes=_probe(lambda: disk_free(root)), cpuCount=cores, cpuPercent=_probe(psutil.cpu_percent))


def workload(config, g, conditions=None):
    steps = config['iterations'] if conditions is None else 0
    cases = config['cases'] if conditions is None else [conditions]
    active = [c for c in cases if any(i['amplitude'] for i in c['inputs'])]
    profiles = {(g.profile(p['id']).tobytes(), mode) for p in config['ports'] for mode in p['modes']}
    references = len({c['wavelength'] for c in active}) * len(profiles)
    targets = {o['case'] for o in config['objectives']}
    adjoint = steps * sum(c['id'] in targets for c in active)
    forward = (steps + 1) * len(active)
    return Workload(calibrations=references, forward=forward, adjoint=adjoint,
                    cellSolves=g.cells * (references + forward + adjoint))


# resource_samples.json 中 split=fit 的 solvePeakRssBytes 对完整格数 N^1.2 最小二乘拟合。
# 每行依次为基础字节、系数、最小和最大样本格数。
FITS = {'forward': (127445806, 502, 4690, 25256), 'topology': (129589435, 727, 4690, 39565),
        'multi': (129702909, 800, 4620, 24928)}


def timing_key(config, work, test=False):
    return ('device', 'test' if test else 'adjoint' if work.adjoint else 'forward')


def _duration(work, samples, cells):
    # 只用本服务进程已完成的同类实算，按每次求解开销随规模插值。
    rates = [elapsed / solves * (cells / n)**1.4 for n, solves, elapsed in samples
             if solves and n / 2 <= cells <= n * 2]
    solves = work.calibrations + work.forward + work.adjoint
    if not rates or not solves:
        return None
    return Interval(low=min(rates) * solves * .45, high=max(rates) * solves * 2.5)


def estimate(config, conditions=None, timings=None):
    fixed = conditions is not None
    g = layout(config)
    work = workload(config, g, conditions)
    n, area = g.cells, g.shape[0] * g.shape[1]
    cases = 1 if fixed else len(config['cases'])
    steps = 0 if fixed else config['iterations']
    path = 'forward' if not steps else 'topology' if cases == 1 else 'multi'
    base, slope, smallest, largest = FITS[path]
    outside = not smallest <= n <= largest or cases > 2
    basis = (f'CPU FDFD 0.2.0 / Ceviche 0.1.3 · {path} · 独立进程实测拟合 {smallest}–{largest} 格，'
             '含标定、求解、传输与保存')
    if outside:
        basis += '，样本外推，已扩大余量'
    # 帧在工作进程和服务端均有保留，只有密度与指标历史随迭代累积。
    config_bytes = len(json.dumps(config, ensure_ascii=False).encode())
    detail = sum(len(json.dumps(config.get(k, []), ensure_ascii=False).encode())
                 for k in ('ports', 'guides', 'objectives', 'variables'))
    channels = sum(len(p['modes']) for p in config.get('ports', []) if p['side'] == 'right')
    frame = area * 24 + 2 * detail + (512 + 180 * channels) * cases + 1024
    history = 0 if fixed else frame * (steps + 1)
    fields = 128 * n * cases
    transfer = history * 4 + frame * 4
    # 拟合已含单次稀疏分解、梯度及基准工况。额外工况的差分矩阵和源在整个求解期间常驻。
    resident = max(0, cases - (2 if path == 'multi' else 1)) * n * 1024
    solve = slope * n**1.2 + resident + transfer + fields
    saved = 0 if fixed else 16384 + 2 * config_bytes + 2 * history + 80 * area + 100 * n * cases
    # 固定复测会读取原存档，原历史仅影响读取峰值，不参与本次求解或写盘。
    replay = 0
    if fixed:
        old_count = len(config['cases'])
        replay = (frame * (config['iterations'] + 1) + n * old_count * 112) * 8
    serialization = resident + fields * 3 + transfer + 4 * saved
    peak = base + 6 * config_bytes + max(solve, serialization, replay)
    margin = 1.65 if outside else 1.32
    # 超过同路径最大训练样本四倍时，不再声称稀疏分解上界可靠。
    memory = Interval(low=peak * .70, high=peak * margin) if n <= largest * 4 else None
    if memory is None:
        basis += '，远超采样范围，内存上界不可信'
    output = Interval(low=0, high=0) if fixed else Interval(low=saved * .32, high=saved * 1.18)
    write = Interval(low=output.low, high=output.high + (0 if fixed else max(n * cases * 52, history + fields)))
    samples = (timings or {}).get(timing_key(config, work, fixed), ())
    duration = _duration(work, samples, n)
    basis += '。耗时按本机同类实算估计' if duration else '。缺少匹配的本机耗时样本'
    return ResourceEstimate(workload=work, peakBytes=memory, outputBytes=output, writeBytes=write,
                            seconds=duration, basis=basis, extrapolated=outside)


def extraction_estimate(config, count):
    g = layout(config)
    n = sum(p['side'] == 'left' for p in config['ports'])
    m = len(config['ports']) - n
    profiles = {g.profile(p['id']).tobytes() for p in config['ports']}
    calibrations = count * len(profiles)
    forward = count * (2 * (n + 1) + int(n == 1))
    prediction = estimate(config, config['cases'][0])
    prediction.workload = Workload(calibrations=calibrations, forward=forward, adjoint=0,
                                   cellSolves=g.cells * (calibrations + forward))
    # 两种结构的复数入射、反射、透射与相干对照，另计序列化、SQLite 日志及求解器常驻数组。
    storage = count * (2 * (2*n*n + 2*m*n + 6*(n+m)) * 96 + 8192 + (n+m)*512)
    storage += g.shape[0] * g.shape[1] * 48 + len(json.dumps(config).encode())
    prediction.outputBytes = Interval(low=0, high=storage)
    prediction.writeBytes = Interval(low=0, high=4 * storage)
    if prediction.peakBytes is not None:
        prediction.peakBytes.high += (n + 1) * g.cells * 1024 + 12 * storage
        # 提取复用服务进程，另计其当前常驻集。源结果和此前任务可能仍驻留内存。
        prediction.peakBytes.high += psutil.Process().memory_info().rss
    prediction.basis += '。提取按波长串行，计入当前服务驻留内存及预览写盘'
    return prediction


def decide(config, host, prediction, *, fixed=False, options=None):
    reasons, suggestions, missing = [], [], []
    rank = 0

    def assess(label, free, demand, fraction):
        nonlocal rank
        if free is None or demand is None:
            missing.append(label + ('余量不可测' if free is None else '无可信上界'))
            return None
        budget = free * fraction
        deficit = max(0, demand.high - budget)
        if deficit or demand.high >= budget * .8:
            rank = max(rank, 2 if deficit else 1)
            reasons.append(f'{label}预算不足，缺口 {deficit / 2**20:.2f} MiB' if deficit else f'{label}预算使用率达到 80%')
        return Budget(reserved=free - budget, budget=budget, deficit=deficit)

    memory = assess('内存', host.availableBytes, prediction.peakBytes, .8)
    memory_pressure = rank > 0
    disk = None if fixed else assess('磁盘', host.diskFreeBytes, prediction.writeBytes, .9)
    if missing:
        reasons.append('保守模式，' + '、'.join(missing))
        cells = layout(config).cells
        work = prediction.workload.cellSolves
        limit = 2 * REFERENCE_WORK
        if cells > REFERENCE_CELLS or work > limit:
            rank = 2
            reasons.append(f'超过保守基线（{REFERENCE_CELLS} 格、{limit} 格次），请恢复检测后重试')
        else:
            rank = max(rank, 1)
    if memory_pressure and not fixed:
        if options is not None:
            for option in reversed(options):
                if option.error or option.gridNm <= config['gridNm']:
                    continue
                if any((mask['columns'], mask['rows']) != (option.size.columns, option.size.rows)
                       for key in ('initialMask', 'topologyMask') if (mask := config.get(key))):
                    continue
                candidate = dict(config, gridNm=option.gridNm)
                check = decide(candidate, host, estimate(candidate))
                if check.risk != 'insufficient' and (rank == 2 or check.risk == 'normal'):
                    suggestions.append(f'可手动选择 {option.gridNm} nm 并重新检测')
                    break
            else:
                suggestions.append('没有可缓解当前风险的更粗预设')
        if len(config.get('cases', [])) > 1:
            suggestions.append('可减少同时保留的工况')
    if memory_pressure:
        suggestions.append('释放内存后重新检测')
    if disk and prediction.writeBytes.high >= disk.budget * .8:
        suggestions.append('释放结果盘空间后重试')
    if host.cpuPercent is not None and host.cpuPercent >= 85:
        suggestions.append('CPU 负载高，耗时波动可能增大')
    if not fixed and config['iterations'] and (prediction.workload.cellSolves > 1000000 or
                                               prediction.seconds and prediction.seconds.high > 60):
        suggestions.append('计算量较大，如需缩短耗时可减少迭代')
    return Decision(risk=('normal', 'tight', 'insufficient')[rank], conservative=bool(missing),
                    memory=memory, disk=disk, reasons=reasons, suggestions=suggestions)
