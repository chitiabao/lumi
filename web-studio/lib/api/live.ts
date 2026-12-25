import { z } from "zod";
import { constraints } from "@/lib/contracts/generated";

function desktopPort() {
  if (typeof window === "undefined") return;
  const { protocol, hostname, search } = window.location;
  if (protocol !== "http:" || (hostname !== "127.0.0.1" && hostname !== "localhost")) return;

  const ports = new URLSearchParams(search).getAll("apiPort");
  const key = "lumi.desktop.apiPort";
  let port = ports[0];
  try {
    if (!ports.length) port = window.sessionStorage.getItem(key) ?? "";
  } catch {
    return;
  }
  if (ports.length > 1 || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) return;
  if (ports.length) {
    try {
      window.sessionStorage.setItem(key, port);
    } catch {
      // 禁用会话存储时，当前页面仍可使用启动地址。
    }
  }
  return port;
}

export const base = process.env.LUMI_DESKTOP === "1"
  ? `http://127.0.0.1:${desktopPort() ?? 8000}`
  : (process.env.NEXT_PUBLIC_API_BASE_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
export const taskPath = (id: string) => `/api/tasks/${encodeURIComponent(id)}`;

const healthSchema = z.strictObject({
  status: z.literal(constraints.Health.status), model: z.string(), maxCells: z.int(), maxWork: z.int(),
});
const errorBody = z.object({ detail: z.union([z.string(), z.object({ message: z.string() })]) });

export class ApiError extends Error {}

function serverError(status: number, body: unknown) {
  const parsed = errorBody.safeParse(body);
  if (!parsed.success) return new ApiError(`服务请求失败（HTTP ${status}），请重试。`);
  const { detail } = parsed.data;
  return new ApiError(typeof detail === "string" ? detail : detail.message);
}

export async function request<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, post?: object | null): Promise<T> {
  const timeout = AbortSignal.timeout(60000);
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(base + path, {
      signal: AbortSignal.any([signal, timeout]), cache: "no-store", method: post === undefined ? "GET" : "POST",
      headers: post ? { "Content-Type": "application/json" } : undefined, body: post ? JSON.stringify(post) : undefined,
    });
    body = await response.json().catch(() => undefined);
  } catch {
    signal.throwIfAborted();
    throw new ApiError(timeout.aborted ? "计算服务响应超时，请重试。" : `无法连接计算服务 ${base}，请检查服务后重试。`);
  }
  signal.throwIfAborted();
  if (!response.ok) throw serverError(response.status, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ApiError(`计算服务响应无效（${issue.path.join(".") || path}）${issue.message}`);
  }
  return parsed.data;
}

export const getHealth = (signal: AbortSignal) => request("/api/health", healthSchema, signal);
