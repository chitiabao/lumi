from string import ascii_uppercase

from schema.device import DeviceConfig


def _port(name, center, side='right', width=450, modes=('TE0',)):
    return dict(id=name, side=side, centerNm=center, widthNm=width, modes=list(modes))


def _input(port='IN', amplitude=1.0, phase=0):
    return dict(port=port, mode='TE0', amplitude=amplitude, phaseDeg=phase)


def _case(name='main', wavelength=1550):
    return dict(id=name, wavelength=wavelength, inputs=[_input()])


def _target(name, output, kind, target, case='main', mode='TE0', **kwargs):
    return dict(id=name, case=case, outputs=[dict(port=output, mode=mode)], kind=kind,
                target=target, **kwargs)


def _config(**changes):
    base = dict(mode='topology', widthUm=2.4, heightUm=3.2, gridNm=100,
                minFeatureNm=150, cases=[_case()], seed=42, iterations=16)
    return DeviceConfig.model_validate(base | changes).model_dump(exclude_none=True)


def router():
    return _config(name='双波长路由器', widthUm=4.0, gridNm=80, minFeatureNm=100, iterations=10,
                   ports=[_port('IN', 1600, 'left'), _port('A', 2640), _port('B', 560)],
                   cases=[_case('1310', 1310), _case('1550', 1550)],
                   objectives=[_target('through-1310', 'A', 'min', 0.9, '1310', weight=0.5),
                               _target('leak-1310', 'B', 'max', 0, '1310', weight=0.5),
                               _target('through-1550', 'B', 'min', 0.9, '1550', weight=0.5),
                               _target('leak-1550', 'A', 'max', 0, '1550', weight=0.5)])


def splitter(ratios=(0.5, 0.5)):
    count = len(ratios)
    height = max(3200, 1100 * count)
    outputs = [_port(ascii_uppercase[i], height / 2 + (count - 1 - 2 * i) * 550)
               for i in range(count)]
    channels = [dict(port=p['id'], mode='TE0') for p in outputs]
    return _config(name=f'{count} 路功率分光', heightUm=height / 1000,
                   ports=[_port('IN', height / 2, 'left'), *outputs], iterations=36,
                   learningRate=0.025, objectives=[
                       dict(id='split', case='main', kind='ratio', outputs=channels,
                            ratios=list(ratios), tolerance=0.03),
                       dict(id='through', case='main', kind='min', outputs=channels,
                            target=0.55, weight=4.0)])


def converter():
    return _config(name='TE₀ → TE₁', iterations=36, ports=[_port('IN', 1400, 'left'),
                   _port('OUT', 1600, width=1000, modes=('TE0', 'TE1'))],
                   objectives=[_target('convert', 'OUT', 'min', 0.65, mode='TE1'),
                               _target('residual', 'OUT', 'max', 0.05)])


def xor():
    cases, objectives = [], []
    for bits in ('00', '01', '10', '11'):
        high = bits in ('01', '10')
        cases.append(dict(id=bits, wavelength=1550, normalization='single',
                          inputs=[_input('L', int(bits[0])), _input('R', int(bits[1]), 180)]))
        objectives.append(_target(f'state-{bits}', 'OUT', 'min' if high else 'max',
                                  0.36 if high else 0.03, bits, threshold=0.15))
    return _config(name='相干 XOR', ports=[_port('L', 2200, 'left'), _port('R', 1000, 'left'),
                   _port('OUT', 1600)], cases=cases, objectives=objectives, iterations=10)


def low_reflection_router():
    import numpy as np
    # 两端渐变各 85 格，中间 8 格平行耦合。副波导在设计区内起始。
    x, y = np.indices((200, 34)) + .5
    u = np.clip((abs(x - 100) - 4) / 85, 0, 1)
    center = 21 - 13 * u**2 * (3 - 2*u)
    width = 4 * np.clip(x - 12, 0, 1)
    through = np.clip(2.5 - abs(y - 26), 0, 1)
    branch = np.clip(.5 + width/2 - abs(y - center), 0, 1) * (width > 0)
    mask = np.maximum(through, branch)
    return dict(router(), mode='forward', iterations=0, widthUm=12., heightUm=2.04,
                gridNm=60, minFeatureNm=60, ports=[_port('IN', 1560, 'left', 240),
                _port('A', 1560, 'right', 240), _port('B', 480, 'right', 240)],
                initialMask=dict(columns=200, rows=34, values=mask.T.ravel().tolist()))


def low_reflection_xor():
    config = xor()
    for port in config['ports']:
        port['widthNm'] = 400
    # 以对称 Y 形合束器为初值，按两输入反射功率与透射功率搜索边界像素。
    import numpy as np
    x, y = np.indices((24, 32))
    center = np.round(6 - 5 * np.clip((x - 2) / 16, 0, 1))
    mask = (abs(abs(y - 15.5) - center) < np.where(x >= 18, 1, 2)).astype(float)
    for i, j in [(9, 18), (15, 20), (7, 17), (6, 22), (11, 21), (22, 17), (13, 16)]:
        mask[i, [j, 31-j]] = 1 - mask[i, [j, 31-j]]
    return dict(config, mode='forward', iterations=0, minFeatureNm=100,
                initialMask=dict(columns=24, rows=32, values=mask.T.ravel().tolist()))


def bend(mode='geometry'):
    return _config(name='偏置弯波导', mode=mode, widthUm=3.2, heightUm=3.2, gridNm=80,
                   ports=[_port('IN', 1200, 'left'), _port('OUT', 2000)], iterations=14,
                   guides=[dict(id='bend', start='IN', end='OUT',
                                points=[dict(xNm=1600, centerNm=2000, widthNm=680)])],
                   variables=[dict(guide='bend', point=0, parameter=key, lower=lo, upper=hi, unit='nm')
                              for key, lo, hi in [('widthNm', 360, 800), ('centerNm', 1300, 2200)]],
                   objectives=[_target('through', 'OUT', 'target', 1.0, tolerance=0.05)])


def forward(config):
    from .design import Design
    from .ports import layout

    result = {**config, 'mode': 'forward', 'iterations': 0, 'variables': []}
    if config['mode'] in ('topology', 'joint'):
        design = Design(config, layout(config))
        mask = design.density(design.initial)
        result.pop('topologyMask', None)
        result.update(guides=[], initialMask=dict(columns=mask.shape[0], rows=mask.shape[1],
                                                  values=mask.T.ravel().tolist()))
    return result
