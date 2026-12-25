import { z } from 'zod';
import { chips, type Estimate } from '@/lib/api/chip';
import { chipConfig } from '@/lib/contracts/chip';
import type { ChipConfig, ChipRun } from '@/lib/contracts/generated';
import type { AgentMode } from './project';

export const chipPrompt = z.strictObject({
  requirement: z.string().trim().min(1).max(2000),
  name: z.string().max(128), revision: z.string().max(512), selection: z.string().max(2048),
});
export const chipIntent = z.strictObject({
  target: z.array(z.int()).length(4),
  centerNm: z.number().optional(), maxLossDb: z.number().optional(), maxXtDb: z.number().optional(),
}).superRefine(({ target }, ctx) => {
  target.forEach((port, index) => {
    const first = target.indexOf(port);
    const message = port < 1 || port > 4 ? `IN${index + 1} 的出口须在 1–4 之间`
      : first !== index ? `IN${first + 1} 与 IN${index + 1} 重复使用 OUT${port}` : '';
    if (message) ctx.addIssue({ code: 'custom', path: ['target', index], message });
  });
});
export const chipProjectSchema=z.strictObject({
  chip:z.literal('chip-v1'), projectId:z.string(), name:z.string(), revision:z.string(), selection:z.string(),
  rules:z.object({maxLossDb:z.number(),maxXtDb:z.number()}),
  selectedModel:z.object({id:z.string(),version:z.string(),deviceProjectId:z.string().optional()}).optional(),
  configVersion:z.int().nonnegative(), available:z.boolean(),
  target:z.array(z.int()), centerNm:z.number(), modelIds:z.array(z.string()),
  task:z.object({id:z.string().optional(),status:z.string(),iteration:z.int(),total:z.int()}),
  report:z.array(z.string()),
});
export type ChipProject=z.infer<typeof chipProjectSchema>;
export const configureChipSchema=chipIntent.safeExtend({requirement:chipPrompt.shape.requirement});
export const chipActions = {
  configure_chip: configureChipSchema,
  update_chip: z.strictObject({target:chipIntent.shape.target.optional(),centerNm:z.number().optional(),maxLossDb:z.number().optional(),maxXtDb:z.number().optional()}).refine(value=>Object.keys(value).length>0,'请指定要修改的参数'),
  replace_model: z.strictObject({id:z.string().min(1),version:z.string().min(1)}),
  inspect_chip: z.strictObject({}),
  run_chip: z.strictObject({}),
};

export function updateChip(config:ChipConfig, patch:z.infer<typeof chipActions.update_chip>) {
  const {target,centerNm,maxLossDb,maxXtDb}=patch;
  if(target && (config.control.target.length!==4 || config.test.mode==='single')) throw new Error('请先选择四路交换测试集。');
  if(target) chipIntent.parse({target});
  return chipConfig.parse({...config,
    control:target ? {...config.control,target} : config.control,
    test:{...config.test,centerNm:centerNm??config.test.centerNm},
    rules:{...config.rules,maxLossDb:maxLossDb??config.rules.maxLossDb,maxXtDb:maxXtDb??config.rules.maxXtDb},
  });
}
type Intent = z.infer<typeof chipIntent>;
export type ChipPrompt = z.infer<typeof chipPrompt>;
export type Proposal = { candidate: ChipConfig; issues: Estimate['issues']; base: string; mode: AgentMode };

export function parseLocal(requirement: string): Intent {
  const text = requirement.normalize('NFKC').replaceAll('−', '-').replace(/[一二三四]/g, n => String('一二三四'.indexOf(n) + 1));
  const pairs = [...text.matchAll(/(?:IN|输入端?|入口)\s*(\d+)\s*(?:->|→|送到|到|接至|接|至|对应)\s*(?:OUT|输出端?|出口)?\s*(\d+)/gi)];
  let target: number[];
  if (pairs.length) {
    const routes = new Map(pairs.map(([, input, output]) => [Number(input), Number(output)]));
    if (pairs.length !== 4 || routes.size !== 4 || [1,2,3,4].some(i => !routes.has(i))) {
      throw new Error('请分别指定 IN1–IN4，每个输入只能出现一次。');
    }
    target = [1,2,3,4].map(i => routes.get(i)!);
  } else {
    const routes = text.replace(/-?\d+(?:\.\d+)?\s*(?:nm|纳米|dB)/gi, '#');
    const lists = [...routes.matchAll(/(?:OUT\s*)?\d+(?:(?:\s*[,、;/]\s*|\s+)(?:OUT\s*)?\d+){3,}/gi)];
    if (lists.length !== 1 || (lists[0][0].match(/\d+/g) ?? []).length !== 4) {
      throw new Error('请按 IN1–IN4 给出四个出口，例如「把四路光依次送到出口 3、1、4、2」。');
    }
    target = lists[0][0].match(/\d+/g)!.map(Number);
  }
  const spec: Intent = { target };
  const nm = text.match(/(\d+(?:\.\d+)?)\s*(?:nm|纳米)/i);
  const loss = text.match(/(?:插损|损耗)\s*(?:上限|不超过|≤|<=|为|=)?\s*(-?\d+(?:\.\d+)?)\s*dB/i);
  const xt = text.match(/串扰\s*(?:上限|不超过|≤|<=|为|=)?\s*(-?\d+(?:\.\d+)?)\s*dB/i);
  if (nm) spec.centerNm = Number(nm[1]);
  if (loss) spec.maxLossDb = Number(loss[1]);
  if (xt) spec.maxXtDb = Number(xt[1]);
  const parsed = chipIntent.safeParse(spec);
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  return parsed.data;
}

async function requestModel(prompt: ChipPrompt, signal: AbortSignal) {
  const response = await fetch('/api/ai/chip', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(prompt), signal,
  });
  if (!response.ok) throw new Error(await response.text() || '模型请求失败。');
  return chipIntent.parse(await response.json());
}

export async function proposeChip(prompt: ChipPrompt, model: boolean, signal: AbortSignal) {
  const intent = model ? await requestModel(prompt, signal) : parseLocal(prompt.requirement);
  return buildCandidate(prompt, intent, signal);
}

export async function buildCandidate(prompt:ChipPrompt,intent:Intent,signal:AbortSignal){
  signal.throwIfAborted();
  const template = await chips.template('benes');
  signal.throwIfAborted();
  const centerNm = intent.centerNm ?? template.test.centerNm;
  const maxLossDb = intent.maxLossDb ?? template.rules.maxLossDb;
  const maxXtDb = intent.maxXtDb ?? template.rules.maxXtDb;
  const assumptions = [...template.assumptions, '理想前向 TE₀，忽略反射与片外耦合，逐路单独激励。'];
  if (intent.centerNm === undefined) assumptions.push(`默认中心波长 ${centerNm} nm`);
  if (intent.maxLossDb === undefined) assumptions.push(`默认片上插损 ≤ ${maxLossDb} dB`);
  if (intent.maxXtDb === undefined) assumptions.push(`默认串扰 ≤ ${maxXtDb} dB`);
  const candidate = chipConfig.parse({
    ...template, name: prompt.name, requirement: prompt.requirement, assumptions,
    control: { ...template.control, target: intent.target, word: '', table: {}, phases: {} },
    test: { ...template.test, mode: 'route', centerNm }, rules: { ...template.rules, maxLossDb, maxXtDb },
  });
  const { issues } = await chips.inspect(candidate, signal);
  return { candidate, issues };
}

export function canApply(proposal: Proposal, base: string, mode: AgentMode, authorized: boolean) {
  return proposal.base === base && proposal.mode === mode && !proposal.issues.length &&
    (mode === 'review' || (mode === 'auto' && authorized));
}

const worst = z.object({
  inputId: z.string(), word: z.string(), target: z.array(z.int()), wavelengthNm: z.number(),
  lossDb: z.number().nullable(), xtDb: z.number().nullable(), state: z.string().optional(),
});
export function explainChip(run: ChipRun) {
  return (['worstXt', 'worstLoss'] as const).map(key => {
    const label = key === 'worstXt' ? '最差串扰' : '最大插损';
    const row = worst.safeParse(run.result[key]);
    if (!row.success) return `${label}暂无记录`;
    const { inputId, word, target, wavelengthNm, lossDb, xtDb, state } = row.data;
    const xt = state === 'zero-leakage' ? '−∞ dB（零泄漏）' : xtDb === null ? '无定义' : `${xtDb} dB`;
    const loss = lossDb === null ? '无定义' : `${lossDb} dB`;
    return `${label} · ${inputId} · ${wavelengthNm} nm · 排列 [${target.join(', ')}] · 控制字 ${word || '未记录'} · 插损 ${loss} · 串扰 ${xt}${state === 'zero-target' ? '（目标功率为零，失败）' : ''}`;
  });
}
