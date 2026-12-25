import { z } from "zod";

export function isLoopback(hostname: string) {
  return hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

export const settingsSchema = z.strictObject({
  protocol: z.enum(["chat", "responses", "messages"]),
  baseUrl: z.string().max(2048, "服务地址过长").refine((value) => {
    if (!/^https?:\/\/[^/]/i.test(value) || /[@?#\\\s\p{Cc}]/u.test(value)) return false;
    const url = URL.parse(value);
    return url && (url.protocol === "https:" || isLoopback(url.hostname));
  }, "请输入 HTTPS 地址或本机 HTTP 地址，不能包含凭据、参数、片段或空白。"),
  model: z.string().trim().min(1, "请输入模型 ID").max(256, "模型 ID 过长"),
});

export const providerSchema = settingsSchema.extend({
  apiKey: z.string().max(4096, "密钥过长").refine(
    (key) => /^[ -~]*$/.test(key) && key === key.trim(), "密钥只能使用可打印的 ASCII 字符，首尾不能有空格。",
  ).default(""),
}).refine(({ baseUrl, apiKey }) => !!apiKey || isLoopback(URL.parse(baseUrl)?.hostname ?? ""), {
  path: ["apiKey"], message: "非本机服务需要 API 密钥。",
});

export type ProviderConfig = z.infer<typeof providerSchema>;
