import { z } from 'zod';
import { request } from '@/lib/api/live';
import { chips } from '@/lib/api/chip';
import { chipConfig } from '@/lib/contracts/chip';
import { deviceSchema, portSchema, caseSchema, objectiveSchema } from '@/lib/contracts/device';
import type { ChipConfig, DeviceConfig, TemplateMeta } from '@/lib/contracts/generated';
import { canSolve, checkDevice, riskLabel } from '@/features/device/estimate';

const label = z.string().min(1);
export const metaSchema = z.object({
  id: label, kind: z.enum(['chip', 'circuit', 'device']), category: label, name: label, summary: label, description: label,
  study: label, estimateHint: label, assumptions: z.array(label), limits: z.array(label),
  preview: z.object({ports: z.array(z.object({id: label, side: z.enum(['left','right']), centerNm: z.number()})), nodes: z.array(label)}),
  defaults: z.record(z.string(), z.union([z.string(),z.number()])),
  ports: z.union([z.array(portSchema),z.array(z.object({id:label,direction:z.enum(['in','out']),mode:z.enum(['TE0','TE1'])}))]),
  cases: z.union([z.array(caseSchema),z.array(z.object({mode:z.enum(['single','route','all','sweep']),centerNm:z.number(),wavelengths:z.array(z.number()),power:z.number(),inputs:z.record(z.string(),z.object({re:z.number(),im:z.number()}))}))]),
  objectives: z.union([z.array(objectiveSchema),z.array(z.object({maxLossDb:z.number(),maxXtDb:z.number(),boundary:z.literal('on-chip')}))]),
  nextSteps: z.array(z.object({label, target:z.enum(['project','simulation','setup','ports','guides','cases','goals','run','results'])})).min(1), example: label.optional(),
}) satisfies z.ZodType<TemplateMeta>;
export type Meta = z.infer<typeof metaSchema>;
export type Config = ChipConfig | DeviceConfig;
export const catalog = (signal: AbortSignal) => request('/api/templates', z.array(metaSchema), signal);
export async function detail(id: string, signal: AbortSignal) {
  const {meta, config} = await request(`/api/templates/${encodeURIComponent(id)}`, z.object({meta: metaSchema, config: z.unknown()}), signal);
  if (meta.id !== id) throw new Error('模板标识不一致');
  return {meta, config: meta.kind === 'device' ? deviceSchema.parse(config) : chipConfig.parse(config)};
}
export async function inspect(config: Config, signal: AbortSignal) {
  const result = ('design' in config ? chipConfig : deviceSchema).safeParse(config);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(`${issue.path.join('.')} · ${issue.message}`);
  }
  if ('design' in config) {
    if (!config.name.trim()) throw new Error('请填写芯片名称');
    if (config.design.switches.length && config.test.mode !== 'single' && [...config.control.target].sort().join() !== '1,2,3,4') throw new Error('目标出口须为 1 到 4 的不重复排列');
    const e = await chips.inspect(config, signal);
    if (e.issues.length && config.design.circuits.find(c => c.id === config.design.root)?.instances.length) throw new Error(e.issues.map(i => `${i.path} ${i.field} · ${i.message}，${i.action}`).join('；'));
    return e.issues.length ? '空白网表 · 创建后请添加实例并连接端口再运行' : `${e.instances} 实例 · ${e.samples} 采样点 · ${e.records} 条记录`;
  }
  const e = await checkDevice(config, config.gridNm, 1, signal);
  if (!canSolve(e)) throw new Error([riskLabel(e), ...Object.values(e.errors), ...e.decision?.reasons ?? []].join(' · '));
  return `${riskLabel(e)} · ${e.size?.fullColumns} × ${e.size?.fullRows} 网格 · ${config.iterations || 0} 次迭代`;
}
