import { getToolName, isToolUIPart, type DynamicToolUIPart, type ToolUIPart, type UIMessage } from "ai";
import {
  Activity, Brain, ChevronRight, CircleStop, FolderOpen, ListOrdered, RotateCcw,
  SlidersHorizontal, Waves, Wrench, Zap, type LucideIcon,
} from "lucide-react";
import { z } from "zod";
import { percent } from "@/lib/contracts/device";
import { shortVersion } from "@/lib/utils";
import { planSchema } from "@/lib/ai/project";
import { CopyButton, Markdown } from "./markdown";
import "./message.css";

type ChatMessageProps = {
  message: UIMessage;
  streaming: boolean;
  onRetry?: () => void;
  onImplement?: () => void;
};

const tools = new Map<string, [string, LucideIcon]>([
  ["read_project", ["读取项目", FolderOpen]],
  ["configure_chip", ["配置芯片", SlidersHorizontal]],
  ["update_chip", ["修改芯片参数", SlidersHorizontal]],
  ["inspect_chip", ["校验网表", ListOrdered]],
  ["run_chip", ["运行芯片测试", Zap]],
  ["replace_model", ["替换实例模型", Wrench]],
  ["extract_model", ["打开模型提取", FolderOpen]],
  ["configure_device", ["配置器件", SlidersHorizontal]],
  ["solve_device", ["求解器件", Zap]],
  ["test_device", ["固定结构复测", Activity]],
  ["inspect_case", ["查看工况", Waves]],
  ["cancel_optimization", ["取消器件计算", CircleStop]],
  ["propose_plan", ["执行计划", ListOrdered]],
]);

const designSchema = z.object({
  configVersion: z.number(),
  changes: z.array(z.object({ label: z.string(), before: z.string(), after: z.string() })),
});
const resultSchema = z.object({ version: z.string(), source: z.enum(["live", "precomputed"]) });
export function sourceLabel(source: z.infer<typeof resultSchema>["source"]) {
  return source === "live" ? "实时求解" : "真实预计算";
}

function ToolRow({ part, onImplement }: {
  part: ToolUIPart | DynamicToolUIPart;
} & Pick<ChatMessageProps, "onImplement">) {
  const name = getToolName(part);
  const [label, Icon] = tools.get(name) ?? ["工具调用", Wrench];
  const failed = part.state === "output-error";
  const denied = part.state === "output-denied";
  const plan = name === "propose_plan" && (part.state === "input-available" || part.state === "output-available")
    ? planSchema.safeParse(part.input).data : undefined;
  if (!failed && !denied && !plan && (part.state !== "output-available" || part.preliminary)) return null;

  const output = part.output;
  let summary = typeof output === "string" && output.startsWith("已停止等待") ? "已停止等待" : "已完成";
  let body = <p>{typeof output === "string" && output ? output : `${label}已完成`}</p>;
  if (failed || denied) {
    summary = denied || part.errorText?.startsWith("已拒绝") ? "已拒绝" : "失败";
    body = <p>{failed ? part.errorText || "工具执行失败" : part.approval?.reason || "未授权执行此操作"}</p>;
  } else if (plan) {
    summary = `${plan.steps.length} 步`;
    body = <>
      <strong>{plan.title}</strong>
      <ol className="list-decimal space-y-1 pl-5 marker:text-muted-foreground">
        {plan.steps.map((step, index) => <li key={index}>{step}</li>)}
      </ol>
      {onImplement && <button type="button" className="message-implement" onClick={() => onImplement()}>按计划执行</button>}
    </>;
  } else if (name === "solve_device") {
    const data = resultSchema.extend({ initialLoss: z.number(), loss: z.number(), goals: z.array(z.object({ id: z.string(), measured: z.array(z.number()), met: z.boolean() })) }).safeParse(output).data;
    if (data) {
      summary = `${sourceLabel(data.source)} · ${shortVersion(data.version)}`;
      body = <><p>损失 {data.initialLoss.toPrecision(4)} → {data.loss.toPrecision(4)}</p>{data.goals.map(g => <p key={g.id}>{g.id} · {g.measured.map(percent).join(" / ")} · {g.met ? "达标" : "未达标"}</p>)}</>;
    }
  } else if (name === "configure_device") {
    const result = designSchema.safeParse(output).data;
    if (result) {
      summary = `${result.changes.length} 项变更`;
      body = <>
        <p className="text-muted-foreground">配置版本 {result.configVersion}</p>
        {result.changes.map(({ label, before, after }, index) => (
          <p key={index}>{label}　<span className="text-muted-foreground">{before} → </span>{after}</p>
        ))}
      </>;
    }
  } else if (name === "read_project") {
    const info = z.object({ configVersion: z.number() }).safeParse(output).data;
    if (info) body = <p>配置版本 {info.configVersion}</p>;
  }

  return (
    <details className="message-detail" open={!!plan || failed}>
      <summary>
        <Icon size={14} aria-hidden="true" />{label}
        <span className={failed ? "text-destructive" : "truncate"}>{summary}</span>
        <ChevronRight size={13} aria-hidden="true" />
      </summary>
      <div className="message-result">{body}</div>
    </details>
  );
}

export function ChatMessage({ message, streaming, onRetry, onImplement }: ChatMessageProps) {
  const text = message.parts.flatMap(part => part.type === "text" ? [part.text] : []).join("\n\n");
  if (message.role === "user") {
    return text && <article className="message-user" aria-label="你">{text}</article>;
  }
  if (message.role !== "assistant") return null;

  const last = message.parts.at(-1);
  const thinking = last?.type === "reasoning" && last.state !== "done";
  return (
    <article className="message-assistant" aria-label="助手">
      {message.parts.map((part, index) => {
        if (part.type === "text") return part.text && <Markdown key={index} text={part.text} />;
        if (part.type === "reasoning" && part.text) {
          return (
            <details key={index} className="message-detail">
              <summary><Brain size={14} aria-hidden="true" />思考摘要<ChevronRight size={13} aria-hidden="true" /></summary>
              <div className="message-result"><Markdown text={part.text} /></div>
            </details>
          );
        }
        if (isToolUIPart(part)) {
          return <ToolRow key={part.toolCallId} part={part} onImplement={onImplement} />;
        }
        return null;
      })}
      {streaming && !(last && isToolUIPart(last)) && (
        <div role="status" className="message-stream">{thinking ? "思考中" : "生成中"}</div>
      )}
      {!streaming && (text || onRetry) && (
        <div className="flex items-center gap-1">
          {text && <CopyButton text={text} />}
          {onRetry && (
            <button type="button" className="assistant-copy" aria-label="重新生成" title="重新生成" onClick={() => onRetry()}>
              <RotateCcw size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </article>
  );
}
