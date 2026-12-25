import { afterEach, expect, it, vi } from "vitest";
import { loadProvider } from "@/features/assistant/model-settings";
import { POST } from "@/app/api/ai/check/route";
import { allowedRequest, modelError } from "./model";
import { providerSchema } from "./provider";

vi.mock("server-only", () => ({}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const local = { protocol: "chat", model: "test", baseUrl: "http://localhost:9000/v1", apiKey: "" };
const origin = "http://localhost:3000";
function request(provider: unknown) {
  return new Request(`${origin}/api/ai/check`, {
    method: "POST", headers: { origin, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ provider }),
  });
}

it.each(["http://127.0.0.1:8000", "http://[::1]", local.baseUrl])("允许本机匿名服务 %s", (baseUrl) => {
  expect(providerSchema.parse({ ...local, baseUrl, apiKey: undefined }).apiKey).toBe("");
});

it.each(["http://localhost.example", "http://192.168.0.1", "https://user@host", "https://host?a", "https://host#b", "https://host\\path", "https://host/a b"])("拒绝不安全地址 %s", (baseUrl) => {
  expect(providerSchema.safeParse({ ...local, baseUrl, apiKey: "token" }).success).toBe(false);
});

it.each(["", " key", "key\n", "中文"])("拒绝远程服务缺失或非法密钥 %s", (apiKey) => {
  expect(providerSchema.safeParse({ ...local, baseUrl: "https://example.com", apiKey }).success).toBe(false);
});

it("仅接受本机同源 JSON POST", () => {
  const req = request(local);
  expect(allowedRequest(req)).toBe(true);
  for (const [key, value] of [["origin", "http://localhost:3001"], ["origin", "null"], ["host", "example.com"], ["content-type", "text/plain"], ["sec-fetch-site", "cross-site"]]) {
    const other = request(local);
    other.headers.set(key, value);
    expect(allowedRequest(other)).toBe(false);
  }
  expect(allowedRequest(new Request(origin, { headers: req.headers }))).toBe(false);
  req.headers.delete("origin");
  expect(allowedRequest(req)).toBe(false);
});

it.each([["chat", "chat/completions"], ["responses", "responses"], ["messages", "messages"]])("%s 兼容完整路径，不读取环境密钥或回显上游错误", async (protocol, path) => {
  vi.stubEnv("OPENAI_API_KEY", "server-secret");
  vi.stubEnv("ANTHROPIC_API_KEY", "server-secret");
  const url = `${local.baseUrl}/${path}`;
  const send = vi.fn<typeof fetch>(async () => Response.json({ error: { message: "server-secret" } }, { status: 401 }));
  vi.stubGlobal("fetch", send);
  const response = await POST(request({ ...local, protocol, baseUrl: `${url}/` }));
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain("server-secret");
  expect(send).toHaveBeenCalledTimes(1);
  const [input, init] = send.mock.calls[0];
  expect(String(input)).toBe(url);
  expect(init?.redirect).toBe("error");
  const headers = new Headers(init?.headers);
  expect(headers.has("authorization")).toBe(false);
  expect(headers.has("x-api-key")).toBe(false);
  expect(JSON.parse(String(init?.body)).stream).toBe(true);
});

it("仅在流式文本完成后成功，不回显服务响应", async () => {
  const event = JSON.stringify({ choices: [{ index: 0, delta: { content: "private" }, finish_reason: "stop" }] });
  vi.stubGlobal("fetch", async () => new Response(`data: ${event}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }));
  const response = await POST(request(local));
  expect(await response.json()).toEqual({ ok: true });
});

it("服务地址或协议改变时不复用会话密钥", () => {
  const settings = { baseUrl: "https://example.com/v1", model: "example", protocol: "chat" };
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(settings) });
  const saved = { ...settings, apiKey: "private" };
  vi.stubGlobal("sessionStorage", { getItem: () => JSON.stringify(saved) });
  expect(loadProvider()).toEqual(saved);
  settings.protocol = "responses";
  expect(loadProvider()).toBeUndefined();
  settings.protocol = "chat";
  settings.baseUrl = local.baseUrl;
  expect(loadProvider()?.apiKey).toBe("");
});

it("拒绝空流", async () => {
  vi.stubGlobal("fetch", async () => new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }));
  expect((await POST(request(local))).status).toBe(502);
});

it("不暴露异常和验证失败的输入", async () => {
  expect(modelError(new Error("private"))).not.toContain("private");
  const response = await POST(request({ ...local, model: "", apiKey: "private" }));
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain("private");
});
