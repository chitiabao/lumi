from collections import Counter
import gzip
import json
from pathlib import Path

import numpy as np
import pytest
from schema.chip import ChipConfig, ChipModel
from engine.chip import simulate, metrics, inspect
from engine.chip_templates import template
from engine.routing import evaluate


@pytest.mark.parametrize('count,passed,failures,loss,xt', [
    (0, 1, 1554, 4.903, 0.145),
    (1, 0, 1806, 6.214, 2.269),
    (12, 24, 0, 1.808, -26.291),
])
def test_benes_v1_sweep(count, passed, failures, loss, xt):
    with gzip.open(Path(__file__).with_name('benes_v1.json.gz')) as stream:
        frozen = json.load(stream)
    c = ChipConfig.model_validate(frozen['config'])
    table = frozen['config']['control']['table']
    assert len(table) == 24 and c.design.models[0].params['ratio'] == 0.78
    if count:
        model = ChipModel.model_validate(frozen['model'])
        paths = ['s1/c1'] if count == 1 else [f's{s}/c{i}' for s in range(1, 7) for i in (1, 2)]
        c.design.models.append(model)
        c.design.overrides = dict.fromkeys(paths, model.id)
    else:
        c.control.table = {}
    result = simulate(c)
    assert result['solver'] == frozen['solver'] == 'lumi-forward-te0/1'
    assert list(result['table'].items()) == list(table.items())
    assert result['complete'] and result['samples'] == list(range(1540, 1561))
    records = result['records']
    assert len(records) == len(frozen['keys']) == 2016
    assert len({(tuple(t), nm, src, dst) for t, nm, src, dst in frozen['keys']}) == 2016
    powers = frozen['powers'][(0, 1, 12).index(count)]
    matrices = result['matrices']
    assert len(matrices) == 504
    np.testing.assert_allclose([row for m in matrices for row in m['powers']], powers, rtol=0, atol=1e-9)
    for i, (record, key, row) in enumerate(zip(records, frozen['keys'], powers, strict=True)):
        target, nm, source, output = key
        assert [record[k] for k in ('target', 'wavelengthNm', 'inputId', 'outputId')] == key
        matrix = matrices[i // 4]
        assert (matrix['target'], matrix['wavelengthNm'], matrix['inputIds'][i % 4]) == (target, nm, source)
        assert record['word'] == matrix['word'] == table[','.join(map(str, target))]
        j = target[i % 4] - 1
        assert matrix['outputIds'][j] == output
        assert record['targetPower'] == pytest.approx(row[j], abs=1e-9)
        assert record['leakage'] == pytest.approx(max(row[:j] + row[j+1:]), abs=1e-9)
    assert result['passed'] == passed and len(result['failures']) == failures
    assert result['worstLoss']['lossDb'] == pytest.approx(loss, abs=0.001)
    assert result['worstXt']['xtDb'] == pytest.approx(xt, abs=0.001)


def test_benes():
    c = template('benes')
    r = simulate(c)
    assert len(r['models']) == 24 and sum(m['kind']=='coupler' for m in r['models'].values()) == 12
    assert all(state['matches'] for state in r['states'])
    assert len(r['states']) == 64 and r['coverage'] == 24
    assert Counter(Counter(tuple(x['target']) for x in r['states']).values()) == {2:16,4:8}
    assert len(r['word']) == 6 and [x['actual'] for x in r['records']] == [[f'OUT{i}'] for i in c.control.target]
    assert all(len(x['path']) == 3 for x in r['records'])
    c.test.mode = 'all'
    c.test.power = 3
    a = simulate(c)
    assert a['table'] == r['table'] and len(a['records']) == 96 and len(a['matrices']) == 24
    assert a['passed'] == 24 and not a['failures']
    c.test.mode = 'sweep'
    c.control.table = a['table']
    s = simulate(c)
    assert len(s['records']) == 2016 and s['samples'] == list(range(1540,1561))
    assert s['passed'] == 24 and s['complete']
    assert all(m['word'] == a['table'][','.join(map(str,m['target']))] for m in s['matrices'])
    s['records'].pop()
    assert evaluate(s['records'], c.rules,21,4)['passed'] == 23
    c.test.wavelengths = [1540.25,1550,1555]
    assert len(simulate(c)['records']) == 288
    c.test.wavelengths = []
    assert inspect(c)


def test_manual_and_failures():
    c = template('benes')
    c.control.word='000000'
    r = simulate(c)
    assert r['word']=='000000' and r['passed']==0
    assert r['records'][0]['actual'] != [r['records'][0]['outputId']]
    c.control.word=''
    c.design.models[0].params['ratio']=.78
    c.test.mode='all'
    r=simulate(c)
    assert r['coverage']==24 and r['passed']<24 and r['failures']
    for field,key in [('worstXt','xtDb'),('worstLoss','lossDb')]:
        assert r[field][key] == max(row[key] for row in r['records'] if row[key] is not None)
    for target in [[1,1,3,4],[1,2,3],[1,2,3,9]]:
        c.control.target=target
        assert inspect(c)
    c.control.target=[3,1,4,2]
    c.design.circuits[0].links.pop()
    assert inspect(c)


def test_boundaries():
    rules=template('benes').rules
    r=metrics(1,.5,.005,rules)
    assert r['lossDb']==pytest.approx(3.0103) and r['xtDb']==-20 and not r['passed']
    for inputs,state in [((1,0,0),'zero-target'),((0,0,0),'off'),((1,.9,0),'zero-leakage')]:
        m=metrics(*inputs,rules)
        assert m['state']==state and m['passed']==(state=='zero-leakage')
        json.dumps(m,allow_nan=False)
