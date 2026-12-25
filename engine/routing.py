from collections import defaultdict
from itertools import product
from math import factorial, pi, sqrt

from schema.chip import ChipMatrix
from .chip import metrics


def settings(c, word):
    return c.control.phases | {key: (pi if bit == '0' else 0.) for key, bit in zip(c.design.switches, word, strict=True)}


def trace(c, net, word):
    root = next(d for d in c.design.circuits if d.id == c.design.root)
    connections = {link.source: link.target for link in root.links}
    outputs = {root.bindings[p]: i + 1 for i, p in enumerate(net.outputs)}
    switches = {p.split('/')[0]: int(v) for p, v in zip(c.design.switches, word, strict=True)}
    circuits = {d.id: d for d in c.design.circuits}
    blocks = {i.id: circuits[i.ref] for i in root.instances if i.ref in circuits}
    destinations, paths = [], []
    for source in net.inputs:
        pin = root.bindings[source]
        path = []
        while pin not in outputs:
            block, port = pin.split('.')
            if block in path or block not in switches or block not in blocks:
                raise ValueError('非受控的二态前馈开关网络')
            path.append(block)
            ins, outs = [[p.id for p in blocks[block].ports if p.direction == side] for side in ('in', 'out')]
            if len(ins) != 2 or len(outs) != 2:
                raise ValueError('每个开关需为二入二出')
            pin = f'{block}.{outs[ins.index(port) ^ switches[block]]}'
            pin = connections.get(pin, pin)
            if pin not in outputs and pin.endswith(tuple('.'+p for p in outs)) and pin.split('.')[0]==block:
                raise ValueError('未接输出')
        destinations.append(outputs[pin])
        paths.append(path)
    return tuple(destinations), paths


def candidates(c, net):
    groups = defaultdict(list)
    for value in product('01', repeat=len(c.design.switches)):
        word = ''.join(value)
        target, paths = trace(c, net, word)
        groups[target].append((word, paths))
    return groups


def key(target):
    return ','.join(map(str, target))


def validate_route(c, net, issue):
    switches = c.design.switches
    n = len(net.inputs)
    if not switches or len(switches) > 10 or n != len(net.outputs) or n > 8:
        issue('switches', '自动选路需要等数输入输出和 1–10 个开关，最多 8 通道', '使用单次相干求解或调整网络')
        return
    if len({p.split('/')[0] for p in switches}) != len(switches) or any(
            p not in net.models or net.models[p].kind != 'phase' for p in switches):
        issue('switches', '开关控制路径重复或缺失', '每个开关指定一个独立移相器')
        return
    target = c.control.target
    for i, t in enumerate(target):
        if not 1 <= t <= n or target.count(t) > 1 or i >= n:
            issue(f'control.target.{i}', f'IN{i+1} 的 OUT{t} 重复或越界', '每个输出只分配一次')
    missing = set(range(1, n+1)) - set(target)
    if missing:
        issue('control.target', f'缺少输出 {sorted(missing)}', '补全排列')
    if c.test.mode == 'sweep' and (not c.test.wavelengths or len(set(c.test.wavelengths)) != len(c.test.wavelengths)):
        issue('test.wavelengths', '采样点缺失或重复', '指定互异波长')
    try:
        groups = candidates(c, net)
    except (ValueError, KeyError) as exc:
        issue('switches', f'网表无法自动选路 {exc}', '核对开关与级间连接')
        return
    if tuple(target) not in groups:
        issue('control.target', '目标排列不可达', '检查级间布线')
    if c.control.word and (len(c.control.word) != len(switches) or set(c.control.word) - set('01')):
        issue('control.word', '控制字长度或二进制位非法', '清空或逐位指定')
    if c.control.table:
        expected = {key(t): {w for w, _ in values} for t, values in groups.items()}
        if set(c.control.table) != set(expected) or any(len(w) != len(switches) or set(w)-set('01') for w in c.control.table.values()):
            issue('control.table', '固定测试表缺失或控制字无效', '使用同一拓扑的完整控制表')


def measure(c, net, target, word, paths, nm, detailed):
    rows, powers = [], []
    phase = settings(c, word)
    for i, source in enumerate(net.inputs):
        out, internal = net.solve(nm, {source: sqrt(c.test.power)}, phase)
        row = [float(abs(out[port])**2/c.test.power) for port in net.outputs]
        powers.append(row)
        j = target[i]-1
        leakage = max((v for k,v in enumerate(row) if k != j), default=0.)
        item = metrics(1., row[j], leakage, c.rules)
        if detailed:
            item.update(inputId=source, target=list(target), outputId=net.outputs[j], word=word,
                        wavelengthNm=nm, path=paths[i], targetPower=row[j], leakage=leakage,
                        actual=[p for p,v in zip(net.outputs,row) if v == max(row) and v>0],
                        portPowers={p:float(abs(v)**2/c.test.power) for p,v in internal.items() if '/' not in p})
        rows.append(item)
    return ChipMatrix(inputIds=net.inputs, outputIds=net.outputs, powers=powers, wavelengthNm=nm,
                      word=word, target=list(target)).model_dump(), rows


def rank(rows, word):
    return (any(r['state']=='zero-target' for r in rows),
            max((r['xtDb'] for r in rows if r['xtDb'] is not None),default=float('-inf')),
            max((r['lossDb'] for r in rows if r['lossDb'] is not None),default=float('-inf')), word)


def evaluate(rows, rules, samples, count):
    passed = defaultdict(int)
    failures = []
    for i, r in enumerate(rows):
        r['passed'] = r['lossDb'] is not None and r['lossDb'] <= rules.maxLossDb and (
            r['xtDb'] is None or r['xtDb'] <= rules.maxXtDb)
        if r['passed']:
            passed[key(r['target'])] += 1
        else:
            failures.append(i)

    def worst(field):
        return max(rows, key=lambda r: (r['state']=='zero-target', r[field] if r[field] is not None else float('-inf')), default=None)

    return dict(passed=sum(n == samples*count for n in passed.values()), failures=failures,
                worstLoss=worst('lossDb'), worstXt=worst('xtDb'))


def route_tests(c, net, progress):
    groups = candidates(c, net)
    center = c.test.centerNm
    requested = tuple(c.control.target)
    tests = [requested] if c.test.mode == 'route' else sorted(groups)
    samples = c.test.wavelengths if c.test.mode == 'sweep' else [center]
    states = []
    selected = {}
    paths = {}
    total = 2**len(c.design.switches) + len(tests)*len(samples)
    for target, choices in sorted(groups.items()):
        scores = []
        for word, path in choices:
            paths[word] = path
            matrix, rows = measure(c, net, target, word, path, center, False)
            score = rank(rows, word)
            scores.append(score)
            actual = [r.index(max(r))+1 if max(r)>0 and r.count(max(r))==1 else None for r in matrix['powers']]
            states.append(dict(word=word, target=list(target), actual=actual, matches=list(target)==actual,
                               zeroTarget=score[0], xtDb=None if score[1]==float('-inf') else score[1],
                               lossDb=None if score[2]==float('-inf') else score[2]))
            progress(len(states), total)
        selected[key(target)] = c.control.table.get(key(target), min(scores)[-1])
    if c.control.word:
        selected[key(requested)] = c.control.word
    for target, expected in c.control.table.items():
        if c.control.word and target == key(requested):
            expected = c.control.word
        if selected[target] != expected:
            raise ValueError(f'排列 {target} 的实际控制字与指定值不符')
    matrices, records = [], []
    for target in tests:
        word = selected[key(target)]
        for nm in samples:
            matrix, rows = measure(c, net, target, word, paths[word], nm, True)
            matrices.append(matrix)
            records.extend(rows)
            progress(len(states)+len(matrices), total)
    return dict(word=selected[key(requested)], table=selected, states=states,
                selection='固定表或手动优先，其余按零目标、中心最差串扰、最差插损、控制字升序',
                coverage=len(groups), possible=factorial(len(net.inputs)), matrices=matrices, records=records,
                tested=len(tests), samples=samples, missing=[], complete=len(records)==len(tests)*len(net.inputs)*len(samples),
                **evaluate(records,c.rules,len(samples),len(net.inputs)))
