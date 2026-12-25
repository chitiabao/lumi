import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/ai/chat/route";
import { templateConfig } from "@/lib/device-templates";
import { chipActions } from "./chip";
import { deviceActions, deviceProjectSchema } from "./device";
import { prepareAction } from "./project";

vi.mock("server-only", () => ({}));
afterEach(() => vi.unstubAllGlobals());

const config = templateConfig("geometry");
const project = deviceProjectSchema.parse({
  device: "photonic-v1", mode: "design", config, masks: [], configVersion: 1, available: true, errors: {},
  task: { status: "idle", iteration: 0, total: 0 }, result: null, test: null, testPending: false, testDraft: null,
});
const patch = { changes: { iterations: 8 } };
const user = { id: "u", role: "user", parts: [{ type: "text", text: "把迭代次数改为 8" }] };
function request(protocol: string, mode: string, messages: object[] = [user]) {
  const origin = "http://localhost:3000";
  return new Request(`${origin}/api/ai/chat`, {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ provider: { protocol, baseUrl: "https://example.com/v1", apiKey: "test-key", model: protocol === "messages" ? "claude-sonnet-4-6" : "test" }, mode, project, messages }),
  });
}

function toolStream(protocol: string) {
  const name = "configure_device", id = "call_1", args = JSON.stringify(patch);
  const item = { id: "fc_1", type: "function_call", name, call_id: id, arguments: "" };
  const streams: Record<string, object[]> = {
    chat: [
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: args } }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    ],
    responses: [
      { type: "response.created", response: { id: "resp_1", model: "test", created_at: 1 } },
      { type: "response.output_item.added", output_index: 0, item },
      { type: "response.function_call_arguments.delta", output_index: 0, item_id: item.id, delta: args },
      { type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } },
      { type: "response.completed", response: { id: "resp_1" } },
    ],
    messages: [
      { type: "message_start", message: { id: "msg_1", model: "test", role: "assistant", usage: { input_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name, input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: args } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ],
  };
  return new Response(streams[protocol].map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

it.each(["chat", "responses", "messages"])("%s 通过 SDK 流式生成工作台工具调用", async protocol => {
  const send = vi.fn<typeof fetch>(async () => toolStream(protocol));
  vi.stubGlobal("fetch", send);
  const response = await POST(request(protocol, "auto"));
  const stream = await response.text();
  expect(response.status).toBe(200);
  expect(stream).toContain('"type":"tool-input-available"');
  expect(stream).toContain('"toolName":"configure_device"');
  expect(stream).toContain('"finishReason":"tool-calls"');
  expect(stream).toContain('"iterations":8');
  expect(stream).not.toContain('"type":"error"');
  expect(stream).not.toContain("test-key");
  const [url, init] = send.mock.calls[0];
  expect(String(url)).toBe(`https://example.com/v1/${protocol === "chat" ? "chat/completions" : protocol}`);
  const headers = new Headers(init?.headers);
  expect(protocol === "messages" ? headers.get("x-api-key") : headers.get("authorization")).toBe(protocol === "messages" ? "test-key" : "Bearer test-key");
  const body = JSON.parse(String(init?.body));
  expect(body.stream).toBe(true);
  expect(body.tools).toHaveLength(6);
  if (protocol === "responses") expect(body.store).toBe(false);
});

it("计划模式向模型仅提供读取和规划工具，客户端拒绝所有动作", async () => {
  const send = vi.fn<typeof fetch>(async () => new Response('data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } }));
  vi.stubGlobal("fetch", send);
  const response = await POST(request("chat", "plan"));
  expect(await response.text()).toContain('"delta":"OK"');
  const body = JSON.parse(String(send.mock.calls[0][1]?.body));
  expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(["read_project", "propose_plan"]);
  for (const name of Object.keys({ ...deviceActions, ...chipActions })) expect(() => prepareAction(name, {}, "plan", project, project)).toThrow(/计划模式/);
});

it("拒绝外部文件和系统消息", async () => {
  expect((await POST(request("chat", "review", [{ ...user, role: "system" }]))).status).toBe(400);
  expect((await POST(request("chat", "review", [{ ...user, parts: [{ type: "file", url: "https://example.com" }] }]))).status).toBe(400);
});

it("修改迭代次数，保留其余参数并拒绝过期或无效修改", () => {
  const update = (input: object, current = project) => prepareAction("configure_device", input, "review", project, current);
  expect(update(patch)).toMatchObject({ next: { ...config, ...patch.changes }, changes: [
    { before: String(config.iterations), after: "8" },
  ] });
  expect(() => update(patch, { ...project, configVersion: 2 })).toThrow(/已变更/);
  expect(() => update({ changes: { iterations: 0 } })).toThrow();
  expect(() => update({ changes: { solver: "other" } })).toThrow();
  expect(() => prepareAction("unknown", {}, "auto", project, project)).toThrow();
});

it("固定结构测试严格校验条件且不会发送光场或掩膜", () => {
  const conditions = { ...config.cases[0], wavelength: 1500 };
  const test = deviceProjectSchema.parse({ ...project, mode: "test", result: {
    version: "v1", source: "live", configVersion: 1, config, initialLoss: 1, loss: 0, valuesNm: [], goals: [],
    cases: [{ ...conditions, total: 1, outputs: [], field: { intensity: [1] } }],
  } });
  expect(JSON.stringify(test)).not.toMatch(/initialMask|topologyMask|intensity|field/);
  expect(() => prepareAction("test_device", conditions, "auto", project, project)).toThrow(/结构/);
  expect(() => prepareAction("configure_device", patch, "auto", test, test)).toThrow(/固定结构/);
  expect(() => prepareAction("test_device", { ...conditions, wavelength: 1800 }, "auto", test, test)).toThrow();
  expect(prepareAction("test_device", conditions, "auto", test, test)).toMatchObject({ conditions });
});
