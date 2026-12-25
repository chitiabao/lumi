import { streamText } from "ai";
import { z } from "zod";
import { allowedRequest, createModel, modelError } from "@/lib/ai/model";
import { providerSchema } from "@/lib/ai/provider";

const bodySchema = z.strictObject({ provider: providerSchema });

export async function POST(request: Request) {
  if (!allowedRequest(request)) return Response.json({ error: "仅允许本机工作台请求。" }, { status: 403 });
  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "模型配置无效。" }, { status: 400 });

  const timeout = AbortSignal.timeout(30000);
  try {
    const result = streamText({
      model: createModel(body.data.provider),
      prompt: "只回复 OK。",
      maxOutputTokens: 128,
      maxRetries: 0,
      abortSignal: AbortSignal.any([timeout, request.signal]),
      providerOptions: { openai: { store: false } },
      onError: () => {},
      onWarning: () => {},
    });
    let text = false;
    for await (const part of result.fullStream) {
      if (part.type === "error") throw part.error;
      if (part.type === "text-delta" && part.text.trim()) text = true;
      if (part.type === "finish" && part.finishReason === "stop" && text) {
        return Response.json({ ok: true });
      }
    }
    timeout.throwIfAborted();
    return Response.json({ error: "未收到完整的流式文本回复，请检查协议和模型。" }, { status: 502 });
  } catch (error) {
    return Response.json({ error: modelError(timeout.aborted ? timeout.reason : error) }, {
      status: timeout.aborted ? 504 : 502,
    });
  }
}
