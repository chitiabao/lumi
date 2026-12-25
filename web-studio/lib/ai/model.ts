import "server-only";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { APICallError, type LanguageModel } from "ai";
import { isLoopback, providerSchema, type ProviderConfig } from "./provider";

const endpoints = { chat: "/chat/completions", responses: "/responses", messages: "/messages" };

export function createModel(config: ProviderConfig): LanguageModel {
  const { protocol, model, baseUrl, apiKey } = providerSchema.parse(config);
  const url = baseUrl.replace(/\/+$/, "");
  const suffix = endpoints[protocol];
  const options = {
    baseURL: new URL(url).pathname.endsWith(suffix) && url.endsWith(suffix) ? url.slice(0, -suffix.length) : url,
    // 本机匿名请求也必须阻止 SDK 自动读取环境密钥。
    apiKey: apiKey || "anonymous",
    fetch: (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (!apiKey) {
        headers.delete("authorization");
        headers.delete("x-api-key");
      }
      return fetch(input, { ...init, headers, redirect: "error", cache: "no-store" });
    },
  };
  if (protocol === "messages") return createAnthropic(options).messages(model);
  const openai = createOpenAI(options);
  return protocol === "responses" ? openai.responses(model) : openai.chat(model);
}

export function modelError(error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError") return "连接超时，请稍后重试。";
  if (APICallError.isInstance(error)) {
    switch (error.statusCode) {
      case 401:
      case 403: return "鉴权失败，请检查密钥和模型权限。";
      case 404: return "找不到服务或模型，请检查协议、地址和模型 ID。";
      case 429: return "请求受限，请检查额度或稍后重试。";
    }
  }
  return "模型请求失败，请检查服务地址、协议、模型 ID 和网络连接。";
}

export function allowedRequest(request: Request): boolean {
  const { headers } = request;
  const url = new URL(request.url);
  const host = headers.get("host") ?? url.host;
  const origin = headers.get("origin");
  // Next 可能使用监听地址构造请求 URL，浏览器来源需与实际 Host 一致。
  return request.method === "POST" && (isLoopback(url.hostname) || url.hostname === "0.0.0.0" || url.hostname === "[::]") &&
    (url.protocol === "http:" || url.protocol === "https:") && url.port === URL.parse(origin ?? "")?.port &&
    headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json" &&
    origin === `${url.protocol}//${host}` && isLoopback(URL.parse(origin)?.hostname ?? "") &&
    (headers.get("sec-fetch-site") ?? "same-origin") === "same-origin";
}
