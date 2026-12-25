"use client";

import { useChat } from "@ai-sdk/react";
import { useWorkspace } from '@/components/workbench/workspace';
import { DefaultChatTransport, getToolName, isToolUIPart, lastAssistantMessageIsCompleteWithToolCalls, type UIMessage } from "ai";
import { ArrowDown, ArrowUp, Check, ChevronDown, ListChecks, PanelRightClose, Plus, Settings2, ShieldCheck, Sparkles, Square, Zap } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { prepareAction, sameProject, type AgentMode, type StudioProject as Project, type ProjectAction } from "@/lib/ai/project";
import { modeLabels, percent } from "@/lib/contracts/device";
import { swapRouterOutputs } from '@/lib/ai/device';
import type { ProviderConfig } from "@/lib/ai/provider";
import { shortVersion } from "@/lib/utils";
import { buildCandidate, parseLocal, updateChip, type Proposal } from '@/lib/ai/chip';
import { chips } from '@/lib/api/chip';
import { models } from '@/lib/api/models';
import { replaceModel } from '@/features/chip/models';
import type { ChipConfig } from '@/lib/contracts/generated';
import { Changes } from './chip';
import { ChatMessage, sourceLabel } from "./chat-message";
import { loadProvider, ModelSettings } from "./model-settings";

const modes = {
  review: { label: "确认执行", description: "修改或计算前逐项确认", icon: ShieldCheck },
  plan: { label: "计划模式", description: "只读项目，先制定步骤", icon: ListChecks },
  auto: { label: "自动执行", description: "允许直接修改、计算和取消任务", icon: Zap },
};

type PanelProps = {
  project: Project;
  execute: (action: ProjectAction, candidate?:ChipConfig) => Promise<object>;
  chipConfig?: ChipConfig;
  onClose: () => void;
};
type Call = { tool: string; toolCallId: string; input: unknown; base: Project };
type Review = { call: Call; action: ProjectAction; preview?: Pick<Proposal,'candidate'|'issues'> };

function errorMessage(error: unknown) {
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    return `${issue.path.join(".")} ${issue.message}`.trim();
  }
  return error instanceof Error ? error.message : "操作失败，请重新核对。";
}

function recentHistory(messages: UIMessage[]) {
  const recent = messages.slice(-48);
  return recent.slice(recent.findIndex(message => message.role === "user")).flatMap(message => {
    const parts = message.parts.filter(part => !isToolUIPart(part) || part.state.startsWith("output-"));
    return parts.some(part => part.type !== "step-start") ? [{ ...message, parts }] : [];
  });
}

function DeviceReview({ action }: { action: Extract<ProjectAction, { name: "configure_device" }> }) {
  const { next, changes } = action;
  const symbols = { min: "≥", max: "≤", target: "=", ratio: "分光比" };
  return <div className="space-y-2 break-words">
    {action.replace && <p className="text-warning">将替换当前草稿。</p>}
    <p>{modeLabels[next.mode]} · {next.material} · {next.widthUm} × {next.heightUm} μm · {next.iterations} 次迭代</p>
    <p>{next.ports.filter(p => p.side === "left").map(p => p.id).join(" + ")} → {next.ports.filter(p => p.side === "right").map(p => p.id).join(" / ")}</p>
    {next.variables.map(v => <p key={`${v.guide}.${v.point}.${v.parameter}`}>{v.guide} · P{v.point+1} · {v.parameter === "widthNm" ? "宽度" : "中心"} {v.lower}–{v.upper} nm</p>)}
    {next.objectives.map(o => <div className="border-t pt-2" key={o.id}>
      <p className="text-muted-foreground">{o.case} · {next.cases.find(c => c.id === o.case)?.wavelength} nm · 权重 {o.weight}</p>
      <p>{o.outputs.map(c => `${c.port}·${c.mode}`).join(o.kind === "ratio" ? " / " : " + ")} {symbols[o.kind]} {o.ratios?.map(percent).join(" / ") ?? percent(o.target!)}{o.tolerance ? ` ± ${percent(o.tolerance)}` : ""}</p>
    </div>)}
    <details className="border-t pt-2"><summary className="cursor-pointer text-accent-foreground">核对 {changes.length} 项变更 · {changes.map(c => c.label).join("、")}</summary>
      {changes.map(c => <div key={c.label} className="mt-2 break-all"><b>{c.label}</b><p className="text-muted-foreground">{c.before}</p><p>→ {c.after}</p></div>)}
    </details>
  </div>;
}

export function AssistantPanel({ project, execute, onClose, chipConfig }: PanelProps) {
  const onGuide = useWorkspace()?.bench?.onGuide;
  const [provider, setProvider] = useState<ProviderConfig>();
  const [settings, setSettings] = useState(false);
  const [mode, setMode] = useState<AgentMode>("review");
  const [draft, setDraft] = useState("");
  const [review, setReview] = useState<Review>();
  const [working, setWorking] = useState("");
  const [notice, setNotice] = useState("");
  const [showJump, setShowJump] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const turn = useRef({ mode, base: project, stopped: false, steps: 0 });
  const planBase = useRef<Project | null>(null);
  const continuing = useRef(false);
  const latest = useRef(project);
  useLayoutEffect(() => { latest.current = project; }, [project]);
  const lock = useRef(false);
  const preflight = useRef<AbortController | null>(null);
  const ModeIcon = modes[mode].icon;

  useEffect(() => {
    if (onGuide) return;
    const timer = window.setTimeout(() => setProvider(loadProvider()), 0);
    return () => { clearTimeout(timer); turn.current.stopped = true; preflight.current?.abort(); };
  }, [onGuide]);

  const { messages, status, error, sendMessage, addToolOutput, regenerate, setMessages, clearError, stop } = useChat({
    throttle: 40,
    transport: new DefaultChatTransport({
      api: "/api/ai/chat",
      prepareSendMessagesRequest: ({ messages, body }) => ({
        body: { messages: recentHistory(messages), provider, ...body },
      }),
    }),
    sendAutomaticallyWhen: context => {
      if (!continuing.current || turn.current.stopped || !lastAssistantMessageIsCompleteWithToolCalls(context)) return false;
      continuing.current = false;
      return true;
    },
    onFinish({ message, isAbort, isError, finishReason }) {
      const current = turn.current;
      if (isAbort || isError || current.stopped || message.role !== "assistant") return;
      const tools = message.parts.filter(isToolUIPart);
      const calls = tools.filter(part => part.state === "input-available" && !part.providerExecuted);
      if (!calls.length) {
        if (tools.some(part => getToolName(part) === "propose_plan" && part.state === "output-available")) planBase.current = current.base;
        if (finishReason === "length") setNotice("回复达到长度限制，可发送“继续”。");
        return;
      }
      if (calls.length > 1 || ++current.steps > 8 || (finishReason !== "tool-calls" && finishReason !== "stop")) {
        const reason = calls.length > 1 ? "请按顺序逐步调用工具，未执行并行请求。" : "已中止不完整或超出步数限制的工具请求。";
        for (const part of calls) void addToolOutput({ tool: getToolName(part), toolCallId: part.toolCallId, state: "output-error", errorText: reason });
        return;
      }
      const part = calls[0];
      void handleCall({ tool: getToolName(part), toolCallId: part.toolCallId, input: part.input, base: current.base });
    },
  });

  const streaming = status === "submitted" || status === "streaming";
  const busy = streaming || !!working || !!review;
  const last = messages.at(-1);
  const chip = 'chip' in project ? project : null;
  const stale = review && !sameProject(review.call.base, project);
  const hasPlan = last?.parts.some(part => part.type === "tool-propose_plan" && part.state === "output-available");
  const changedByTool = last?.parts.some(part => isToolUIPart(part) && part.state === "output-available" && !["read_project", "propose_plan"].includes(getToolName(part)));

  function jump() {
    follow.current = true;
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }
  useLayoutEffect(() => {
    if (follow.current) jump();
  }, [last, review, status, working, notice]);

  async function handleCall(call: Call, decision?: boolean) {
    if (lock.current || turn.current.stopped) return;
    const current = turn.current;
    const { tool, toolCallId } = call;
    setReview(undefined);
    try {
      if (decision === false) throw new Error("已拒绝，未执行此操作。");
      const action = prepareAction(tool, call.input, current.mode, call.base, latest.current);
      let preview = decision ? review?.preview : undefined;
      if (chip && chipConfig && !preview && (action.name==='configure_chip' || action.name==='update_chip' || action.name==='replace_model')) {
        lock.current=true;
        setWorking('正在预检候选网表');
        const controller=new AbortController();
        preflight.current=controller;
        if (action.name==='configure_chip') {
          preview=await buildCandidate({name:chip.name,revision:chip.revision,selection:chip.selection,requirement:action.intent.requirement},action.intent,controller.signal);
        } else {
          let candidate:ChipConfig;
          if (action.name==='replace_model') {
            const entry=(await models.list()).find(m=>m.id===action.id && m.version===action.version);
            if (!entry) throw new Error('找不到指定版本，请核对模型库。');
            candidate=replaceModel(chipConfig,action.path,entry.model,false);
          } else candidate=updateChip(chipConfig,action.patch);
          const {issues}=await chips.inspect(candidate,controller.signal);
          preview={candidate,issues};
        }
        if (current.stopped) return;
        if (!sameProject(call.base,latest.current)) throw new Error('工程、草稿或选择已变化，请重新生成。');
        if (preview.issues.length) throw new Error(preview.issues.map(i=>`${i.path} · ${i.message} · ${i.action}`).join('；'));
      }
      if (decision === undefined && current.mode === "review" && action.name !== "inspect_case" && action.name !== 'inspect_chip') {
        setReview({ call, action, preview });
        return;
      }
      lock.current = true;
      setWorking(action.title);
      const output = await execute(action,preview?.candidate);
      if (current.stopped) return;
      const changed = latest.current.configVersion !== call.base.configVersion + (preview || action.name === "configure_device" ? 1 : 0);
      current.base = latest.current;
      continuing.current = !!provider && !changed && action.name!=='extract_model';
      if (changed) setNotice("计算期间草稿已变更，已停止后续步骤。结果对应提交时的配置。");
      await addToolOutput({ tool, toolCallId, output, options: { body: { mode: current.mode, project: current.base } } });
    } catch (error) {
      if (!current.stopped) await addToolOutput({ tool, toolCallId, state: "output-error", errorText: errorMessage(error) });
    } finally {
      if (current === turn.current) {
        lock.current = false;
        setWorking("");
      }
    }
  }

  async function localSuggestion(text: string) {
    const current = turn.current;
    const append = (role: "user" | "assistant", content: string) => setMessages(list => [...list, {
      id: crypto.randomUUID(), role, parts: [{ type: "text", text: content }],
    }]);
    append("user", text);
    if ('chip' in project) {
      if (/解读|核对|最差|达标/.test(text)) return append('assistant',project.report.join('\n\n') || '尚无计算结果。');
      try {
        const tool=/^校验(当前)?网表$/.test(text)?'inspect_chip':/^运行(仿真|当前测试集)$/.test(text)?'run_chip':'configure_chip';
        const intent=tool==='configure_chip'?parseLocal(text):undefined;
        if (current.mode==='plan') return append('assistant',`只读预览 · ${intent?`按 ${intent.target.join('、')} 配置四路交换，`:''}核对网表、模型与验收规则后手动运行。`);
        const input=intent?{requirement:text,...intent}:{};
        const toolCallId=crypto.randomUUID();
        setMessages(list=>[...list,{id:crypto.randomUUID(),role:'assistant',parts:[{type:`tool-${tool}`,state:'input-available',input,toolCallId}]}]);
        await handleCall({tool,input,toolCallId,base:project});
      } catch(e){append('assistant',errorMessage(e));}
    } else {
      const r = project.result;
      if (/^(核对|查看|解读).*结果/.test(text) && r) return append("assistant", `**${sourceLabel(r.source)} · ${shortVersion(r.version)}**　${r.config.name}\n\n损失 ${r.initialLoss.toPrecision(4)} → ${r.loss.toPrecision(4)}\n\n` + r.goals.map(g => `- ${g.id}　${g.measured.map(percent).join(" / ")} · ${g.met ? "达标" : "未达标"}`).join("\n"));
      const templates = new Map([["创建双波长路由器", "router"], ["创建模式转换器", "converter"], ["创建等比分光器", "equal"]]);
      const template = /^创建三路分光器[，, ]*20[/:：]30[/:：]50([，, ]*总透射率至少 ?55%)?$/.test(text) ? "custom"
        : /^创建(双变量)?(偏置)?弯波导$/.test(text) ? "geometry" : templates.get(text);
      const iterations = text.match(/^(?:把)?迭代(?:次数)?(?:改为|设为)\s*(\d+)\s*次?$/)?.[1];
      const swap = /^(对调|交换)两个目标出口$/.test(text);
      const tool = text === '提取为模型' ? 'extract_model' : template || iterations || swap ? "configure_device" : /^(运行优化|运行仿真|运行当前设计)$/.test(text) ? "solve_device" : undefined;
      if (!tool) return append("assistant", "本地规则支持“创建三路分光器 20/30/50”、“创建双变量弯波导”、“把迭代次数改为 8”、“运行当前设计”和“核对结果”。自定义器件与多步任务请连接模型。");
      let input:object = template ? { template, changes: {} } : iterations ? { changes: { iterations: Number(iterations) } } : {};
      if (swap) {
        try { input={changes:{objectives:swapRouterOutputs(project.config)}}; }
        catch (e) { return append('assistant',errorMessage(e)); }
      }
      const toolCallId = crypto.randomUUID();
      setMessages(list => [...list, { id: crypto.randomUUID(), role: "assistant", parts: [{ type: `tool-${tool}`, state: "input-available", input, toolCallId }] }]);
      await handleCall({ tool, toolCallId, input, base: project });
    }
  }

  function start(text: string, intent: AgentMode = mode, retry = false) {
    if (busy || (!retry && !text.trim())) return;
    turn.current = { mode: intent, base: project, stopped: false, steps: 0 };
    continuing.current = false;
    planBase.current = null;
    setNotice("");
    jump();
    const body = { mode: intent, project };
    if (retry) void regenerate({ body });
    else if (provider) void sendMessage({ text: text.trim() }, { body });
    else void localSuggestion(text.trim());
  }

  function reset() {
    turn.current.stopped = true;
    planBase.current = null;
    clearError();
    setMessages([]);
    setDraft("");
    setNotice("");
    setMode("review");
    input.current?.focus();
  }

  function implement() {
    const base = planBase.current;
    if (!base || !sameProject(base, project)) return setNotice("项目已变更，请重新制定计划。");
    setMode("review");
    start("按上面的计划执行，逐步核对结果。", "review");
  }

  function send() {
    if (busy || !draft.trim()) return;
    if (onGuide) return onGuide();
    start(draft);
    setDraft("");
  }

  const routing = chipConfig && chipConfig.design.switches.length > 0 && chipConfig.test.mode !== 'single';
  const prompts = 'chip' in project ? [routing ? '把四路光依次送到出口 3、1、4、2' : '校验当前网表', ...(project.report.length ? [routing ? '解读最差插损与串扰' : '解读仿真结果'] : ['运行当前测试集'])] : [
    ...(project.result ? ["核对各项目标的结果"] : []),
    ...(project.mode === "design" ? ["创建三路分光器 20/30/50，总透射率至少 55%", provider ? "同时优化弯波导宽度和中心位置，运行后对比初末值" : project.config?.mode === "geometry" ? "把迭代次数改为 8" : "创建双变量弯波导", "运行当前设计"] : provider ? ["固定当前结构，将波长改为 1500 nm 复测"] : []),
  ];

  return <div className="relative flex h-full min-h-0 min-w-0 flex-col bg-panel text-sm">
    <header className="flex min-h-11 shrink-0 items-center justify-between border-b px-3">
      <h2 className="flex items-center gap-2 font-semibold text-heading"><Sparkles size={15} className="text-accent-foreground" />AI 助手</h2>
      <div className="flex gap-1">
        <Button size="icon-sm" variant="ghost" disabled={busy} onClick={reset} title="新建对话" aria-label="新建对话"><Plus /></Button>
        <Button size="icon-sm" variant="ghost" disabled={busy} onClick={onGuide ?? (() => setSettings(true))} title="模型设置" aria-label="模型设置"><Settings2 /></Button>
        <Button size="icon-sm" variant="ghost" onClick={onClose} title="收起助手" aria-label="关闭 AI 助手"><PanelRightClose /></Button>
      </div>
    </header>
    <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5" role="region" aria-label="助手对话与审阅" onScroll={event => {
      const el = event.currentTarget;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      setShowJump(!follow.current);
    }}>
      {!messages.length && <div className="flex min-h-full flex-col justify-center gap-4 pb-8">
        <div className="space-y-2">
          <Sparkles size={22} className="mb-4 text-accent-foreground" strokeWidth={1.6} />
          <h3 className="text-base font-semibold text-heading">{chip ? routing ? '设置交换路径' : '检查芯片方案' : "想让光怎样传播？"}</h3>
          <p className="leading-relaxed text-muted-foreground">{chip ? routing ? '按输入顺序指定出口。生成候选网表会替换整片草稿，计算需手动启动。' : '在工程树中添加器件并连接端口。我可以校验网表、运行仿真和解读输出功率。' : provider ? modes[mode].description + "。" : "当前使用本地规则。连接模型后，可以制定计划、修改参数并运行仿真。"}</p>
          {!provider && <Button variant="outline" size="sm" onClick={onGuide ?? (() => setSettings(true))}><Settings2 />配置模型</Button>}
        </div>
        <div className="space-y-1 border-t pt-3">
          {prompts.map(text => <button type="button" key={text} className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-2 text-left text-muted-foreground hover:bg-hover hover:text-heading" onClick={() => { setDraft(text); input.current?.focus(); }}>{text}<ArrowUp size={14} className="rotate-45" /></button>)}
        </div>
      </div>}
      <div role="log" aria-label="对话消息" className="space-y-5">
        {messages.map(message => <ChatMessage key={message.id} message={message} streaming={streaming && message === last}
          onRetry={provider && !busy && !changedByTool && !error && message === last && message.role === "assistant" ? () => start("", mode, true) : undefined}
          onImplement={!busy && hasPlan && message === last ? implement : undefined} />)}
      </div>
      {status === "submitted" && <div role="status" className="message-stream mt-3 text-xs">正在连接模型</div>}
      {working && <div role="status" className="message-stream mt-3 text-xs">{working}{project.task.status === "running" && ` · ${project.task.iteration}/${project.task.total}`}</div>}
      {review && <section className="mt-3 space-y-3 rounded-xl border bg-card p-3 text-xs" aria-label="确认操作">
        <h3 className="font-semibold text-heading">{review.action.title}</h3>
        {review.preview && chipConfig && <Changes before={chipConfig} after={review.preview.candidate} reset={review.action.name==='configure_chip'}/>}
        {review.action.name === "configure_device" && <DeviceReview action={review.action} />}
        {review.action.name === "test_device" && <><p>{review.action.conditions.normalization === "single" ? "单路参考" : "总入射"}归一化</p>{review.action.conditions.inputs.map(i => <p key={`${i.port}.${i.mode}`}>{i.port} · {i.mode} · 振幅 {i.amplitude} · 相位 {i.phaseDeg}°</p>)}</>}
        {stale && <p className="text-warning">项目已变更，建议已过期。请拒绝后重新发送需求。</p>}
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={() => void handleCall(review.call, false)}>拒绝</Button>
          <Button size="sm" disabled={stale} onClick={() => void handleCall(review.call, true)}>{review.preview?'确认写入草稿':review.action.name === "configure_device" ? "确认应用" : "确认执行"}</Button>
        </div>
      </section>}
      {error && <div role="alert" className="mt-3 space-y-2 text-xs text-destructive"><p>{error.message}</p>{!changedByTool && <Button variant="outline" size="sm" onClick={() => start("", mode, true)}>重试</Button>}</div>}
      {notice && <p role="status" className="mt-3 text-xs text-warning">{notice}</p>}
    </div>
    <div className="relative shrink-0 px-3 pt-2 pb-3">
      {showJump && <Button variant="outline" size="icon" className="absolute -top-9 left-1/2 -translate-x-1/2 rounded-full shadow-md" onClick={jump} aria-label="回到最新消息"><ArrowDown /></Button>}
      <div className="mb-2 flex items-center justify-between gap-1 px-1 text-xs text-muted-foreground">
        {'chip' in project ? <span className="truncate">{project.name} · {project.revision} · {project.selection || '整片'}</span> : <span>{project.mode === "design" ? "器件设计" : "通光测试"} · 配置 #{project.configVersion}</span>}
      </div>
      <form onSubmit={event => { event.preventDefault(); send(); }} className="rounded-2xl border border-input bg-control p-2 shadow-sm focus-within:border-ring/60">
        <textarea ref={input} aria-label="给 AI 助手发消息" rows={2} maxLength={16000} placeholder={onGuide ? 'AI 对话与模型配置需使用完整版' : mode === "plan" ? "描述想要实现的设计目标…" : "询问设计、修改参数或运行测试…"} value={draft} onChange={event => setDraft(event.target.value)}
          className="block max-h-36 min-h-14 w-full resize-none bg-transparent p-1.5 leading-relaxed outline-none placeholder:text-muted-foreground [field-sizing:content]"
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); }
          }} />
        <div className="flex items-center gap-1">
          {(provider || chip) && <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="sm" variant="ghost" disabled={busy} className={`gap-1 px-1.5 ${mode === "auto" ? "text-warning" : ""}`}><ModeIcon />{modes[mode].label}<ChevronDown className="size-3" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start">
              {(Object.keys(modes) as AgentMode[]).map(key => {
                const { label, description, icon: Icon } = modes[key];
                return <DropdownMenuItem key={key} onSelect={() => setMode(key)}><Icon /><span>{label}<span className="block text-xs text-muted-foreground">{description}</span></span>{mode === key && <Check className="ml-auto" />}</DropdownMenuItem>;
              })}
            </DropdownMenuContent>
          </DropdownMenu>}
          <button type="button" disabled={busy} className="min-w-0 truncate rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:text-heading" title="模型设置" onClick={onGuide ?? (() => setSettings(true))}>{provider?.model ?? "本地规则"}</button>
          <div className="flex-1" />
          {streaming || working ? <Button size="icon" variant="secondary" className="rounded-full" aria-label="停止回复" title="停止回复，已提交的计算可在工作台取消" onClick={() => {
            turn.current.stopped = true;
            preflight.current?.abort();
            continuing.current = false;
            if (working && provider && last) {
              for (const part of last.parts.filter(isToolUIPart)) {
                if (part.state === "input-available") void addToolOutput({ tool: getToolName(part), toolCallId: part.toolCallId, output: "已停止等待，请重新读取工作台状态。" });
              }
            }
            lock.current = false;
            void stop();
            setWorking("");
            setNotice(working && provider ? "已停止后续步骤。已提交的计算继续运行，可在顶栏取消优化。" : "已停止回复。");
          }}><Square className="fill-current" /></Button> :
            <Button size="icon" className="rounded-full bg-heading text-panel enabled:hover:bg-foreground" type="submit" disabled={!draft.trim() || busy} aria-label="发送消息"><ArrowUp /></Button>}
        </div>
      </form>
    </div>
    {settings && <ModelSettings value={provider} onSave={next => {
      if (next?.baseUrl !== provider?.baseUrl || next?.protocol !== provider?.protocol || next?.model !== provider?.model) reset();
      setProvider(next);
    }} onClose={() => setSettings(false)} />}
  </div>;
}
