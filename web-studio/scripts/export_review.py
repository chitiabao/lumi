import gzip
import json
from itertools import permutations
from pathlib import Path
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from types import SimpleNamespace
from backend.storage import Store
from backend.templates import catalog
from engine.chip_evidence import assess
from engine.chip import simulate
from engine.chip_comparison import compare, validate_result
from schema.chip import ChipConfig, ChipModel


def check(condition, message):
    if not condition:
        raise ValueError(message)


def chip():
    with gzip.open(ROOT / 'tests/benes_v1.json.gz') as stream:
        frozen = json.load(stream)
    table = frozen['config']['control']['table']
    targets = list(map(list, permutations(range(1, 5))))
    samples = list(range(1540, 1561))
    groups, routes = [], []
    for group, (count, passed, failures) in enumerate([(0, 1, 1554), (1, 0, 1806), (12, 24, 0)]):
        config = ChipConfig.model_validate(frozen['config'])
        check(config.design.models[0].params['ratio'] == .78 and config.rules.maxLossDb == 3
              and config.rules.maxXtDb == -20, '偏差基线或验收门限变更')
        paths = [f's{s}/c{i}' for s in range(1, 7) for i in (1, 2)][:count]
        if count:
            model = ChipModel.model_validate(frozen['model'])
            config.design.models.append(model)
            config.design.overrides = dict.fromkeys(paths, model.id)
        else:
            config.control.table = {}
        result = simulate(config)
        validate_result(config, result)
        if not count:
            original, base = config, result
        else:
            report = compare(original, base, config, result, paths, 'fixed')
            check(report.kind == 'fixed' and len(report.rows) == 2016 and report.after['passed'] == passed
                  and report.after['failures'] == failures, f'{count} 处替换固定控制对照失败')
        matrices, records = result['matrices'], result['records']
        check(result['solver'] == frozen['solver'] == 'lumi-forward-te0/1' and result['complete']
              and result['samples'] == samples and result['table'] == table and len(table) == 24
              and len(matrices) == 504 and len(records) == 2016 and result['passed'] == passed
              and len(result['failures']) == failures, f'{count} 处替换扫频结果不匹配')
        powers = [row for m in matrices for row in m['powers']]
        np.testing.assert_allclose(powers, frozen['powers'][group], rtol=0, atol=1e-9, equal_nan=False)
        for index, (r, key) in enumerate(zip(records, frozen['keys'], strict=True)):
            m, i = divmod(index, 4)
            t, w = divmod(m, len(samples))
            target, matrix = targets[t], matrices[m]
            word = table[','.join(map(str, target))]
            check(key == [target, samples[w], f'IN{i+1}', f'OUT{target[i]}'] ==
                  [r[k] for k in ('target', 'wavelengthNm', 'inputId', 'outputId')] ==
                  [matrix['target'], matrix['wavelengthNm'], matrix['inputIds'][i], matrix['outputIds'][target[i]-1]]
                  and r['word'] == word == matrix['word'], f'第 {group+1} 组第 {index} 路索引不匹配')
            if not group and not w and not i:
                routes.append(dict(target=target, word=word, paths=[row['path'] for row in records[index:index+4]]))
            check(routes[t]['paths'][i] == r['path'], f'路径不匹配 {key}')
            check(len(r['portPowers']) == 24, f'缺少顶层端口功率 {key}')
        report = {k: result[k] for k in ('matrices', 'records', 'states', 'table', 'selection', 'coverage',
                                         'possible', 'tested', 'samples', 'passed', 'worstLoss', 'worstXt', 'solver')}
        groups.append(dict(config=config.model_dump(mode='json', exclude_none=True), report=report,
                           failures=len(result['failures']), evidence=assess(config)))
        print(count, len(matrices), len(records), 'max error', np.max(np.abs(np.array(powers)-frozen['powers'][group])))
    return groups


def xor():
    result, _ = Store(ROOT / 'examples/photonic').replay('xor')
    data = result.model_dump(exclude_none=True)
    config, cases, curve = data['config'], data['cases'], data['curve']
    ids = ['00', '01', '10', '11']
    check([c['id'] for c in cases] == ids and [c['id'] for c in config['cases']] == ids
          and curve[-1]['structure'] == data['structure'] and data['source'] == 'precomputed', 'XOR 快照不匹配')
    for c in config['cases']:
        check(c['wavelength'] == 1550 and c['normalization'] == 'single' and
              [(i['port'], i['phaseDeg'], i['amplitude']) for i in c['inputs']] ==
              [('L', 0, int(c['id'][0])), ('R', 180, int(c['id'][1]))], f"XOR 输入错误 {c['id']}")
    frames = []
    for i, row in enumerate(curve):
        check(row['iteration'] == i and [c['id'] for c in row['cases']] == ids and
              [t['objective']['case'] for t in row['terms']] == ids and
              all(t['objective']['threshold'] == .15 for t in row['terms']) and
              all(c['referencePower'] == 1 for c in row['cases']), f'第 {i} 轮工况不匹配')
        frames.append(dict(iteration=i, structure=row['structure'], loss=row['loss'],
                           powers=[c['total'] for c in row['cases']], decisions=[t['decision'] for t in row['terms']]))
    check(frames[-1]['decisions'] == [False, True, True, False] and
          frames[-1]['powers'] == [c['total'] for c in cases] and
          all(c['referencePower'] == 1 for c in cases) and not any(cases[0]['field']['intensity'])
          and not any(cases[0]['field']['real']), 'XOR 最终判定、输出或零场错误')
    print('XOR', frames[-1]['powers'], frames[-1]['decisions'])
    data['logs'] = []
    return data


if __name__ == '__main__':
    check(sys.version_info[:2] == (3, 11), '需要锁定的 Python 3.11 环境')
    templates = catalog(SimpleNamespace(tasks={}))
    templates['xor'].meta.example = 'xor'
    payload = dict(chip=chip(), xor=xor(), blank=templates['blank'].config.model_dump(exclude_none=True),
                   templates=[item.meta.model_dump(exclude_none=True) for item in templates.values()])
    Path(sys.argv[1]).write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(',', ':')), encoding='utf-8')
