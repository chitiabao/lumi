import { z } from "zod";
import { constraints, type Channel, type DeviceConfig, type Port } from "./generated";

// 与引擎的 Python round 一致，半格时取最近的偶数。
export function gridCells(n: number) {
  return n % 2 === 0.5 ? Math.floor(n) : Math.round(n);
}
const rules = constraints.DeviceConfig;
function bounded({ min, max, integer }: { min: number; max: number; integer: boolean }) {
  return (integer ? z.int() : z.number()).min(min, `最小值为 ${min}`).max(max, `最大值为 ${max}`);
}
const id = z.string().min(1).max(64).regex(/^[\p{L}\p{N}_-]+$/u, "标识仅允许字母、数字、汉字、下划线和短横线");
const positive = z.number().positive("须大于 0");
const mode = z.enum(constraints.Port.modes);
const channel = z.strictObject({ port: id, mode });
const dimensions = { centerNm: positive, widthNm: positive };
const distinct = (keys: string[]) => new Set(keys).size === keys.length;
const channelsUnique = (items: Channel[]) => distinct(items.map(c => `${c.port}.${c.mode}`));
export const portSchema = z.strictObject({
  id, side: z.enum(constraints.Port.side), ...dimensions, modes: z.array(mode).min(1).max(2).refine(distinct, "端口模式重复"),
});
export const guideSchema = z.strictObject({
  id, start: id, end: id, points: z.array(z.strictObject({ xNm: positive, ...dimensions })).max(128),
});
export const caseSchema = z.strictObject({
  id, wavelength: bounded(constraints.OperatingCase.wavelength),
  inputs: z.array(channel.extend({ amplitude: bounded(constraints.Excitation.amplitude), phaseDeg: bounded(constraints.Excitation.phaseDeg) })).min(1).refine(channelsUnique, "输入通道重复"),
  normalization: z.enum(constraints.OperatingCase.normalization).default("incident"),
});
export const objectiveSchema = z.strictObject({
  id, case: id, kind: z.enum(constraints.Objective.kind), outputs: z.array(channel).min(1).refine(channelsUnique, "输出通道重复"),
  weight: positive.default(1), target: z.number().nonnegative().optional(), ratios: z.array(bounded(constraints.Objective.ratios)).optional(),
  tolerance: z.number().nonnegative().default(0), threshold: positive.optional(),
}).superRefine((o, ctx) => {
  if (o.kind === "ratio") {
    if (o.target !== undefined || !o.ratios || o.outputs.length < 2 || o.outputs.length !== o.ratios.length || Math.abs(o.ratios.reduce((a,b) => a+b,0) - 1) > 1e-9)
      ctx.addIssue({ code: "custom", message: "分光比需对应至少两个通道，合计为 100%" });
  } else if (o.target === undefined || o.ratios) ctx.addIssue({ code: "custom", message: "功率目标需指定目标值" });
  if (o.threshold !== undefined && !["min", "max"].includes(o.kind)) ctx.addIssue({ code: "custom", message: "仅上下限目标可设判决阈值" });
});
export const maskSchema = z.strictObject({
  columns: z.int().positive(), rows: z.int().positive(), values: z.array(bounded(constraints.Mask.values)),
}).refine(m => m.values.length === m.columns * m.rows, "掩膜尺寸不匹配");
const variable = z.strictObject({ guide: id, point: z.int().nonnegative(), parameter: z.enum(["widthNm", "centerNm"]), lower: positive, upper: positive, unit: z.literal("nm") });
export const deviceFields = z.strictObject({
  name: z.string().max(128).regex(/\S/, "请填写器件名称"), mode: z.enum(rules.mode),
  material: z.enum(rules.material).default("SOI"), thicknessNm: bounded(rules.thicknessNm).default(220),
  widthUm: bounded(rules.widthUm), heightUm: bounded(rules.heightUm), gridNm: bounded(rules.gridNm),
  minFeatureNm: bounded(rules.minFeatureNm).default(100), ports: z.array(portSchema).min(2).max(64),
  cases: z.array(caseSchema).min(1).max(64), objectives: z.array(objectiveSchema).max(256).default([]),
  guides: z.array(guideSchema).max(64).default([]), variables: z.array(variable).default([]),
  initialMask: maskSchema.optional(), topologyMask: maskSchema.optional(),
  densityLower: bounded(rules.densityLower).default(0), densityUpper: bounded(rules.densityUpper).default(1),
  seed: bounded(rules.seed).default(42), iterations: bounded(rules.iterations).default(0), learningRate: positive.max(1).default(0.025),
});

export function validChannel(ports: Port[], ch: Channel, side: Port["side"]) {
  return ports.some(p => p.id === ch.port && p.side === side && p.modes.includes(ch.mode));
}
export const deviceSchema = deviceFields.superRefine((d, ctx) => {
  function issue(key: keyof DeviceConfig, message: string) { ctx.addIssue({ code: "custom", path: [key], message }); }
  for (const key of ["ports", "guides", "cases", "objectives"] as const) {
    if (!distinct(d[key].map(v => v.id))) issue(key, "标识不能重复");
  }
  if ((d.mode === "forward") !== (d.iterations === 0)) issue("iterations", "正向仿真迭代为 0，优化至少迭代一次");
  if (d.mode !== "forward" && !d.cases.some(c => c.inputs.some(i => i.amplitude > 0) && d.objectives.some(o => o.case === c.id)))
    issue("objectives", "优化需要至少一个有输入功率的工况和对应目标");
  if (d.minFeatureNm < d.gridNm) issue("minFeatureNm", "最小特征不能小于网格间距");
  if (d.densityLower >= d.densityUpper) issue("densityLower", "密度下界必须小于上界");
  if (["geometry", "joint"].includes(d.mode) !== !!d.variables.length) issue("variables", "仅几何和联合优化需要在波导中勾选至少一个变量");
  if (d.topologyMask && (!["topology", "joint"].includes(d.mode) || d.topologyMask.values.some(n => n !== 0 && n !== 1)))
    issue("topologyMask", "自由区域须为二值掩膜，且仅适用于拓扑和联合优化");
  const nx = gridCells(d.widthUm * 1000 / d.gridNm), ny = gridCells(d.heightUm * 1000 / d.gridNm);
  for (const key of ["topologyMask", "initialMask"] as const) {
    const mask = d[key];
    if (mask && (mask.columns !== nx || mask.rows !== ny)) issue(key, "掩膜尺寸须与设计区网格一致");
  }
  if (new Set(d.ports.map(p => p.side)).size !== 2) issue("ports", "需同时具备左侧输入和右侧输出");
  d.ports.forEach((p, i) => {
    if (p.widthNm < 4*d.gridNm) issue("ports", `${p.id} 宽度至少为 ${4*d.gridNm} nm`);
    if (p.centerNm - p.widthNm/2 < d.gridNm || p.centerNm + p.widthNm/2 > Math.min(ny*d.gridNm, d.heightUm*1000) - d.gridNm)
      issue("ports", `${p.id} 距上下边界至少一个网格`);
    if (d.ports.slice(0,i).some(q => p.side === q.side && Math.abs(p.centerNm-q.centerNm) < (p.widthNm+q.widthNm)/2 + 2*d.gridNm - 1e-9))
      issue("ports", `${p.id} 与同侧端口须间隔至少两个网格`);
  });
  for (const c of d.cases) if (!c.inputs.every(i => validChannel(d.ports, i, "left"))) issue("cases", `${c.id} 引用了无效的输入端口或模式`);
  for (const o of d.objectives) {
    if (!d.cases.some(c => c.id === o.case)) issue("objectives", `${o.id} 工况不存在`);
    if (!o.outputs.every(out => validChannel(d.ports, out, "right"))) issue("objectives", `${o.id} 引用了无效的输出端口或模式`);
  }
  if (!distinct(d.variables.map(v => `${v.guide}.${v.point}.${v.parameter}`))) issue("variables", "不能重复选择同一个变量");
  for (const v of d.variables) {
    const point = d.guides.find(g => g.id === v.guide)?.points[v.point];
    if (!point || v.lower >= v.upper || point[v.parameter] < v.lower || point[v.parameter] > v.upper)
      issue("variables", `${v.guide} · 点 ${v.point+1} 请检查引用、上下界和初值`);
  }
  for (const g of d.guides) {
    if (!d.ports.some(p => p.id === g.start && p.side === "left") || !d.ports.some(p => p.id === g.end && p.side === "right")) issue("guides", `${g.id} 必须连接左、右端口`);
    g.points.forEach((p,i) => {
      const vars = d.variables.filter(v => v.guide === g.id && v.point === i);
      const w = vars.find(v => v.parameter === "widthNm"), y = vars.find(v => v.parameter === "centerNm");
      const half = (w?.upper ?? p.widthNm)/2;
      if (p.xNm < (g.points[i-1]?.xNm ?? 0)+d.gridNm || p.xNm > (nx-1)*d.gridNm) issue("guides", `${g.id} 控制点从左到右至少间隔一个网格`);
      if ((w?.lower ?? p.widthNm) < d.minFeatureNm || (y?.lower ?? p.centerNm) < half || (y?.upper ?? p.centerNm)+half > ny*d.gridNm)
        issue("guides", `${g.id} · 点 ${i+1} 宽度不足或允许范围超出设计区`);
    });
  }
});
export const modeLabels = { forward: "正向仿真", topology: "拓扑优化", geometry: "几何优化", joint: "联合优化" };
export const percent = (value: number) => `${(value * 100).toFixed(2)}%`;
