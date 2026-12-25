import type { ChipConfig, ChipModel, ChipPort, Circuit, DeviceConfig } from '@/lib/contracts/generated';

function ports(count: number): ChipPort[] {
  return (['in', 'out'] as const).flatMap(direction => Array.from({ length: count }, (_, i) => ({
    id: direction.toUpperCase() + (i + 1), direction, mode: 'TE0' as const,
  })));
}

function model(kind: ChipModel['kind'], params: ChipModel['params']): ChipModel {
  return { id: kind, version: '1', kind, ports: ports(kind === 'coupler' ? 2 : 1), params: { ...params, lossDb: 0 },
    minNm: 1200, maxNm: 1700, reference: 'facet', direction: 'forward', reflection: 'neglected',
    units: 'nm,um,rad,dB', samples: {}, calibration: {} };
}

const models = [model('coupler', { ratio: .5 }), model('phase', { phaseRad: 0 }), model('waveguide', { neff: 2.4, lengthUm: 0 })];
const link = (source: string, target: string) => ({ id: `l_${source.replace('.', '_')}`, source, target, neff: 2.4, lengthUm: 0, lossDb: 0 });
const mzi: Circuit = {
  id: 'mzi', ports: ports(2),
  instances: [['c1', 'coupler'], ['p', 'phase'], ['w', 'waveguide'], ['c2', 'coupler']].map(([id, ref]) => ({ id, ref, name: '', params: {} })),
  links: [link('c1.OUT1', 'p.IN1'), link('c1.OUT2', 'w.IN1'), link('p.OUT1', 'c2.IN1'), link('w.OUT1', 'c2.IN2')],
  bindings: { IN1: 'c1.IN1', IN2: 'c1.IN2', OUT1: 'c2.OUT1', OUT2: 'c2.OUT2' },
};

// 每一级给出参与干涉的第一条通道，其余通道直接接入下一级。
function network(name: string, count: number, stages: number[][], angles: number[], centerNm = 1550): ChipConfig {
  const top: Circuit = { id: 'top', ports: ports(count), instances: [], links: [], bindings: {} };
  const lanes = Array.from({ length: count }, (_, i) => `IN${i + 1}`);
  const schematic: Record<string, { x: number; y: number }> = {};
  const phases: Record<string, number> = {};
  stages.forEach((stage, col) => stage.forEach(lane => {
    const n = top.instances.length + 1, id = `a${n}`;
    top.instances.push({ id, ref: 'mzi', name: `MZI ${n}`, params: {} });
    schematic[id] = { x: col * 224, y: lane * 65 };
    phases[`${id}/p`] = angles[n - 1] * Math.PI;
    for (const k of [0, 1]) {
      const source = lanes[lane + k], target = `${id}.IN${k + 1}`;
      if (source.startsWith('IN')) top.bindings[source] = target;
      else top.links.push(link(source, target));
      lanes[lane + k] = `${id}.OUT${k + 1}`;
    }
  }));
  lanes.forEach((pin, i) => { top.bindings[`OUT${i + 1}`] = pin; });
  const single = top.instances.length === 1;
  return {
    format: 'chip-v1', name, requirement: '', assumptions: ['TE₀ 单模前馈，忽略反射', '理想紧凑模型，未校准色散'],
    design: { root: single ? 'mzi' : 'top', models, circuits: single ? [mzi] : [top, mzi], switches: [], overrides: {}, layout: {} },
    control: { target: [], word: '', phases: single ? { p: phases['a1/p'] } : phases, table: {} },
    test: { mode: 'single', centerNm, power: 1, inputs: { IN1: { re: 1, im: 0 } }, wavelengths: [centerNm] },
    rules: { maxLossDb: 3, maxXtDb: -20, boundary: 'on-chip' }, view: single ? {} : { schematic }, evidence: [],
  };
}

function device(name: string, inputs: number[], outputs: number[], paths: number[][], wavelength: number): DeviceConfig {
  const guides = paths.map((centers, i) => ({
    id: `g${i + 1}`, start: `IN${i % inputs.length + 1}`, end: `OUT${i % outputs.length + 1}`,
    points: centers.map((centerNm, j) => ({ xNm: (j + 1) * 8000 / (centers.length + 1), centerNm, widthNm: 400 })),
  }));
  const channels = outputs.map((_, i) => ({ port: `OUT${i + 1}`, mode: 'TE0' as const }));
  const cases = inputs.map((_, i) => ({ id: `test${i + 1}`, wavelength,
    inputs: [{ port: `IN${i + 1}`, mode: 'TE0' as const, amplitude: 1, phaseDeg: 0 }] }));
  return {
    name, mode: 'geometry', widthUm: 8, heightUm: 4, gridNm: 80, iterations: 16, minFeatureNm: 160,
    ports: [...inputs.map((centerNm, i) => ({ id: `IN${i + 1}`, side: 'left' as const, centerNm, widthNm: 400, modes: ['TE0' as const] })),
      ...outputs.map((centerNm, i) => ({ id: `OUT${i + 1}`, side: 'right' as const, centerNm, widthNm: 400, modes: ['TE0' as const] }))],
    cases, guides, variables: guides.map(g => ({ guide: g.id, point: Math.floor(g.points.length / 2), parameter: 'widthNm', lower: 320, upper: 560, unit: 'nm' })),
    objectives: cases.map(c => ({ id: `through_${c.id}`, case: c.id, kind: 'min', outputs: channels, target: .8 })),
  };
}

const tree = device('1×4 树形分光器', [2000], [3440, 2480, 1520, 560], [
  [2000, 2800, 2800, 3440], [2000, 2800, 2800, 2480], [2000, 1200, 1200, 1520], [2000, 1200, 1200, 560],
], 1550);
tree.objectives!.push({ id: 'equal', case: 'test1', kind: 'ratio', outputs: tree.objectives![0].outputs, ratios: [.25, .25, .25, .25], tolerance: .03 });
const cross = device('双通道交叉波导', [3060, 940], [940, 3060], [[3060, 940], [940, 3060]], 1310);
cross.objectives!.forEach((o, i) => { o.outputs = [o.outputs[i]]; });

const benes = network('4×4 可重构光交换芯片', 4, [[0, 2], [0, 2], [0, 2]], [0, 0, 0, 0, 0, 0]);
const switches = benes.design.circuits[0];
// Beneš 网络的两级互连均交换中间两条通道。
for (const first of [1, 3]) {
  const a = switches.links.find(l => l.source === `a${first}.OUT2`)!;
  const b = switches.links.find(l => l.source === `a${first + 1}.OUT1`)!;
  [a.target, b.target] = [b.target, a.target];
}
benes.design.switches = Object.keys(benes.control.phases);
benes.control.phases = {};
benes.control.target = [3, 1, 4, 2];
benes.test = { ...benes.test, mode: 'route', inputs: {}, wavelengths: Array.from({ length: 21 }, (_, i) => 1540 + i) };

export const drafts = [
  { id: 'mesh', stage: '待调相', tone: 'violet', config: network('4×4 可编程干涉矩阵', 4, [[0, 2], [1], [0, 2], [1]], [.25, .5, .12, .75, .5, 0]) },
  { id: 'tree', stage: '待优化分光比', tone: 'cyan', config: tree },
  { id: 'arms', stage: '待验证相位', tone: 'amber', config: network('MZI 双臂干涉仪', 2, [[0]], [.33], 1310) },
  { id: 'coupler', stage: '待优化耦合段', tone: 'rose', config: device('2×2 定向耦合器', [3100, 900], [3100, 900], [[3100, 2310, 2310, 3100], [900, 1690, 1690, 900]], 1550) },
  { id: 'cascade', stage: '待校准相位', tone: 'mint', config: network('三级级联光开关', 2, [[0], [0], [0]], [1, .6, .25]) },
  { id: 'cross', stage: '待优化透射率', tone: 'blue', config: cross },
  { id: 'tritter', stage: '待调相', tone: 'rose', config: network('3×3 三角干涉网络', 3, [[0], [1], [0]], [.5, .75, .2], 1310) },
  { id: 'merge', stage: '待优化合束段', tone: 'amber', config: device('三路波导合束器', [3240, 2000, 760], [2000], [[3240, 2640, 2000], [2000, 2000, 2000], [760, 1360, 2000]], 1550) },
];

export const featured = [
  { id: 'benes', tone: 'violet', config: benes, description: '通过 6 个 MZI 开关重构四路光信号，验证 24 种路由排列。' },
  { ...drafts[1], description: '调节分支波导的宽度，让四个输出端口各分得 25% 的光功率。' },
  { ...drafts[2], description: '调节两臂之间的相位差，观察光功率在两个出口之间切换。' },
];

export function findDraft(id: string) {
  if (id === 'draft-benes') return benes;
  return drafts.find(d => `draft-${d.id}` === id)?.config;
}
