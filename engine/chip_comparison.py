from math import atan2, factorial, inf, isfinite, pi, remainder, tau

from schema.chip import ChipComparison, ChipMatrix
from .chip import SOLVER, inspect, metrics, wavelengths
from .circuit import _Expansion, CompiledCircuit
from .routing import candidates, evaluate, key, rank, settings


def _require(condition, reason):
    if not condition:
        raise ValueError(reason)


def _check(data, expected, label):
    for field, value in expected.items():
        _require(field in data and data[field] == value, f'{label} {field} 缺失或不符')


def _index(items, identity, label):
    indexed = {}
    for item in items:
        k = identity(item)
        _require(k not in indexed, f'{label}重复 {k}')
        indexed[k] = item
    return indexed


def _score(state):
    def db(field):
        value = state[field]
        if value is None:
            return -inf
        _require(type(value) in (int, float) and isfinite(value), '选路状态指标无效')
        return value

    _require(type(state['zeroTarget']) is bool, '选路状态零目标标识无效')
    return state['zeroTarget'], db('xtDb'), db('lossDb'), state['word']


def _controls(c, net, result):
    groups = candidates(c, net)
    states = _index(result['states'], lambda s: s['word'], '选路状态')
    paths, table = {}, {}
    for target, choices in groups.items():
        scores = []
        for word, path in choices:
            paths[word] = path
            state = states[word]
            actual = state['actual']
            _require(len(actual) == len(target) and all(i is None or i in target for i in actual), '选路输出无效')
            _check(state, dict(target=list(target), matches=actual == list(target)), '选路状态')
            scores.append(_score(state))
        table[key(target)] = c.control.table.get(key(target), min(scores)[-1])
    _require(states.keys() == paths.keys(), '选路状态集合不符')
    requested = key(c.control.target)
    if c.control.word:
        table[requested] = c.control.word
    _check(result, dict(table=table, word=table[requested], coverage=len(groups),
                        possible=factorial(len(net.inputs))), '实际控制表或控制字')
    tests = [tuple(c.control.target)] if c.test.mode == 'route' else sorted(groups)
    return tests, table, paths, states


def _sample(item):
    return tuple(item['target']), item['wavelengthNm']


def _routes(c, net, result):
    tests, table, paths, states = _controls(c, net, result)
    samples = c.test.wavelengths if c.test.mode == 'sweep' else [c.test.centerNm]
    _check(result, dict(complete=True, missing=[], tested=len(tests), samples=samples), '测试集')
    matrices = _index(result['matrices'], _sample, '样本矩阵')
    records = _index(result['records'], lambda r: (*_sample(r), r['inputId'], r['outputId']), '逐路记录')
    _require(len(matrices) == len(tests) * len(samples), '样本矩阵缺失或多余')
    _require(len(records) == len(matrices) * len(net.inputs), '逐路记录缺失或多余')
    ordered = []
    for target in tests:
        word = table[key(target)]
        for nm in samples:
            matrix = matrices[target, nm]
            _check(matrix, dict(inputIds=net.inputs, outputIds=net.outputs, word=word,
                                normalization='output/incident'), '样本矩阵轴或控制字')
            powers = ChipMatrix.model_validate(matrix, strict=True).powers
            rows = []
            for i, (source, values) in enumerate(zip(net.inputs, powers, strict=True)):
                j = target[i] - 1
                output = net.outputs[j]
                row = records[target, nm, source, output]
                leak = max(values[:j] + values[j+1:], default=0.)
                peak = max(values)
                actual = [p for p, v in zip(net.outputs, values) if v == peak and v > 0]
                expected = metrics(1., values[j], leak, c.rules)
                expected.update(word=word, path=paths[word][i], actual=actual, targetPower=values[j], leakage=leak)
                _check(row, expected, f'逐路记录 {target} {nm} nm {source} → {output}')
                rows.append({k: v for k, v in row.items() if k != 'portPowers'})
            state = states[word]
            if nm == c.test.centerNm:
                # 手动字可故意偏离测试目标，状态评分始终按该字的拓扑排列计算。
                scores = [metrics(1., v[j-1], max(v[:j-1] + v[j:], default=0.), c.rules)
                          for v, j in zip(powers, state['target'], strict=True)]
                actual = [v.index(max(v))+1 if max(v) > 0 and v.count(max(v)) == 1 else None for v in powers]
                _require(_score(state) == rank(scores, word) and state['actual'] == actual, '中心矩阵与选路状态不符')
            ordered.extend(rows)
    summary = evaluate(ordered, c.rules, len(samples), len(net.inputs))
    summary['failures'] = len(summary['failures'])
    return ordered, summary


def _coherent(c, net, result):
    obs = result['coherent']
    phases = c.control.phases if c.test.mode == 'single' else settings(c, result['word'])
    _check(obs, dict(wavelengthNm=c.test.centerNm, reference='facet', direction='forward',
                     mode='TE0', reflection='neglected', phases=phases), '相干测试')
    _require(obs['inputs'].keys() == c.test.inputs.keys() and obs['outputs'].keys() == set(net.outputs),
             '相干端口不符')
    for port, z in c.test.inputs.items():
        _check(obs['inputs'][port], z.model_dump(), '相干输入')
    for fields in (obs['inputs'], obs['outputs'], obs['internal']):
        for port, z in fields.items():
            _require(all(type(z[k]) in (int, float) and isfinite(z[k]) for k in ('re', 'im', 'power'))
                     and abs(complex(z['re'], z['im']))**2 == z['power'], f'相干功率与复振幅不符 {port}')
    for port, z in obs['outputs'].items():
        _require(obs['internal'][net._external[port]] == z, f'相干输出映射不符 {port}')


def _validated(c, result):
    try:
        _require('test' in result and 'switches' in result, '旧运行缺少测试条件或开关顺序证据，请重算')
        issues = inspect(c)
        if issues:
            raise ValueError(issues[0]['message'])
        expanded = _Expansion(c.design, wavelengths(c))
        net = CompiledCircuit(expanded)
        models = {p: dict(id=m.id, version=m.version, kind=m.kind) for p, m in net.models.items()}
        _check(result, dict(solver=SOLVER, mode=c.test.mode, test=c.test.model_dump(), switches=c.design.switches,
                            rules=c.rules.model_dump(), wavelengths=wavelengths(c), models=models,
                            inputIds=net.inputs, outputIds=net.outputs), '运行证据')
        rows, summary = ([], {}) if c.test.mode == 'single' else _routes(c, net, result)
        if c.test.mode == 'single' or c.test.inputs:
            _coherent(c, net, result)
        else:
            _require('coherent' not in result, '出现非预期相干测试')
        return expanded, rows, summary
    except (KeyError, IndexError, TypeError, AttributeError, ArithmeticError) as exc:
        raise ValueError(f'运行证据缺失或无效 {exc}，请重算') from exc


def validate_result(config, result):
    _validated(config, result)


def _links(net):
    return {target: (source, link.lengthUm, link.neff, link.lossDb)
            for target, (source, link) in net.links.items()}


def _phases(c, net):
    return {p: c.control.phases.get(p, m.params['phaseRad']) for p, m in net.models.items()
            if m.kind == 'phase' and (c.test.mode == 'single' or p not in c.design.switches)}


def _conditions(a, b, left, right, paths):
    _require(a.test.mode == b.test.mode, '测试模式变化')
    _require(a.test.centerNm == b.test.centerNm and wavelengths(a) == wavelengths(b), '中心或测试波长变化')
    _require(a.test.inputs == b.test.inputs, '相干输入变化')
    if a.test.mode != 'single':
        _require(a.test.power == b.test.power, '输入功率变化')
        _require(a.control.target == b.control.target, '目标排列变化')
        if a.test.mode == 'sweep':
            _require(a.test.wavelengths == b.test.wavelengths, '实际采样点变化')
    _require(a.rules == b.rules, '达标规则变化')
    _require(a.design.switches == b.design.switches, '开关顺序变化')
    _require(left.root.ports == right.root.ports and left.external == right.external and left.aliases == right.aliases,
             '端口或映射变化')
    _require(_links(left) == _links(right) and left.models.keys() == right.models.keys(), '拓扑连接变化')
    _require(paths <= left.models.keys(), '目标实例路径不存在')
    _require(_phases(a, left) == _phases(b, right), '移相器有效相位变化')
    for p, model in left.models.items():
        other = right.models[p]
        _require(model.ports == other.ports, f'实例端口变化 {p}')
        _require(p in paths or model == other, f'非目标实例模型或参数变化 {p}')


def _angle(value):
    angle = remainder(value, tau)
    return pi if angle == -pi else angle


def _single(before, after):
    a, b = (r['coherent']['outputs'] for r in (before, after))
    reference = next((p for p in before['outputIds'] if min(a[p]['power'], b[p]['power']) > 1e-12), '')

    def phase(fields, port):
        if not reference or fields[port]['power'] <= 1e-12:
            return None
        z, ref = fields[port], fields[reference]
        return _angle(atan2(z['im'], z['re']) - atan2(ref['im'], ref['re']))

    rows = []
    for p in before['outputIds']:
        x, y = phase(a, p), phase(b, p)
        rows.append(dict(port=p, beforePower=a[p]['power'], afterPower=b[p]['power'], beforePhase=x,
                         afterPhase=y, deltaPhase=None if x is None or y is None else _angle(y-x)))
    return ChipComparison(kind='fixed', reference=reference, rows=rows)


def _category(a, b):
    if not b['passed']:
        return '新增失败' if a['passed'] else '持续失败'
    if not a['passed']:
        return '恢复达标'
    xt_a, xt_b = (r['xtDb'] if r['xtDb'] is not None else -inf for r in (a, b))
    if b['lossDb'] > a['lossDb'] + 1e-9 or xt_b > xt_a + 1e-9:
        return '仍通过但退化'
    return '保持达标'


def compare(before_config, before_result, after_config, after_result, paths, mode):
    if mode not in ('fixed', 'reroute'):
        raise ValueError('未知对照模式')
    reasons = []
    validated = []
    for label, c, result in [('基线', before_config, before_result), ('复测', after_config, after_result)]:
        try:
            validated.append(_validated(c, result))
        except ValueError as exc:
            reasons.append(f'{label} {exc}')
    if reasons:
        return ChipComparison(kind='incompatible', reasons=reasons)
    (left, old, before), (right, new, after) = validated
    try:
        _conditions(before_config, after_config, left, right, set(paths))
        if before_config.test.mode == 'single':
            _require(mode == 'fixed', '相干测试不支持重新选路')
            return _single(before_result, after_result)
        if mode == 'fixed':
            _require(before_result['table'] == after_result['table'], '实际控制表变化')
        else:
            _require(not after_config.control.table and not after_config.control.word, '重新选路仍有固定表或手动控制字')
        counts = dict.fromkeys(['新增失败', '恢复达标', '仍通过但退化', '持续失败', '保持达标'], 0)
        rows = []
        for a, b in zip(old, new, strict=True):
            _require((*_sample(a), a['inputId'], a['outputId']) == (*_sample(b), b['inputId'], b['outputId']),
                     '逐路记录键不符')
            category = _category(a, b)
            counts[category] += 1
            rows.append(dict(before=a, after=b, category=category))
        return ChipComparison(kind=mode, before=before, after=after, counts=counts, rows=rows)
    except ValueError as exc:
        return ChipComparison(kind='incompatible', reasons=[str(exc)])
