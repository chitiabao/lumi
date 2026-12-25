import type { ChipConfig, ChipInstance, ChipModel } from '@/lib/contracts/generated';
import { locate } from '@/features/schematic/net';

function modelFor(config: ChipConfig, path: string, instance: ChipInstance) {
  const id = config.design.overrides[path] ?? instance.ref;
  return config.design.models.find(model => model.id === id);
}

export function modelPaths(c: ChipConfig): { path: string; model: ChipModel }[] {
  const result: { path: string; model: ChipModel }[] = [];
  const visiting = new Set<string>();
  function walk(circuitId: string, prefix: string, ancestry: Set<string>) {
    if (ancestry.has(circuitId) || visiting.has(`${prefix}:${circuitId}`)) return;
    const circuit = c.design.circuits.find(item => item.id === circuitId);
    if (!circuit) return;
    visiting.add(`${prefix}:${circuitId}`);
    const nextAncestry = new Set(ancestry).add(circuitId);
    for (const instance of circuit.instances) {
      const path = prefix ? `${prefix}/${instance.id}` : instance.id;
      const child = c.design.circuits.find(item => item.id === instance.ref);
      if (child) walk(child.id, path, nextAncestry);
      else {
        const model = modelFor(c, path, instance);
        if (model) result.push({ path, model });
      }
    }
    visiting.delete(`${prefix}:${circuitId}`);
  }
  walk(c.design.root, '', new Set());
  return result;
}

export function testWavelengths(c: ChipConfig): number[] {
  const values = c.test.mode === 'sweep' ? [c.test.centerNm, ...c.test.wavelengths] : [c.test.centerNm];
  return [...new Set(values.filter(value => Number.isFinite(value)))].sort((a, b) => a - b);
}

function fail(message: string): never { throw new Error(`模型不兼容：${message}`); }
export const phaseWarning = '受控移相器不可替换为静态提取块';

export function compatibilityIssue(config: ChipConfig, model: ChipModel, old?: ChipModel) {
  if (old?.kind === 'phase' || model.kind === 'phase') return phaseWarning;
  if (model.direction !== 'forward') return '方向必须为 forward';
  if (!model.reference.trim()) return '参考面不能为空';
  if (!model.ports.length || model.ports.some(port => port.mode !== 'TE0')) return '端口必须使用 TE0';
  if (old && (old.ports.length !== model.ports.length || old.ports.some((port, index) => port.id !== model.ports[index].id || port.direction !== model.ports[index].direction || port.mode !== model.ports[index].mode))) return '端口数量、顺序、标识、方向或模式不一致';
  if (old && model.reference !== old.reference) return '参考面不一致';
  const wavelengths = testWavelengths(config);
  if (model.kind === 'extracted') {
    if (model.calibration.verified !== true) return '模型未通过校准';
    const samples = Object.keys(model.samples).map(Number);
    const missing = wavelengths.filter(n => !samples.includes(n));
    if (missing.length) return `模型缺少测试波长采样 ${missing.join('、')} nm`;
  }
  if (wavelengths.some(wavelength => wavelength < model.minNm || wavelength > model.maxNm)) return '测试波长超出模型范围';
}

function validate(config: ChipConfig, path: string, model: ChipModel) {
  const item = modelPaths(config).find(entry => entry.path === path);
  const instance = locate(config.design, path).selected;
  if (!item || !instance) fail(`找不到叶实例 ${path}`);
  const issue = compatibilityIssue(config, model, item.model);
  if (issue) fail(issue);
  for (const key of Object.keys(instance.params)) {
    if (model.kind === 'extracted' || !(key in model.params)) fail(`${path} 实例参数 ${key} 与模型冲突，请先在原理图中移除`);
    if (!Number.isFinite(instance.params[key])) fail(`实例参数 ${key} 无效`);
  }
}

export function replaceModel(c: ChipConfig, path: string, model: ChipModel | undefined, all: boolean): ChipConfig {
  const entries = modelPaths(c);
  const current = entries.find(entry => entry.path === path);
  if (!current) throw new Error(`找不到叶实例 ${path}`);
  const paths = all ? entries.filter(entry => entry.model.id === current.model.id).map(entry => entry.path) : [path];
  const next = model ? { ...model, ports: model.ports.map(port => ({ ...port })), params: { ...model.params }, samples: { ...model.samples }, calibration: { ...model.calibration } } : undefined;
  if (next) paths.forEach(item => validate(c, item, next));
  const overrides = { ...c.design.overrides };
  if (model) paths.forEach(item => { overrides[item] = model.id; });
  else paths.forEach(item => { delete overrides[item]; });
  const snapshots = [...c.design.models];
  if (model) {
    const index = snapshots.findIndex(item => item.id === model.id);
    if (index < 0) snapshots.push(structuredClone(model));
    else if (JSON.stringify(snapshots[index]) !== JSON.stringify(model)) fail('模型标识与已保存快照冲突');
  }
  const referenced = new Set([...Object.values(overrides), ...c.design.circuits.flatMap(block=>block.instances.map(i=>i.ref))]);
  const models = snapshots.filter(item=>item.id!==current.model.id || !item.calibration.source || referenced.has(item.id));
  return { ...c, design: { ...c.design, models, overrides } };
}
