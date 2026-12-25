import numpy as np
import pytest

from engine import examples
from engine.chip_extraction import check_calibration, coupler_config, extract
from engine.circuit import compile_circuit
from engine.device import run
from schema.chip import ChipDesign


def _complex(values):
    return np.array([complex(z['re'], z['im']) for z in values])


def _solve(config):
    result, arrays = run(config, 'local', 'v1', 1, lambda _: None, lambda: False, 'live')
    samples = sorted({v['wavelength'] for v in config['cases']})
    return extract(result['config'], arrays['density'], 'v1', samples)


def _verify(config):
    model = _solve(config)
    check_calibration(model)
    design = ChipDesign(root='root', models=[model], circuits=[dict(
        id='root', ports=model.ports, instances=[dict(id='d', ref=model.id)], links=[],
        bindings={p.id: 'd.' + p.id for p in model.ports})])
    for record in model.calibration['records'].values():
        nm = record['wavelengthNm']
        net = compile_circuit(design, [nm])
        stage = record['solid']
        coherent = stage['coherent']
        incident = np.stack([_complex(row) for row in stage['incident']])
        matrix = np.stack([_complex(row) for row in stage['transmission']])
        assert matrix.shape == (len(net.outputs), len(net.inputs))
        vectors = [(_complex(coherent['inputs']), _complex(coherent['fdfd']))]
        transmitted = np.stack([_complex(row) for row in stage['transmitted']])
        vectors.extend(zip(incident.T, transmitted.T, strict=True))
        for source, reference in vectors:
            out, _ = net.solve(nm, dict(zip(net.inputs, source, strict=True)), {})
            actual = np.array(list(out.values()))
            np.testing.assert_allclose(actual, reference, rtol=0, atol=1e-6)
            np.testing.assert_allclose(abs(actual)**2, abs(reference)**2, rtol=0, atol=1e-6)
            strong = abs(reference)**2 > 1e-12
            np.testing.assert_allclose(np.angle(actual[strong]/reference[strong]), 0, atol=1e-6)
        print(config['name'], nm, model.id, stage['reflectionPower'], stage['maxSingularValue'],
              stage['amplitudeError'], stage['powerError'], abs(matrix)**2)
    return model


@pytest.mark.parametrize('factory', [examples.bend, examples.splitter, lambda: examples.splitter((1/3,)*3), coupler_config])
def test_single_mode_chip(factory):
    _verify(factory())


def test_port_contract_boundary():
    from engine.chip_extraction import suggested_mapping
    from schema.device import DeviceConfig
    config = examples.splitter()
    config['ports'] = [config['ports'][0]] + [dict(config['ports'][1], id=chr(65+i) if i < 2 else f'p{i}',
                      centerNm=100+i*40) for i in range(63)]
    DeviceConfig.model_validate(config)
    mapping = suggested_mapping(config['ports'])
    assert len(mapping) == 64 and mapping['p62'] == 'OUT1' and mapping['A'] == 'OUT63'
    config['ports'].append(dict(config['ports'][1], id='extra'))
    with pytest.raises(ValueError, match='64'):
        DeviceConfig.model_validate(config)


def test_two_wavelength_router():
    model = _verify(examples.low_reflection_router())
    for nm, i in [('1310', 0), ('1550', 1)]:
        t = model.samples[nm][i][0]
        assert abs(complex(t.re, t.im))**2 >= .9


def test_xor_truth_table():
    config = examples.low_reflection_xor()
    model = _verify(config)
    from engine.chip_extraction import _FacetSolver, _device
    d = model.calibration['structure']
    density = np.array(d['solid']).reshape(d['rows'], d['columns']).T
    matrix = _complex(model.calibration['records']['1550']['solid']['transmission'][0])
    for case in config['cases']:
        a, b = (v['amplitude'] for v in case['inputs'])
        if a or b:
            solver = _FacetSolver(_device(config, None), 1550, [a, -b], {})
            incident, _, output = solver.measure(density)
            np.testing.assert_allclose(matrix @ incident, output[0], rtol=0, atol=1e-6)
            power = abs(output[0])**2
        else:
            power = abs(matrix @ np.zeros(2))**2
        assert power >= .36 if a != b else power <= .03


@pytest.mark.parametrize('factory', [examples.router, examples.xor])
def test_original_rejected(factory):
    model = _solve(factory())
    with pytest.raises(ValueError, match='reflectionPower'):
        check_calibration(model)
