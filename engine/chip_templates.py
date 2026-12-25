from schema.chip import ChipConfig, ChipModel, ChipPort, ChipInstance, ChipLink, Circuit


def ports(n):
    return [ChipPort(id=f'{side.upper()}{i+1}', direction=side)
            for side in ('in', 'out') for i in range(n)]


def template(kind: str) -> ChipConfig:
    models = [ChipModel(id=name, version='1', kind=name, ports=ports(size), params=params)
              for name, size, params in [('coupler', 2, dict(ratio=0.5, lossDb=0)),
                                         ('phase', 1, dict(phaseRad=0, lossDb=0)),
                                         ('waveguide', 1, dict(lengthUm=0, neff=2.4, lossDb=0))]]
    mzi = Circuit(id='mzi', ports=ports(2), instances=[
        ChipInstance(id='c1', ref='coupler'), ChipInstance(id='p', ref='phase'),
        ChipInstance(id='w', ref='waveguide'), ChipInstance(id='c2', ref='coupler')],
        links=[ChipLink(id=f'l{n}', source=a, target=b) for n, (a, b) in enumerate([
            ('c1.OUT1', 'p.IN1'), ('c1.OUT2', 'w.IN1'), ('p.OUT1', 'c2.IN1'), ('w.OUT1', 'c2.IN2')])],
        bindings={p.id: ('c1.' if p.direction == 'in' else 'c2.') + p.id for p in ports(2)})
    top = Circuit(id='top', ports=[], instances=[], links=[], bindings={})
    if kind == 'benes':
        config = template('blank')
        top = config.design.circuits[0]
        top.ports = ports(4)
        top.instances = [ChipInstance(id=f's{i}', ref='mzi', name=f'MZI {i}') for i in range(1, 7)]
        config.design.switches = [f'{inst.id}/p' for inst in top.instances]

        def pin(stage, lane, side):
            return f's{2 * stage + lane // 2 + 1}.{side}{lane % 2 + 1}'

        for lane in range(4):
            top.bindings[f'IN{lane+1}'] = pin(0, lane, 'IN')
            top.bindings[f'OUT{lane+1}'] = pin(2, lane, 'OUT')
            for stage in range(2):
                to = (0, 2, 1, 3)[lane]
                top.links.append(ChipLink(id=f'l{stage}_{lane}', source=pin(stage, lane, 'OUT'),
                                          target=pin(stage+1, to, 'IN')))
        config.name = '4×4 可重构光交换芯片'
        config.control.target = [3, 1, 4, 2]
        config.test.mode = 'route'
        return config
    return ChipConfig(format='chip-v1', name={'mzi': '双臂干涉仪', 'blank': '未命名芯片'}[kind],
                      assumptions=['TE₀ 单模前馈，忽略反射', '端面功率归一，传播 exp(−iβL)，移相 exp(+iφ)',
                                   '理想紧凑模型，无光纤耦合，未校准色散'],
                      design=dict(root=mzi.id if kind == 'mzi' else top.id, circuits=[top, mzi], models=models),
                      control=dict(phases={'p': 0} if kind == 'mzi' else {}),
                      test=dict(inputs={'IN1': dict(re=1, im=0)} if kind == 'mzi' else {}))
