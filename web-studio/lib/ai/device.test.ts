import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/ai/chat/route";
import { templateConfig, templates, type TemplateId } from "@/lib/device-templates";
import { deviceSchema } from "@/lib/contracts/device";
import { prepareAction } from "./project";
import { deviceProjectSchema, swapRouterOutputs, withoutMasks } from "./device";

vi.mock("server-only", () => ({}));
afterEach(() => vi.unstubAllGlobals());
const config = templateConfig("geometry");
const project = deviceProjectSchema.parse({
  device: "photonic-v1", config, mode: "design", available: true, configVersion: 2, masks: [],
  errors: {}, task: { status: "idle", iteration: 0, total: 14 }, result: null, test: null, testDraft: null, testPending: false,
});
it.each(Object.keys(templates) as TemplateId[])("创建并校验 %s 草稿", template => {
  expect(templateConfig(template).ports.length).toBeGreaterThanOrEqual(2);
});
it('路由器对调目标时同步交换泄漏约束，保持草稿不变',()=>{
  const router={...project,config:templateConfig('router')};
  const objectives=swapRouterOutputs(router.config);
  expect(objectives.map(o=>o.outputs[0].port)).toEqual(['B','A','A','B']);
  expect(prepareAction('configure_device',{changes:{objectives}},'review',router,router)).toMatchObject({next:{...router.config,objectives}});
  expect(router.config.objectives.map(o=>o.outputs[0].port)).toEqual(['A','B','B','A']);
  expect(()=>swapRouterOutputs(project.config)).toThrow();
});

it("一次更新两项变量边界，保留迭代次数、端口与目标", () => {
  const variables = config.variables.map(v => ({ ...v, upper: v.upper-10 }));
  const action = prepareAction("configure_device", { changes: { variables } }, "review", project, project);
  expect(action).toMatchObject({ next: { ...config, variables }, changes: [{ label: "变量" }] });
  expect(() => prepareAction("configure_device", { changes: { variables } }, "auto", project, { ...project, configVersion: 3 })).toThrow(/变更/);
  expect(() => prepareAction("solve_device", {}, "plan", project, project)).toThrow(/计划/);
  expect(() => prepareAction("run_chip", {}, "auto", project, project)).toThrow(/未授权/);
});
it('模型提取只打开已保存兼容结构的对话框，拒绝直接保存或跨工程调用',()=>{
  const ready=deviceProjectSchema.parse({...project,canExtract:true,projectId:'a',revision:1,result:{version:'v1',source:'live',configVersion:2,config,initialLoss:1,loss:0,valuesNm:[],cases:[],goals:[]}});
  expect(prepareAction('extract_model',{},'review',ready,ready)).toMatchObject({name:'extract_model'});
  expect(()=>prepareAction('extract_model',{save:true},'auto',ready,ready)).toThrow();
  expect(()=>prepareAction('extract_model',{},'auto',project,project)).toThrow(/先求解/);
  expect(()=>prepareAction('extract_model',{},'auto',ready,{...ready,projectId:'b'})).toThrow(/变更/);
  expect(()=>prepareAction('configure_chip',{},'auto',project,project)).toThrow(/未授权/);
});

it("区分 AI 显式给出原间距、普通编辑和新建空白器件", () => {
  const configure = (changes: object, template?: string) => prepareAction("configure_device", { template, changes }, "review", project, project);
  expect(configure({ gridNm: config.gridNm, name: "改名" })).toMatchObject({ gridSpecified: true });
  expect(configure({ iterations: 15 })).toMatchObject({ gridSpecified: false, replace: false });
  expect(configure({}, "new")).toMatchObject({ blank: true, gridSpecified: false });
  expect(configure({}, "custom")).toMatchObject({ blank: false, next: { gridNm: 100 } });
});
it("拒绝重复变量、越界初值、错误引用和比例", () => {
  const v = config.variables[0];
  expect(() => deviceSchema.parse({ ...config, variables: [v,v] })).toThrow(/重复/);
  expect(() => deviceSchema.parse({ ...config, variables: [{ ...v, lower: 700 }] })).toThrow(/初值/);
  const split = templateConfig("custom");
  split.objectives[0].ratios = [0.2,0.3,0.6];
  split.cases[0].inputs[0].port = "A";
  expect(() => deviceSchema.parse(split)).toThrow(/合计/);
  expect(() => deviceSchema.parse(split)).toThrow(/输入端口/);
  expect(withoutMasks({ ...config, initialMask: { rows: 1, columns: 1, values: [1] } })).not.toHaveProperty("initialMask");
});
it.each(["chat", "messages", "responses"])("%s 模型仅接收通用器件工具", async protocol => {
  const send = vi.fn<typeof fetch>(async () => new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }));
  vi.stubGlobal("fetch",send);
  const origin = "http://localhost:3000";
  const response = await POST(new Request(`${origin}/api/ai/chat`, {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ provider: { protocol, baseUrl: "https://example.com/v1", apiKey: "test-key", model: "test" }, mode: "review", project,
      messages: [{ id: "u", role: "user", parts: [{ type: "text", text: "创建三路分光器" }] }] }),
  }));
  await response.text();
  expect(send).toHaveBeenCalledOnce();
  const body = JSON.parse(String(send.mock.calls[0][1]?.body));
  expect(body.tools.map((t: { name?:string; function?:{ name:string } }) => t.function?.name ?? t.name).sort()).toEqual([
    "cancel_optimization", "configure_device", "inspect_case", "read_project", "solve_device", "test_device",
  ]);
});
