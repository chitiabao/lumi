import cmath
from math import pi, sqrt, tau

import pytest

from engine.chip_templates import template
from engine.circuit import compile_circuit, validate
from schema.chip import ChipInstance, ChipLink, ChipModel, ChipPort, Circuit, Phasor


def mzi():
    design = template('mzi').design
    return design, next(c for c in design.circuits if c.id == design.root)


@pytest.mark.parametrize('phase,same', [(0, 0), (pi / 2, .5), (pi, 1), (pi / 3, .25)])
def test_mzi_analytic_fields(phase, same):
    net = compile_circuit(mzi()[0], [1550])
    out, internal = net.solve(1550, {'IN1': 1}, {'p': phase})
    z = cmath.exp(1j * phase)
    assert internal['p.OUT1'] == pytest.approx(z / sqrt(2), abs=1e-12)
    assert out == pytest.approx({'OUT1': (z - 1) / 2, 'OUT2': 1j * (z + 1) / 2}, abs=1e-12)
    assert abs(out['OUT1']) ** 2 == pytest.approx(same, abs=1e-9)
    assert abs(out['OUT2']) ** 2 == pytest.approx(1 - same, abs=1e-9)
    assert abs(sum(abs(v) ** 2 for v in out.values()) - 1) <= 1e-9


def test_coherent_superposition_and_dark_inputs():
    net = compile_circuit(mzi()[0], [1550])

    def solve(a, b):
        return net.solve(1550, {'IN1': a, 'IN2': b}, {'p': pi / 2})[0]

    z = cmath.exp(.47j)
    assert solve(1, 1) == pytest.approx({'OUT1': -1 + 1j, 'OUT2': 0})
    assert solve(z, z) == pytest.approx({'OUT1': (-1 + 1j) * z, 'OUT2': 0})
    assert abs(solve(1, -1)['OUT2']) ** 2 == pytest.approx(2)
    assert solve(0, 0) == {'OUT1': 0j, 'OUT2': 0j}
    for nm, inputs, phases in [(1551, {}, {}), (1550, {'OUT1': 1}, {}), (1550, {}, {'w': 1})]:
        with pytest.raises(ValueError):
            net.solve(nm, inputs, phases)


def test_shared_definition_and_reordered_instances():
    design, sub = mzi()
    top = Circuit(id='pair', instances=[ChipInstance(id=x, ref=sub.id) for x in 'ab'],
                  ports=[ChipPort(id=x + p.id, direction=p.direction) for x in 'ab' for p in sub.ports],
                  links=[], bindings={x + p.id: f'{x}.{p.id}' for x in 'ab' for p in sub.ports})
    design.circuits.append(top)
    design.root = top.id
    for _ in range(2):
        net = compile_circuit(design, [1550])
        assert net.inputs == ['aIN1', 'aIN2', 'bIN1', 'bIN2']
        out, fields = net.solve(1550, {'aIN1': 1, 'bIN1': 1}, {'a/p': pi, 'b/p': 0})
        assert out == pytest.approx({'aOUT1': -1, 'aOUT2': 0, 'bOUT1': 0, 'bOUT2': 1j})
        assert fields['a.OUT1'] == fields['a/c2.OUT1'] == out['aOUT1']
        top.instances[0].name = '改名'
        top.instances.reverse()
        sub.instances.reverse()
    design.models.append(ChipModel(id='lossy', kind='phase', version='1', ports=net.models['a/p'].ports,
                                   params={'phaseRad': 0, 'lossDb': 10}))
    design.overrides = {'a/p': 'lossy'}
    net = compile_circuit(design, [1550])
    assert net.models['a/p'].id == 'lossy' and net.models['b/p'].id == 'phase'
    _, fields = net.solve(1550, {'aIN1': 1, 'bIN1': 1}, {})
    assert abs(fields['a/p.OUT1'] / fields['b/p.OUT1']) ** 2 == pytest.approx(.1)


def test_one_channel_link_and_guide_propagation():
    design, root = mzi()
    root.ports = [p for p in root.ports if p.id.endswith('1')]
    root.instances = [ChipInstance(id='g', ref='waveguide', params={'lengthUm': 3, 'neff': 2, 'lossDb': 4}),
                      ChipInstance(id='s', ref='phase', params={'phaseRad': .2})]
    root.links = [ChipLink(id='l', source='g.OUT1', target='s.IN1', lengthUm=1, neff=1.5, lossDb=6)]
    root.bindings = {'IN1': 'g.IN1', 'OUT1': 's.OUT1'}
    net = compile_circuit(design, [1500, 1550])
    for nm in (1500, 1550):
        out, fields = net.solve(nm, {'IN1': 1}, {})
        assert fields['s.IN1'] == pytest.approx(cmath.exp(-1j * tau * 7500 / nm) / sqrt(10))
        assert out['OUT1'] == pytest.approx(fields['s.IN1'] * cmath.exp(.2j))
        assert abs(out['OUT1']) ** 2 == pytest.approx(.1)


def test_extracted_order_and_coherent_passivity():
    design, root = mzi()
    zero, one, j = [Phasor(re=r, im=i) for r, i in [(0, 0), (1, 0), (0, 1)]]
    model = ChipModel(id='sample', kind='extracted', version='2', ports=root.ports,
                      samples={'1550': [[zero, j], [one, zero]]}, calibration={'verified': True})
    design.models.append(model)
    design.overrides['c1'] = model.id
    with pytest.raises(ValueError, match='calibration'):
        compile_circuit(design, [1550])
    import gzip
    import json
    from pathlib import Path
    with gzip.open(Path(__file__).with_name('benes_v1.json.gz')) as stream:
        real = ChipModel.model_validate(json.load(stream)['model'])
    design.models.append(real)
    design.overrides['c1'] = real.id
    net = compile_circuit(design, [1550])
    _, fields = net.solve(1550, {'IN1': 1j, 'IN2': 2}, {})
    for i, row in enumerate(real.samples['1550'], 1):
        a, b = (complex(z.re, z.im) for z in row)
        assert fields[f'c1.OUT{i}'] == pytest.approx(a * 1j + b * 2, abs=1e-12)
    design.overrides['c1'] = model.id
    assert validate(design, [1551])
    model.samples['1550'] = [[one, one], [zero, zero]]
    assert '无源' in validate(design, [1550])[0]['message']
    model.calibration.clear()
    assert validate(design, [1550])[0]['field'] == 'calibration.verified'


@pytest.mark.parametrize('change', [
    lambda d, c: d.models.append(d.models[0]),
    lambda d, c: c.instances.append(c.instances[0]),
    lambda d, c: setattr(c.instances[0], 'ref', c.id),
    lambda d, c: setattr(c.instances[0], 'ref', 'missing'),
    lambda d, c: c.links.pop(),
    lambda d, c: setattr(c.links[0], 'lossDb', -1),
    lambda d, c: setattr(c.links[0], 'neff', 0),
    lambda d, c: setattr(c.links[0], 'lengthUm', 1e308),
    lambda d, c: setattr(c.links[0], 'target', c.links[1].target),
    lambda d, c: setattr(c.links[0], 'source', 'c1.IN1'),
    lambda d, c: setattr(c.ports[0], 'mode', 'TE1'),
    lambda d, c: setattr(d.models[0], 'minNm', 1560),
    lambda d, c: setattr(d.models[0], 'reference', 'unknown'),
    lambda d, c: setattr(d.models[0], 'units', 'm'),
    lambda d, c: c.instances[0].params.update(ratio=1.1),
    lambda d, c: c.instances[0].params.update(lossDb=-1),
    lambda d, c: c.instances[0].params.update(lengthNm=1),
    lambda d, c: d.overrides.update(missing='phase'),
    lambda d, c: d.overrides.update(c1='phase'),
])
def test_invalid_design_located_before_compile(change):
    design, root = mzi()
    change(design, root)
    errors = validate(design, [1550])
    assert errors and all(all(e[k] for k in ('path', 'field', 'message', 'action')) for e in errors)
    with pytest.raises(ValueError):
        compile_circuit(design, [1550])


def test_feedback_with_all_ports_connected():
    design, root = mzi()
    root.instances.append(ChipInstance(id='loop', ref='phase'))
    root.links.append(ChipLink(id='feedback', source='loop.OUT1', target='loop.IN1'))
    error, = validate(design, [1550])
    assert error['path'] == 'loop' and '回路' in error['message']


def test_expansion_size_limit():
    design, sub = mzi()
    for i in range(20):
        sub = Circuit(id=f'd{i}', ports=sub.ports, instances=[ChipInstance(id=x, ref=sub.id) for x in 'ab'],
                      links=[ChipLink(id=f'l{j}', source=f'a.OUT{j}', target=f'b.IN{j}') for j in [1, 2]],
                      bindings={p.id: ('a.' if p.direction == 'in' else 'b.') + p.id for p in sub.ports})
        design.circuits.append(sub)
    design.root = sub.id
    assert '超限' in validate(design, [1550])[0]['message']
