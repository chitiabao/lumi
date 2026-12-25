import pytest

from engine.chip_evidence import assess, experiment
from schema.chip import ChipConfig


@pytest.fixture
def chip():
    return ChipConfig(format='chip-v1', name='test', test={'wavelengths': [1540, 1560]}, design={
        'root': 'root', 'circuits': [], 'models': [{'id': 'wg', 'version': 'v1', 'kind': 'waveguide',
            'ports': [{'id': 'a', 'direction': 'in'}], 'minNm': 1540, 'maxNm': 1560}],
    })


def record(chip, kind='process', unit='nm', name='e'):
    info = assess(chip)
    return {'kind': kind, 'id': name, 'geometryVersion': info['geometryVersion'], 'unit': unit,
            'source': 'fixture/run-1', 'sourceVersion': 'v1', 'calibration': 'fixture/reference',
            'conditions': {'corner': 'TT', 'temperatureK': 300, 'structure': 'guide', 'modelId': 'wg',
                           'modelVersion': 'v1', 'mode': 'TE0', 'operatingVersion': info['operatingVersion']},
            'parameters': {'widthNm': 450}, 'parameterUnits': {'widthNm': 'nm'},
            'samples': [{'wavelengthNm': 1550, 'value': 0.8, 'error': 0.01}]}


def test_missing_partial_stale_and_covered(chip):
    assert [row['status'] for row in assess(chip)['coverage']] == ['missing'] * 5
    chip.evidence = [record(chip, kind, unit, f'e{i}') for i, (kind, unit) in enumerate([
        ('process', 'nm'), ('dispersion', '1'), ('thermal', 'K'), ('power', 'mW'), ('3d', '1')])]
    report = assess(chip)
    assert report['manufacturingSignoff'] is False
    for row in report['coverage']:
        assert row['status'] == 'partial' and row['coveredNm'] == [1550] and row['missingNm'] == [1540, 1560]
    chip.test.wavelengths = [1550]
    assert all(row['status'] == 'covered' for row in assess(chip)['coverage'])
    chip.control.word = '0'
    assert assess(chip)['geometryVersion'] == report['geometryVersion']
    assert all(row['staleNm'] == [1550] for row in assess(chip)['coverage'])
    chip.control.word = ''
    chip.design.models[0].version = 'v2'
    assert all(row['status'] == 'stale' and not row['coveredNm'] for row in assess(chip)['coverage'])


def test_scope_and_plans(chip):
    a, b, plan = [record(chip, name=name) for name in ('a', 'b', 'plan')]
    plan.update(planned=True, samples=[])
    plan['conditions']['corner'] = 'SS'
    b['samples'] = [dict(a['samples'][0], wavelengthNm=nm) for nm in (1540, 1560)]
    chip.evidence = [a, b, plan]
    assert [r['status'] for r in assess(chip)['coverage'][:2]] == ['covered', 'missing']
    b['conditions']['temperatureK'] = 350
    assert [r['status'] for r in assess(chip)['coverage'][:3]] == ['partial', 'partial', 'missing']
    chip.test.wavelengths = []
    assert assess(chip)['coverage'][1]['outsideNm'] == [1540, 1560]


def test_hash(chip):
    chip.design.layout = {'x': 1.0, 'y': 2}
    original = assess(chip)['geometryVersion']
    chip.design.layout = {'y': 2, 'x': 1}
    chip.view['zoom'] = 2
    chip.rules.maxLossDb = 1
    assert assess(ChipConfig.model_validate_json(chip.model_dump_json()))['geometryVersion'] == original
    chip.design.layout['x'] = 3
    assert assess(chip)['geometryVersion'] != original


@pytest.mark.parametrize('field,value', [('unit', 'um'), ('source', '  '), ('geometryVersion', 'abc'),
    ('parameterUnits', {}), ('parameterUnits', {'widthNm': 'um'}), ('parameterUnits', {'widthNm': 'foo'}), ('planned', True), ('samples', []),
    ('conditions.temperatureK', 0), ('conditions.modelVersion', 'v0'), ('conditions.mode', 'TE1'),
    ('sample.value', float('nan')), ('sample.error', -1), ('sample.wavelengthNm', 1500),
    ('sample.value', True), ('sample.value', '1'), ('manufacturingSignoff', True)])
def test_invalid(chip, field, value):
    entry = record(chip)
    parent, _, key = field.rpartition('.')
    {'': entry, 'conditions': entry['conditions'], 'sample': entry['samples'][0]}[parent][key] = value
    chip.evidence = [entry]
    with pytest.raises(ValueError):
        assess(chip)


def test_duplicates_and_passivity(chip):
    entry = record(chip, '3d', '1')
    chip.evidence = [entry, entry]
    with pytest.raises(ValueError):
        assess(chip)
    chip.evidence.pop()
    entry['samples'] *= 2
    with pytest.raises(ValueError):
        assess(chip)
    entry['samples'].pop()
    entry['samples'][0]['value'] = 1.1
    with pytest.raises(ValueError):
        assess(chip)


def test_experiments():
    drive = dict(voltageV=[1, 2], resistanceOhm=[100, 200])
    assert experiment(dict(kind='power', **drive))['totalMw'] == pytest.approx(30)
    heating = experiment(dict(kind='thermal', **drive, thermalKPerMw=[[2, 0.1], [0.2, 1]]))
    assert heating['riseK'] == pytest.approx([22, 22])
    assert heating['crosstalkK'] == pytest.approx([2, 2])
    index = experiment(dict(kind='dispersion', referenceNm=1550, n=2, dnPerNm=-0.001,
                            d2nPerNm2=0.0001, wavelengthsNm=[1560]))['samples'][0]
    assert index['n'] == pytest.approx(1.995) and index['groupIndex'] == pytest.approx(1.995)
    corner = experiment(dict(kind='process', widthNm=500, thicknessNm=220, widthBiasNm=-10,
                             thicknessBiasNm=2, neff=2.4, dnDwPerNm=0.001, dnDhPerNm=0.002))
    assert corner['widthNm'] == 490 and corner['thicknessNm'] == 222 and corner['neff'] == pytest.approx(2.394)
    assert corner['source'] == 'teaching' and not corner['manufacturingSignoff']


@pytest.mark.parametrize('params', [{'resistanceOhm': [0]}, {'voltageV': [1, 2]}, {'voltageV': [1e308]},
    {'thermalKPerMw': [[-1]]}, {'thermalKPerMw': [[0]]}, {'thermalKPerMw': [[]]}, {'kind': '3d'}])
def test_bad_experiment(params):
    with pytest.raises(ValueError):
        experiment(dict(kind='thermal', voltageV=[1], resistanceOhm=[1], thermalKPerMw=[[1]]) | params)
