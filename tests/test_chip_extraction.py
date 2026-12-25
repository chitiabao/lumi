import gzip
import json
from pathlib import Path

import numpy as np
import pytest

from engine.chip_extraction import (
    _FacetSolver, _condition, _device, _digest, check_calibration, coupler_config, extract,
    suggested_mapping,
)
from engine.examples import bend, router
from engine.circuit import compile_circuit
from engine.device import run, validate_config
from schema.chip import ChipDesign, ChipModel


@pytest.fixture(scope='module')
def device():
    config = coupler_config()
    validate_config(config)
    result, arrays = run(config, 'local', 'v1', 1, lambda _: None, lambda: False, 'live')
    model = extract(config, arrays['density'], 'v1', [1540, 1550, 1560])
    return result, arrays['density'], model


def _complex(values):
    return np.array([complex(z['re'], z['im']) for z in values])


def test_benes_v1_calibration(device):
    with gzip.open(Path(__file__).with_name('benes_v1.json.gz')) as stream:
        frozen = ChipModel.model_validate(json.load(stream)['model'])
    check_calibration(frozen)
    assert frozen.id == 'coupler_f45d920aa6877fdf395051db'
    assert frozen.calibration['digest'] == 'f45d920aa6877fdf395051dbf2924325691f6fb64722e6ac50fe6d5f9ed73e22'
    result, density, _ = device
    assert result['config'] == coupler_config(8) == frozen.calibration['config']
    np.testing.assert_allclose(frozen.calibration['structure']['density'], density.T.ravel(), rtol=0, atol=1e-9)
    wavelengths = list(range(1540, 1561))
    current = extract(result['config'], density, 'v1', wavelengths)
    check_calibration(current)
    assert current.ports == frozen.ports
    assert 'method' not in frozen.calibration
    assert current.id == 'extracted_' + _digest(current)[:24]
    assert current.calibration['method'] == 'facet-te0-v2'
    assert current.calibration['maxConditionNumber'] == 1e8
    assert current.calibration['tolerances'] == frozen.calibration['tolerances']
    assert current.calibration['portMap'] == {p.id: p.id for p in frozen.ports}
    assert current.calibration['originalPorts'] == result['config']['ports']
    for model in (frozen, current):
        np.testing.assert_array_equal(model.calibration['structure']['solid'], (density >= 0.5).T.ravel())
        assert list(model.samples) == list(map(str, wavelengths))
    for nm in frozen.samples:
        actual, expected = [np.array([[complex(z.re, z.im) for z in row] for row in m.samples[nm]])
                            for m in (current, frozen)]
        np.testing.assert_allclose(actual, expected, rtol=0, atol=1e-9, err_msg=nm)


def test_optimization_and_contour(device):
    result, density, model = device
    start, end = result['curve'][0], result['curve'][-1]
    assert end['met'] and end['loss'] < start['loss'] * 0.01
    assert model.calibration['verified'] is True
    check_calibration(ChipModel.model_validate_json(model.model_dump_json()))
    structure = model.calibration['structure']
    np.testing.assert_array_equal(structure['solid'], (density >= 0.5).T.ravel())
    assert model.calibration['config'] == result['config']
    assert list(model.samples) == ['1540', '1550', '1560']
    assert [p.id for p in model.ports] == ['IN1', 'IN2', 'OUT1', 'OUT2']
    for nm, record in model.calibration['records'].items():
        t = np.array([[complex(z.re, z.im) for z in row] for row in model.samples[nm]])
        r = np.stack([_complex(row) for row in record['solid']['reflected']])
        assert np.linalg.norm(np.vstack([t, r]), 2) <= 1
        assert np.linalg.norm(r, 2)**2 == pytest.approx(record['solid']['reflectionPower'])
        assert 0 < record['solid']['reflectionPower'] < 0.01
        assert record['contourDelta']['powerError'] > 0.001
        for stage in ('solid', 'continuous'):
            assert record[stage]['amplitudeError'] < 1e-6
            assert record[stage]['powerError'] < 1e-6
        if nm == '1550':
            assert np.all((abs(t)**2 > 0.44) & (abs(t)**2 < 0.49))
            assert np.angle(t[1, 0] / t[0, 0]) == pytest.approx(np.pi / 2, abs=0.02)
            continuous = np.stack([_complex(row) for row in record['continuous']['transmission']])
            incident = np.stack([_complex(row) for row in record['continuous']['incident']])
            powers = [[o['power'] for o in case['outputs']] for case in end['cases']]
            np.testing.assert_allclose(abs(continuous @ incident)**2, np.array(powers).T, atol=1e-10)


def test_coherent_fdfd_vs_circuit(device):
    model = device[2]
    design = ChipDesign(root='root', models=[model], circuits=[dict(
        id='root', ports=model.ports, instances=[dict(id='d', ref=model.id)], links=[],
        bindings={p.id: 'd.' + p.id for p in model.ports})])
    circuit = compile_circuit(design, [1550])
    coherent = model.calibration['records']['1550']['solid']['coherent']
    inputs = dict(zip(('IN1', 'IN2'), _complex(coherent['inputs'])))
    outputs, _ = circuit.solve(1550, inputs, {})
    np.testing.assert_allclose(list(outputs.values()), _complex(coherent['fdfd']), atol=1e-10)
    with pytest.raises(ValueError):
        compile_circuit(design, [1545])


@pytest.mark.parametrize('change', [
    lambda m: setattr(m, 'reference', 'monitor'),
    lambda m: setattr(m, 'id', 'extracted_other'),
    lambda m: m.calibration.update(method='unknown'),
    lambda m: m.calibration.update(maxConditionNumber=1e9),
    lambda m: m.calibration['portMap'].update(IN1='IN2'),
    lambda m: m.calibration['originalPorts'].reverse(),
    lambda m: m.calibration['records']['1550']['solid'].update(conditionNumber=1e9),
    lambda m: m.calibration['records']['1550']['continuous'].pop('transmitted'),
    lambda m: setattr(m, 'version', 'stale'),
    lambda m: m.ports.reverse(),
    lambda m: m.samples.pop('1550'),
    lambda m: setattr(m.samples['1550'][0][0], 'im', 0),
    lambda m: m.calibration.update(verified=False),
    lambda m: m.calibration.update(records={}),
    lambda m: m.calibration['config'].update(gridNm=40),
    lambda m: m.calibration['tolerances'].update(reflectionPower=1),
    lambda m: m.calibration['records']['1550']['solid'].update(amplitudeError=0.1),
    lambda m: m.calibration['records']['1550']['solid'].pop('coherent'),
])
def test_incompatible_evidence(device, change):
    model = device[2].model_copy(deep=True)
    change(model)
    with pytest.raises(ValueError):
        check_calibration(model)


def test_high_reflection_and_invalid_inputs():
    config = coupler_config(0)
    density = np.zeros(validate_config(config).shape)
    model = extract(config, density, 'gap', [1550])
    assert model.calibration['verified'] is False
    with pytest.raises(ValueError, match='reflectionPower'):
        check_calibration(model)
    for wavelengths in ([], [1550, 1550], [1199], [1550.001]):
        with pytest.raises(ValueError):
            extract(config, density, 'gap', wavelengths)
    with pytest.raises(ValueError):
        extract(config, density + np.nan, 'gap', [1550])
    config['ports'][0]['modes'].append('TE1')
    with pytest.raises(ValueError, match='TE0'):
        extract(config, density, 'gap', [1550])


def test_mapping_order_and_overrides():
    ports = [dict(id=name, side='left', centerNm=y)
             for name, y in [('B', 2), ('A', 2), ('IN2', 1), ('IN9', 3)]]
    ports += [dict(id='IN1', side='right', centerNm=4)]
    assert suggested_mapping(ports) == dict(B='IN4', A='IN3', IN2='IN2', IN9='IN1', IN1='OUT1')
    config = coupler_config(0)
    mapping = dict(IN1='IN2', IN2='IN1', OUT1='OUT2', OUT2='OUT1')
    mapped = _device(config, mapping)
    assert mapped['guides'][0]['start'] == mapped['cases'][0]['inputs'][0]['port'] == 'IN2'
    assert mapped['guides'][0]['end'] == 'OUT1'
    assert [o['port'] for o in mapped['objectives'][0]['outputs']] == ['OUT2', 'OUT1']
    assert config == coupler_config(0)
    for invalid in ({}, dict(mapping, IN1='IN1'), dict(mapping, IN1='OUT1', OUT2='IN2'),
                    dict(mapping, IN2='IN3'), dict(mapping, extra='OUT3')):
        with pytest.raises(ValueError, match='portMap'):
            _device(config, invalid)


def test_ill_conditioned_basis(monkeypatch):
    assert _condition(np.diag([1, 1e-8])) == 1e8
    for bad in (np.nan, np.inf, 0, 1e-9):
        with pytest.raises(ValueError, match='基底'):
            _condition(np.diag([1, bad]))
    config = coupler_config(0)
    columns = iter(np.diag([1, 1e-9]))
    monkeypatch.setattr(_FacetSolver, 'measure', lambda *_: (next(columns), np.zeros(2), np.zeros(2)))
    with pytest.raises(ValueError, match='1550 nm continuous .*conditionNumber=.*1e\\+08'):
        extract(config, np.zeros(validate_config(config).shape), 'bad', [1550])


def test_single_reference_and_measured_transmission(monkeypatch):
    config = router()
    progress, measured = [], []
    original = _FacetSolver.measure

    def capture(solver, density):
        waves = original(solver, density)
        measured.append(waves[2])
        return waves

    monkeypatch.setattr(_FacetSolver, 'measure', capture)
    model = extract(config, np.zeros(validate_config(config).shape), 'v', [1310, 1550],
                    progress=lambda nm, stage: progress.append((nm, stage, len(measured))))
    assert progress == [(nm, stage, i * 5 + j) for i, nm in enumerate((1310, 1550))
                        for j, stage in enumerate(('continuous', 'continuous', 'solid', 'solid', 'straight'))]
    assert len(measured) == 10
    for i, record in enumerate(model.calibration['records'].values()):
        assert abs(_complex(record['coherentDrive'])[0]) == pytest.approx(0.7)
        reference = record['straight']
        assert reference['incidentError'] <= 0.01
        assert reference['powerError'] <= 1e-6
        assert reference['amplitudeError'] <= 1e-6
        beta = record['parameters']['IN1.TE0.betaPerM']
        expected = _complex(reference['incident']) * np.exp(-1j * beta * config['widthUm'] * 1e-6)
        np.testing.assert_allclose(measured[i * 5 + 4], expected, atol=1e-6, rtol=0)
        for j, stage in enumerate(('continuous', 'solid')):
            data = record[stage]
            assert data['conditionNumber'] == pytest.approx(1)
            c = np.stack([_complex(row) for row in data['transmitted']])
            np.testing.assert_array_equal(c, measured[i * 5 + 2 * j][:, None])


def test_single_input_calibration_round_trip():
    config = bend()
    for p in config['ports']:
        p.update(centerNm=1240, widthNm=400)
    g = validate_config(config)
    y = g.offset[1]
    density = np.broadcast_to(g.profile('IN')[y:-y], g.shape).copy()
    density[19, 13] = 0  # A small notch introduces nonzero scattering loss.
    model = extract(config, density, 'v', [1550])
    check_calibration(ChipModel.model_validate_json(model.model_dump_json()))
    model.calibration['records']['1550']['straight']['amplitudeError'] = 1.01e-6
    with pytest.raises(ValueError, match='straight.amplitudeError'):
        check_calibration(model)


def test_three_input_drive_and_numeric_order():
    config = router()
    config['ports'][0]['widthNm'] = 400
    config['ports'].extend([dict(config['ports'][0], id=name, centerNm=center)
                            for name, center in [('low', 480), ('high', 2720)]])
    progress = []
    model = extract(config, np.zeros(validate_config(config).shape), 'v', [1550],
                    progress=lambda nm, stage: progress.append(stage))
    assert progress == ['continuous'] * 4 + ['solid'] * 4
    assert [p.id for p in model.ports] == ['IN1', 'IN2', 'IN3', 'OUT1', 'OUT2']
    record = model.calibration['records']['1550']
    drive = _complex(record['coherentDrive'])
    assert np.linalg.norm(drive) == pytest.approx(1)
    assert len(set(abs(drive).round(8))) == len(set(np.angle(drive).round(8))) == 3
    assert np.shape(record['solid']['transmission']) == (2, 3)
    assert np.shape(record['solid']['reflected']) == (3, 3)
    assert record['solid']['amplitudeError'] < 1e-6


def test_progress_interrupts_before_next_solve(monkeypatch):
    config = bend()
    calls = []
    original = _FacetSolver.measure

    def capture(solver, density):
        calls.append(1)
        return original(solver, density)

    def cancel(nm, stage):
        if stage == 'solid':
            raise InterruptedError

    monkeypatch.setattr(_FacetSolver, 'measure', capture)
    with pytest.raises(InterruptedError):
        extract(config, np.zeros(validate_config(config).shape), 'v', [1550], progress=cancel)
    assert len(calls) == 2
