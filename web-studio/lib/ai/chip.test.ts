import { afterEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/ai/chip/route';
import { POST as chat } from '@/app/api/ai/chat/route';
import { chips } from '@/lib/api/chip';
import { chipConfig } from '@/lib/contracts/chip';
import fixture from '../../../schema/fixtures/chip.json';
import { canApply, chipProjectSchema, explainChip, parseLocal, proposeChip, updateChip } from './chip';
import { prepareAction, sameProject } from './project';

vi.mock('server-only', () => ({}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const prompt = { name: '交换工程', revision: 'r2', selection: 'root', requirement: '把四路光依次送到出口 3、1、4、2' };
const target = [3, 1, 4, 2];
const candidate = chipConfig.parse(fixture.snapshot.config);
const issues = [{ path: 'S1', field: 'IN1', message: '悬空', action: '接线' }];

it.each([prompt.requirement, 'IN2→OUT1，IN3→OUT4，IN1→OUT3，IN4→OUT2', '四路分别去三、一、四、二', '4×4 交换，OUT3 OUT1 OUT4 OUT2'])('解析四路出口 %s', text => {
  expect(parseLocal(text)).toEqual({ target });
});
it.each(['3,1,2', '3,1,4,1', '3,1,4,5', 'IN1到3，IN1到1，IN3到4，IN4到2', '1,2,3,4,5'])('拒绝非法路由 %s', text => {
  expect(() => parseLocal(text)).toThrow();
});

it('候选使用模板与同一预检，保留错误且不提交任务', async () => {
  const template = vi.spyOn(chips, 'template').mockResolvedValue(candidate);
  const inspect = vi.spyOn(chips, 'inspect').mockResolvedValue({ instances: 0, channels: 0, states: 0, samples: 0, records: 0, bytes: 0, issues });
  const submit = vi.spyOn(chips, 'submit');
  const signal = new AbortController().signal;
  const result = await proposeChip({ ...prompt, requirement: `${prompt.requirement}，1548 nm，插损≤2.5 dB，串扰不超过−23 dB` }, false, signal);
  expect(template).toHaveBeenCalledWith('benes');
  expect(inspect).toHaveBeenCalledWith(result.candidate, signal);
  expect(result).toMatchObject({ candidate: { name: prompt.name, test: { mode: 'route', centerNm: 1548 }, control: { target, word: '' }, rules: { maxLossDb: 2.5, maxXtDb: -23 } }, issues });
  expect(submit).not.toHaveBeenCalled();
});

it('禁止过期、只读、未授权、跨模式和预检失败的写入', () => {
  const plan = { base: 'r2', candidate, issues: [], mode: 'review' as const };
  expect(canApply(plan, 'r2', 'review', false)).toBe(true);
  expect(canApply(plan, 'r3', 'review', false)).toBe(false);
  expect(canApply({ ...plan, issues }, 'r2', 'review', false)).toBe(false);
  expect(canApply({ ...plan, mode: 'plan' }, 'r2', 'plan', true)).toBe(false);
  expect(canApply(plan, 'r2', 'auto', true)).toBe(false);
  expect(canApply({ ...plan, mode: 'auto' }, 'r2', 'auto', false)).toBe(false);
  expect(canApply({ ...plan, mode: 'auto' }, 'r2', 'auto', true)).toBe(true);
});

it('引用两项独立最差工况和零泄漏状态', () => {
  const row = { inputId: 'IN2', word: '010101', target, wavelengthNm: 1548, lossDb: 1, xtDb: -24 };
  const lines = explainChip({ taskId: 't', projectId: 'p', revision: 2, designVersion: 1, solver: 'test', source: 'live', origin: 'test', result: {
    worstXt: row, worstLoss: { ...row, inputId: 'IN4', state: 'zero-leakage', xtDb: null, lossDb: 3.2 },
  } });
  expect(lines[0]).toMatch(/IN2.*1548.*3, 1, 4, 2.*010101.*-24 dB/);
  expect(lines[1]).toMatch(/IN4.*3.2 dB.*零泄漏/);
});

const project = chipProjectSchema.parse({
  chip:'chip-v1', projectId:'a', name:prompt.name, revision:'r2', selection:'s1/c1', selectedModel:{id:'c',version:'1'},
  configVersion:2, available:true, target, centerNm:1550, rules:candidate.rules,
  modelIds:[], task:{status:'idle',iteration:0,total:0}, report:[],
});

it('共享助手拒绝跨工程、跨选择和过期草稿写入', () => {
  const intent={target,requirement:prompt.requirement};
  expect(prepareAction('configure_chip',intent,'review',project,project)).toMatchObject({intent});
  for (const change of [{projectId:'b'},{selection:'s2/c1'},{configVersion:3},{revision:'r3'},{available:false}]) {
    const next={...project,...change};
    expect(sameProject(project,next)).toBe(false);
    expect(()=>prepareAction('configure_chip',intent,'review',project,next)).toThrow(/变更/);
  }
  expect(()=>prepareAction('configure_chip',{...intent,target:[1,1,2,3]},'auto',project,project)).toThrow();
  expect(()=>prepareAction('solve_device',{},'auto',project,project)).toThrow(/未授权/);
  expect(()=>prepareAction('run_chip',{},'plan',project,project)).toThrow(/只允许/);
  expect(()=>prepareAction('replace_model',{id:'lib'},'review',project,project)).toThrow();
  expect(prepareAction('replace_model',{id:'lib',version:'1'},'review',project,project)).toMatchObject({path:'s1/c1'});
});

it('局部修改保留网表、模型、控制字和测试集', () => {
  const next=updateChip(candidate,{maxLossDb:2.5});
  expect(next).toEqual({...candidate,rules:{...candidate.rules,maxLossDb:2.5}});
  expect(()=>updateChip(candidate,{target:[1,2,2,3]})).toThrow();
});

const origin = 'http://localhost:3000';
it.each(['chat','messages','responses'])('%s 只提供当前模式可用的芯片工具',async protocol=>{
  const send=vi.fn<typeof fetch>(async()=>new Response('data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}}));
  vi.stubGlobal('fetch',send);
  for (const mode of ['review','plan']) {
    const response=await chat(new Request(`${origin}/api/ai/chat`,{
      method:'POST',headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({provider:{protocol,baseUrl:'https://example.com/v1',apiKey:'test-key',model:'test'},mode,project,
        messages:[{id:'u',role:'user',parts:[{type:'text',text:prompt.requirement}]}]}),
    }));
    await response.text();
    const body=JSON.parse(String(send.mock.calls.at(-1)?.[1]?.body));
    expect(body.tools.map((t:{name?:string;function?:{name:string}})=>t.function?.name??t.name).sort()).toEqual(mode==='plan'?
      ['propose_plan','read_project']:['configure_chip','inspect_chip','read_project','replace_model','run_chip','update_chip']);
  }
});

function request(body: object = prompt) {
  return new Request(`${origin}/api/ai/chip`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

it('未配置时明确失败，禁止从浏览器设置模型或密钥', async () => {
  vi.stubEnv('LUMI_CHIP_MODEL', undefined);
  expect((await POST(request())).status).toBe(503);
  expect((await POST(request({ ...prompt, apiKey: 'fake' }))).status).toBe(400);
});

it.each([[{ target }, 200], [{ target, run: true }, 422], [{ target: [1,1,2,3] }, 422]])('使用 SDK 与受控上游响应校验模型规格 %j', async (intent, status) => {
  vi.stubEnv('LUMI_CHIP_BASE_URL', 'https://example.com/v1');
  vi.stubEnv('LUMI_CHIP_PROTOCOL', 'chat');
  vi.stubEnv('LUMI_CHIP_MODEL', 'test');
  vi.stubEnv('LUMI_CHIP_API_KEY', 'fake-token');
  const send = vi.fn<typeof fetch>(async () => Response.json({
    id: 'test', object: 'chat.completion', created: 1, model: 'test',
    choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(intent) }, finish_reason: 'stop' }],
  }));
  vi.stubGlobal('fetch', send);
  const response = await POST(request());
  expect(response.status).toBe(status);
  expect(String(send.mock.calls[0][0])).toBe('https://example.com/v1/chat/completions');
  expect(new Headers(send.mock.calls[0][1]?.headers).get('authorization')).toBe('Bearer fake-token');
  const body = await response.text();
  expect(body).not.toContain('fake-token');
  if (status === 200) expect(JSON.parse(body)).toEqual(intent);
});
