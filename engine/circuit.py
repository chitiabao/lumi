"""Power-normalized TE0 fields at device facets, forward transmission only."""

import cmath
import math
from functools import lru_cache
from graphlib import CycleError, TopologicalSorter

import numpy as np

from schema.chip import ChipDesign, ChipModel, Circuit


_PARAMETERS = {
    'coupler': {'ratio', 'lossDb'},
    'waveguide': {'lengthUm', 'neff', 'lossDb'},
    'phase': {'phaseRad', 'lossDb'},
    'extracted': set(),
}


def _ports(item, direction):
    return [port.id for port in item.ports if port.direction == direction]


def _propagation(length_um, neff, loss_db, nm):
    return cmath.rect(10 ** (-loss_db / 20), -math.tau * length_um * neff * 1000 / nm)


def _sample(model, nm):
    return tuple(tuple(complex(z.re, z.im) for z in row) for row in model.samples[f'{nm:g}'])


class _Limit(Exception):
    pass


class _Expansion:
    def __init__(self, design, wavelengths):
        self.errors = []
        self.models = {}
        self.aliases = {}
        self.links = {}
        self.order = []
        self.definitions = {}
        self.design = design
        self.wavelengths = set(wavelengths)
        self.checked_samples = set()
        self.size = 0
        if not wavelengths or any(not math.isfinite(n) or not 1200 <= n <= 1700 for n in wavelengths):
            self.error(design.root, 'wavelengths', '测试波长无效', '提供 1200–1700 nm 范围内的波长')
            return
        try:
            for item in [*design.models, *design.circuits]:
                if item.id in self.definitions:
                    self.error(item.id, 'id', '定义标识重复', '为各模型与子电路分配唯一标识')
                self.definitions[item.id] = item
            self.root = self.definitions.get(design.root)
            if not isinstance(self.root, Circuit):
                self.error(design.root, 'root', '缺少根电路', '选择已有的电路定义')
                return
            self.external = self.expand(self.root, '', ())
            for path in design.overrides.keys() - self.models.keys():
                self.error(path, 'overrides', '覆盖路径未指向叶实例', '选择已有叶实例的完整路径')
            if not self.errors:
                graph = TopologicalSorter()
                for path in self.models:
                    graph.add(path)
                for target, (source, _) in self.links.items():
                    graph.add(target.split('.')[0], source.split('.')[0])
                self.order = list(graph.static_order())
        except CycleError as exc:
            cycle = exc.args[1]
            self.error(cycle[0], 'links', '光路回路 ' + ' → '.join(cycle[:8]), '断开反馈连接，使用前馈网表')
        except _Limit:
            pass

    def error(self, path, field, message, action):
        self.errors.append(dict(path=path, field=field, message=message, action=action))
        if len(self.errors) >= 100:
            raise _Limit

    def check_ports(self, item, path):
        ports = {}
        for port in item.ports:
            if port.id in ports:
                self.error(path, f'ports.{port.id}', '端口标识重复', '重命名重复端口')
            if port.mode != 'TE0':
                self.error(path, f'ports.{port.id}.mode', '仅支持单模 TE0', '统一为 TE0 模式')
            ports[port.id] = port.direction
        if set(ports.values()) != {'in', 'out'}:
            self.error(path, 'ports', '缺少输入或输出端口', '声明至少一个输入和一个输出')
        return ports

    def check_model(self, path, model, params):
        for field, expected in [('reference', 'facet'), ('units', 'nm,um,rad,dB'),
                                ('direction', 'forward'), ('reflection', 'neglected')]:
            if getattr(model, field) != expected:
                self.error(path, field, '模型参考面、单位或传播约定不兼容', f'使用 {expected}')
        if any(not model.minNm <= nm <= model.maxNm for nm in self.wavelengths):
            self.error(path, 'minNm/maxNm', '测试波长超出模型波段', '调整测试波长或更换覆盖该波段的模型')
        ni, no = len(_ports(model, 'in')), len(_ports(model, 'out'))
        if model.kind == 'extracted':
            if model.calibration.get('verified') is not True:
                self.error(path, 'calibration.verified', '提取模型未校准', '先完成复振幅校准')
            if model.id not in self.checked_samples:
                self.checked_samples.add(model.id)
                for nm in self.wavelengths:
                    key = f'{nm:g}'
                    rows = model.samples.get(key, []) if float(key) == nm else []
                    if not ni or not no or len(rows) != no or any(len(row) != ni for row in rows):
                        self.error(path, f'samples.{key}', '缺少采样或矩阵维度错误', '按输出行、输入列提供复振幅')
                        continue
                    matrix = np.asarray(_sample(model, nm))
                    if (not np.isfinite(matrix).all() or np.abs(matrix).max() > 1 + 1e-9
                            or np.linalg.norm(matrix, 2) > 1 + 1e-9):
                        self.error(path, f'samples.{key}', '传输块不满足无源约束', '检查归一化和最大奇异值')
                from .chip_extraction import check_calibration
                try:
                    check_calibration(model)
                except ValueError as exc:
                    self.error(path, 'calibration', str(exc), '请从器件修订重新提取完整校准记录')
        else:
            count = 2 if model.kind == 'coupler' else 1
            if ni != count or no != count:
                self.error(path, 'ports', '模型端口数量不匹配', f'配置 {count} 入 {count} 出')
        values = model.params | params
        allowed = _PARAMETERS[model.kind]
        for key in allowed - {'lossDb'} - values.keys():
            self.error(path, f'params.{key}', '缺少模型参数', '补全模型或实例参数')
        for key, value in values.items():
            if (key not in allowed or not math.isfinite(value)
                    or key == 'ratio' and not 0 <= value <= 1
                    or key in ('lengthUm', 'lossDb') and value < 0
                    or key == 'neff' and value <= 0):
                self.error(path, f'params.{key}', '参数名、单位或数值无效',
                           '核对 nm,um,rad,dB，交叉功率比在 [0,1]，折射率为正，长度和损耗非负')
        if model.kind == 'waveguide' and not math.isfinite(
                math.tau * values.get('lengthUm', 0) * values.get('neff', 1) * 1000):
            self.error(path, 'params.lengthUm', '波导传播相位溢出', '检查长度单位和折射率')
        self.models[path] = model.model_copy(update={'params': values})

    def expand(self, circuit, prefix, ancestors):
        path = prefix or circuit.id
        if circuit.id in ancestors:
            self.error(path, 'ref', '子电路递归引用', '移除对祖先定义的引用')
            return {}
        self.size += len(circuit.instances) + len(circuit.links) + len(circuit.ports)
        if len(ancestors) >= 64 or self.size > 65536:
            self.error(path, 'instances', '层级或展开规模超限', '减少嵌套层数或实例、连接与端口总数')
            raise _Limit
        ports = self.check_ports(circuit, path)
        endpoints = {}
        seen = set()
        for instance in circuit.instances:
            child = f'{prefix}/{instance.id}' if prefix else instance.id
            if instance.id in seen:
                self.error(child, 'id', '实例标识重复', '重命名本层重复实例')
                continue
            seen.add(instance.id)
            item = self.definitions.get(instance.ref)
            if item is None:
                self.error(child, 'ref', '缺少模型或电路定义', '选择有效的定义标识')
                continue
            self.size += len(item.ports)
            if self.size > 65536:
                self.error(child, 'ports', '展开规模超限', '减少实例和端口数')
                raise _Limit
            if isinstance(item, Circuit):
                if instance.params:
                    self.error(child, 'params', '子电路未声明参数', '在基础器件实例上设置参数')
                resolved = self.expand(item, child, ancestors + (circuit.id,))
                self.aliases.update({f'{child}.{p}': leaf for p, leaf in resolved.items()})
            else:
                if child in self.design.overrides:
                    replacement = self.definitions.get(self.design.overrides[child])
                    if not isinstance(replacement, ChipModel) or replacement.ports != item.ports:
                        self.error(child, 'overrides', '替换模型不存在或端口不匹配', '选择端口标识、顺序和模式一致的模型')
                        continue
                    if item.kind == 'phase' and replacement.kind == 'extracted':
                        self.error(child, 'overrides', '受控移相器不可替换为静态提取块', '保留移相控制')
                        continue
                    item = replacement
                self.check_ports(item, child)
                self.check_model(child, item, instance.params)
                resolved = {p.id: f'{child}.{p.id}' for p in item.ports}
            for port in item.ports:
                if port.id in resolved:
                    endpoints[f'{instance.id}.{port.id}'] = (port.direction, resolved[port.id])

        occupied = set()

        def connect(endpoint, direction, field):
            if endpoint not in endpoints:
                self.error(path, field, f'端口 {endpoint} 不存在', '指定本层实例.端口')
                return None
            actual, leaf = endpoints[endpoint]
            if actual != direction:
                self.error(path, field, f'{endpoint} 方向不兼容', f'选择 {direction} 端口')
            if endpoint in occupied:
                self.error(path, field, f'{endpoint} 多接', '移除重复连接或使用分光器')
            occupied.add(endpoint)
            return leaf

        external = {}
        for key in circuit.bindings.keys() - ports.keys():
            self.error(path, f'bindings.{key}', '外部端口不存在', '移除无效映射')
        for key, direction in ports.items():
            field = f'bindings.{key}'
            if key not in circuit.bindings:
                self.error(path, field, '外部端口悬空', '绑定到同向实例端口')
            elif leaf := connect(circuit.bindings[key], direction, field):
                external[key] = leaf
        ids = set()
        for link in circuit.links:
            field = f'links.{link.id}'
            if link.id in ids:
                self.error(path, field, '连接标识重复', '重命名重复连接')
            ids.add(link.id)
            for key in ('lengthUm', 'neff', 'lossDb'):
                value = getattr(link, key)
                if not math.isfinite(value) or value < 0 or (key == 'neff' and value == 0):
                    self.error(path, f'{field}.{key}', '连接传播参数无效', '长度和损耗非负，折射率为正')
            if not math.isfinite(math.tau * link.lengthUm * link.neff * 1000):
                self.error(path, field, '连接传播相位溢出', '检查长度单位和折射率')
            source = connect(link.source, 'out', field + '.source')
            target = connect(link.target, 'in', field + '.target')
            if source and target:
                self.links[target] = source, link
        for key in endpoints.keys() - occupied:
            self.error(path, key, '实例端口悬空', '连接光路或映射到外部端口')
        return external


def validate(design: ChipDesign, wavelengths: list[float]) -> list[dict]:
    return _Expansion(design, wavelengths).errors


class CompiledCircuit:
    def __init__(self, net):
        self.inputs = _ports(net.root, 'in')
        self.outputs = _ports(net.root, 'out')
        self.models = net.models
        self._external = net.external
        self._aliases = net.aliases
        self._phases = {p for p, m in net.models.items() if m.kind == 'phase'}
        self._wavelengths = net.wavelengths
        self._plan = lru_cache(maxsize=32)(lambda nm: self._build(net, nm))

    def _build(self, net, nm):
        plan = []
        for path in net.order:
            model = self.models[path]
            params = model.params
            incoming = []
            ins = [f'{path}.{p}' for p in _ports(model, 'in')]
            outs = [f'{path}.{p}' for p in _ports(model, 'out')]
            for target in ins:
                if target in net.links:
                    source, link = net.links[target]
                    incoming.append((source, target, _propagation(link.lengthUm, link.neff, link.lossDb, nm)))
            loss = params.get('lossDb', 0)
            gain = 10 ** (-loss / 20)
            if model.kind == 'coupler':
                ratio = params['ratio']
                coeff = gain * math.sqrt(1 - ratio), 1j * gain * math.sqrt(ratio)
            elif model.kind == 'phase':
                coeff = gain, params['phaseRad']
            elif model.kind == 'waveguide':
                coeff = _propagation(params['lengthUm'], params['neff'], loss, nm)
            else:
                coeff = _sample(model, nm)
            plan.append((path, incoming, ins, outs, model.kind, coeff))
        return plan

    def solve(self, nm, inputs: dict[str, complex], phases: dict[str, float]) -> tuple[dict[str, complex], dict[str, complex]]:
        if nm not in self._wavelengths:
            raise ValueError('波长未经编译校验')
        if any(p not in self.inputs or not cmath.isfinite(v) for p, v in inputs.items()):
            raise ValueError('输入端口或复振幅无效')
        if any(p not in self._phases or not math.isfinite(v) for p, v in phases.items()):
            raise ValueError('移相器路径或相位无效')
        fields = {self._external[p]: complex(inputs.get(p, 0)) for p in self.inputs}
        for path, incoming, ins, outs, kind, coeff in self._plan(nm):
            for source, target, transfer in incoming:
                fields[target] = fields[source] * transfer
            if kind == 'coupler':
                a, b = fields[ins[0]], fields[ins[1]]
                t, k = coeff
                fields[outs[0]], fields[outs[1]] = t * a + k * b, k * a + t * b
            elif kind == 'phase':
                gain, default = coeff
                fields[outs[0]] = fields[ins[0]] * cmath.rect(gain, phases.get(path, default))
            elif kind == 'waveguide':
                fields[outs[0]] = fields[ins[0]] * coeff
            else:
                for out, row in zip(outs, coeff):
                    fields[out] = sum(z * fields[p] for z, p in zip(row, ins))
        for alias, leaf in self._aliases.items():
            fields[alias] = fields[leaf]
        return {p: fields[self._external[p]] for p in self.outputs}, fields


def compile_circuit(design: ChipDesign, wavelengths: list[float]) -> CompiledCircuit:
    net = _Expansion(design, wavelengths)
    if net.errors:
        raise ValueError(net.errors)
    return CompiledCircuit(net)
