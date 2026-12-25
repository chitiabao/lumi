from backend.storage import EXAMPLES
from engine import chip_templates, examples
from engine.chip_extraction import coupler_config
from schema.device import DeviceConfig, DeviceRequest
from schema.template import TemplateDetail, TemplateMeta


def _chip(key, category, summary, description):
    circuit = key == 'mzi-circuit'
    config = chip_templates.template('mzi' if circuit else key)
    if circuit:
        config.name = 'MZI 子电路'
    root = next(c for c in config.design.circuits if c.id == config.design.root)
    # Compact models have no physical coordinates. Space schematic pins evenly on each side.
    ports = [dict(id=p.id, side=side, centerNm=1000 * i)
             for direction, side in [('in', 'left'), ('out', 'right')]
             for i, p in enumerate((p for p in root.ports if p.direction == direction), 1)]
    test, rules = config.test, config.rules
    meta = TemplateMeta(
        id=key, kind='circuit' if circuit else 'chip', category=category, name=config.name,
        summary=summary, description=description, assumptions=config.assumptions,
        limits=['仅适用于前馈网络，原理图端口间距不代表物理尺寸', '片上指标不包含封装损耗'],
        preview=dict(ports=ports, nodes=[i.name or i.ref for i in root.instances]),
        study=f'{"路由验证" if test.mode == "route" else "单点仿真"} · {test.centerNm:g} nm',
        estimateHint=f'顶层 {len(root.instances)} 个实例，{len(root.links)} 条连线，使用紧凑模型计算',
        defaults=dict(name=config.name, mode=test.mode, centerNm=test.centerNm, power=test.power,
                      maxLossDb=rules.maxLossDb, maxXtDb=rules.maxXtDb),
        ports=root.ports, cases=[test], objectives=[rules], nextSteps=[
            dict(label='检查电路与端口' if root.ports else '添加实例并连接端口', target='project'),
            dict(label='设置激励与测试条件', target='simulation'),
            dict(label='运行仿真', target='run'), dict(label='查看片上指标', target='results')])
    return TemplateDetail(meta=meta, config=config)


def _device(key, raw, category, summary, description):
    config = DeviceConfig.model_validate(raw)
    ports = [p.model_dump(include={'id', 'side', 'centerNm'}) for p in config.ports]
    defaults = {k: v for k, v in config.model_dump().items() if isinstance(v, (str, int, float))}
    mode = dict(forward='正向仿真', topology='拓扑优化', geometry='几何优化', joint='联合优化')[config.mode]
    study = mode if not config.iterations else f'{mode} · {config.iterations} 次迭代 · 可切换正向仿真'
    nx, ny = (round(size * 1000 / config.gridNm) for size in (config.widthUm, config.heightUm))
    steps = [dict(label='检查端口位置与模式', target='ports')]
    if config.variables or config.mode == 'forward':
        steps.append(dict(label='核对变量上下界' if config.variables else '设置波导路径', target='guides'))
    steps.append(dict(label='核对波长与激励', target='cases'))
    if config.objectives:
        steps.append(dict(label='检查优化目标', target='goals'))
    steps.extend([dict(label=f'运行{mode}', target='run'), dict(label='查看输出功率', target='results')])
    meta = TemplateMeta(
        id=key, kind='device', category=category, name=config.name, summary=summary,
        description=description, study=study, assumptions=['二维有效折射率近似', '按端口模式计算传输功率'],
        limits=['不覆盖三维辐射和封装耦合', '网格离散会影响几何和功率精度'],
        estimateHint=f'设计区 {nx} × {ny} 网格，{len(config.cases)} 个工况，运行前可预检资源',
        preview=dict(ports=ports, nodes=[g.id for g in config.guides]), defaults=defaults,
        ports=config.ports, cases=config.cases, objectives=config.objectives, nextSteps=steps)
    return TemplateDetail(meta=meta, config=config)


def catalog(scheduler) -> dict[str, TemplateDetail]:
    empty = examples._config(name='空白器件', mode='forward', iterations=0,
                             ports=[examples._port('IN', 1600, 'left'), examples._port('OUT', 1600)])
    straight = empty | dict(name='直波导', guides=[dict(id='guide', start='IN', end='OUT',
                            points=[dict(xNm=1200, centerNm=1600, widthNm=450)])])
    custom = DeviceRequest.model_validate_json((EXAMPLES.parent / 'splitter-20-30-50.json').read_bytes())
    items = [
        _chip('benes', 'network/switch', '4×4 Benes 交换网络', '通过三级、六个 MZI 开关实现四路输入与输出的路由。'),
        _chip('mzi', 'interferometer/mzi', '双臂干涉与相位控制', '调节两只耦合器之间的相位差，观察两个输出端口的功率变化。'),
        _chip('blank', 'chip/blank', '从空白顶层开始', '使用内置的耦合器、移相器、波导和 MZI 子电路搭建网络。'),
        _chip('mzi-circuit', 'circuit/mzi', '可复用的双输入双输出单元', '以 MZI 为根电路，检查内部连线和对外端口绑定。'),
        _device('new', straight, 'waveguide/straight', '单输入、单输出正向仿真', '沿设计区中心放置一条等宽波导，观察基模传输。'),
        _device('geometry', examples.bend(), 'waveguide/bend', '偏置弯波导 · 双变量几何优化', '调整控制点宽度与中心位置，使透射率接近 1。'),
        _device('joint', examples.bend('joint'), 'waveguide/bend', '偏置弯波导 · 联合优化', '同时调整弯曲波导的几何参数与周围材料分布。'),
        _device('equal', examples.splitter(), 'splitter/equal', '1×2 等比分光', '将功率平均分配到两个输出，总透射率目标至少为 55%。'),
        _device('custom', custom.config, 'splitter/custom', '1×3 自定义分光', '按 20%、30%、50% 分配三路功率，同时约束总透射率。'),
        _device('splitter-1x4', examples.splitter((0.25,) * 4), 'splitter/equal', '1×4 等比分光', '四路输出各占总输出功率的 25%，总透射率目标至少为 55%。'),
        _device('router', examples.router(), 'routing/wavelength', '1310 / 1550 nm 双波长分路', '将两种波长引导至不同输出，并抑制另一端口的串扰。'),
        _device('converter', examples.converter(), 'mode/converter', '基模转换为一阶模式', '提高输出端 TE₁ 的功率，同时抑制残余 TE₀。'),
        _device('xor', examples.xor(), 'logic/xor', '双输入相干异或', '使用四种输入组合验证异或逻辑，两个输入的相位差为 180°。'),
        _device('blank-device', empty, 'device/blank', '从空白设计区开始', '保留必要的输入输出端口与单波长工况，自行添加波导和目标。'),
        _device('coupler', coupler_config(), 'coupler/directional', '2×2 定向耦合器', '依次激励两个输入，优化耦合段间距以实现等比分光和高透射率。'),
    ]
    for item in items:
        task = scheduler.tasks.get(item.meta.id)
        if (task and task.store is not scheduler.store
                and task.store.result(item.meta.id).config == item.config):
            item.meta.example = task.snapshot['taskId']
    return {item.meta.id: item for item in items}
