import { z } from "zod";
import { caseSchema, deviceFields, deviceSchema, modeLabels, validChannel } from "@/lib/contracts/device";
import type { CaseMetrics, DeviceConfig, DeviceResult } from "@/lib/contracts/generated";
import { templates, templateConfig, type TemplateId } from "@/lib/device-templates";

const fields = deviceFields.omit({ initialMask: true, topologyMask: true });
// 局部更新时，省略的键必须保留原值。Zod 的 partial 仍会填入 default。
const f = fields.shape;
const patch = z.strictObject({
  ...f, material: f.material.removeDefault(), thicknessNm: f.thicknessNm.removeDefault(), minFeatureNm: f.minFeatureNm.removeDefault(),
  guides: f.guides.removeDefault(), objectives: f.objectives.removeDefault(), variables: f.variables.removeDefault(),
  densityLower: f.densityLower.removeDefault(), densityUpper: f.densityUpper.removeDefault(), seed: f.seed.removeDefault(),
  iterations: f.iterations.removeDefault(), learningRate: f.learningRate.removeDefault(),
}).partial();
export const deviceActions = {
  configure_device: z.strictObject({ template: z.enum(Object.keys(templates) as TemplateId[]).optional(), changes: patch }),
  solve_device: z.strictObject({}),
  test_device: caseSchema,
  inspect_case: z.strictObject({ id: z.string() }),
  extract_model: z.strictObject({}),
  cancel_optimization: z.strictObject({}),
};
const metrics = z.object({ id: z.string(), wavelength: z.number(), normalization: z.enum(["single", "incident"]), total: z.number(),
  outputs: z.array(z.object({ port: z.string(), mode: z.string(), power: z.number() })) });
export const deviceProjectSchema = z.strictObject({
  device: z.literal("photonic-v1"), mode: z.enum(["design", "test"]), available: z.boolean(),
  projectId:z.string().optional(), revision:z.int().optional(), canExtract:z.boolean().optional(),
  origin:z.object({projectId:z.string(),revision:z.int().optional(),selection:z.string()}).optional(),
  configVersion: z.int(), config: fields.nullable(), masks: z.array(z.string()), errors: z.record(z.string(),z.string()),
  task: z.object({ id: z.string().optional(), status: z.string(), iteration: z.int(), total: z.int() }),
  result: z.object({ version: z.string(), source: z.enum(["live", "precomputed"]), configVersion: z.int(), config: fields,
    initialLoss: z.number(), loss: z.number(), valuesNm: z.array(z.number()), cases: z.array(metrics),
    goals: z.array(z.object({ id: z.string(), measured: z.array(z.number()), met: z.boolean() })),
  }).nullable(), testPending: z.boolean(), testDraft: caseSchema.nullable(), test: metrics.nullable(),
});
export type DeviceProject = z.infer<typeof deviceProjectSchema>;
export function compactCase({ id, wavelength, normalization, outputs, total }: CaseMetrics) {
  return { id, wavelength, normalization, outputs, total };
}
export function compactResult(result: DeviceResult) {
  const point = result.curve.at(-1)!;
  return { version: result.structure.version, source: result.source, configVersion: result.configVersion,
    config: fields.parse(withoutMasks(result.config)), initialLoss: result.curve[0].loss, loss: point.loss,
    valuesNm: point.valuesNm, cases: result.cases.map(compactCase),
    goals: point.terms.map(t => ({ id: t.objective.id, measured: t.measured, met: t.met })) };
}
export function withoutMasks<T extends DeviceConfig>(config: T) {
  const copy = { ...config };
  delete copy.initialMask;
  delete copy.topologyMask;
  return copy;
}
const names: Record<keyof z.infer<typeof fields>, string> = {
  name: "名称", mode: "求解模式", material: "材料", thicknessNm: "厚度 nm", widthUm: "宽度 μm", heightUm: "高度 μm",
  gridNm: "网格 nm", minFeatureNm: "最小特征 nm", ports: "端口", cases: "工况", objectives: "目标", guides: "波导", variables: "变量",
  densityLower: "密度下界", densityUpper: "密度上界", seed: "随机种子", iterations: "迭代次数", learningRate: "学习率",
};
export function swapRouterOutputs(config: DeviceProject['config']) {
  const outputs = config?.ports.filter(port=>port.side==='right') ?? [];
  if (!config || outputs.length!==2 || !config.cases.some(c=>c.wavelength===1310) || !config.cases.some(c=>c.wavelength===1550)) {
    throw new Error('请先选择双波长路由器草稿。');
  }
  return config.objectives.map(goal=>({...goal, outputs:goal.outputs.map(channel=>({
    ...channel,port:channel.port===outputs[0].id?outputs[1].id:outputs[0].id,
  }))}));
}

export function prepareDeviceAction(name: string, input: unknown, p: DeviceProject) {
  if (name === "cancel_optimization") {
    deviceActions.cancel_optimization.parse(input);
    if (!p.task.id || !["queued", "running"].includes(p.task.status)) throw new Error("没有可取消的任务。");
    return { name: name as typeof name, title: "取消器件计算", taskId: p.task.id };
  }
  if (p.testPending || !["idle","complete","failed","cancelled"].includes(p.task.status)) throw new Error("请等待当前计算结束。");
  if (name === "inspect_case") {
    const { id } = deviceActions.inspect_case.parse(input);
    if (!p.result?.cases.some(c => c.id === id)) throw new Error("没有该工况的结果。");
    return { name: name as typeof name, id, title: `查看 ${id} 光场` };
  }
  if (name === "test_device") {
    const conditions = caseSchema.parse(input);
    if (!p.available || !p.result || conditions.inputs.some(i => !validChannel(p.result!.config.ports, i, "left"))) throw new Error("请检查固定结构、输入通道和服务连接。");
    return { name: name as typeof name, conditions, title: `固定结构复测 · ${conditions.wavelength} nm` };
  }
  if (p.mode === "test") throw new Error("请先从固定结构复测切回器件设计。");
  if (name === 'extract_model') {
    deviceActions.extract_model.parse(input);
    if (!p.canExtract || !p.result) throw new Error('请先求解并保存兼容的双输入双输出器件。');
    return {name, title:'打开模型提取，手动核对端口与校准结果'} as const;
  }
  if (name === "configure_device") {
    const { template, changes: updates } = deviceActions.configure_device.parse(input);
    if (!template && !p.config) throw new Error("请先修正草稿或选择新模板。");
    const next = deviceSchema.parse({ ...(template ? templateConfig(template) : p.config), ...updates });
    const changes = (Object.keys(names) as (keyof typeof names)[]).flatMap(key => {
      const before = JSON.stringify(p.config?.[key]) ?? "—", after = JSON.stringify(next[key]);
      return before === after ? [] : [{ label: names[key], before, after }];
    });
    if (template && p.masks.length) changes.push({ label: "掩膜", before: p.masks.join("、"), after: "清除" });
    if (!changes.length) throw new Error("配置没有变化。");
    return { name: name as typeof name, next, changes, replace: !!template, gridSpecified: updates.gridNm !== undefined,
      blank: template === "new", title: `${template ? "新建" : "修改"} ${next.name} · ${next.variables.length} 个几何变量 · ${next.objectives.length} 项目标` };
  }
  if (name !== "solve_device") throw new Error("未授权的器件工具。");
  deviceActions.solve_device.parse(input);
  if (!p.available || !p.config || Object.keys(p.errors).length) throw new Error("请检查器件参数与服务连接。");
  return { name: name as typeof name, title: `${modeLabels[p.config.mode]} · 配置 #${p.configVersion} · ${p.config.cases.length} 个工况 · ${p.config.iterations} 次迭代` };
}
