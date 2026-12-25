"use client";

import { useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { LoaderCircle, Plug, Settings2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { providerSchema, settingsSchema, type ProviderConfig } from "@/lib/ai/provider";

const storageKey = "lumi.ai.provider";
const protocols = {
  chat: { label: "Chat Completions", url: "https://api.openai.com/v1", path: "/chat/completions" },
  responses: { label: "Responses", url: "https://api.openai.com/v1", path: "/responses" },
  messages: { label: "Messages", url: "https://api.anthropic.com/v1", path: "/messages" },
};

type Protocol = ProviderConfig["protocol"];

export function loadProvider(): ProviderConfig | undefined {
  try {
    const settings = settingsSchema.parse(JSON.parse(localStorage.getItem(storageKey) ?? "null"));
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
    const apiKey = saved?.baseUrl === settings.baseUrl && saved.protocol === settings.protocol ? saved.apiKey : "";
    return providerSchema.safeParse({ ...settings, apiKey }).data;
  } catch {
    return undefined;
  }
}

function initialSettings(): ProviderConfig {
  try {
    const settings = settingsSchema.parse(JSON.parse(localStorage.getItem(storageKey) ?? "null"));
    return { ...settings, apiKey: "" };
  } catch {
    return { protocol: "chat", baseUrl: protocols.chat.url, model: "", apiKey: "" };
  }
}

export function ModelSettings({ value, onSave, onClose }: {
  value?: ProviderConfig;
  onSave: (value: ProviderConfig | undefined) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => value ?? initialSettings());
  const [error, setError] = useState("");
  const [status, setStatus] = useState<"idle" | "checking" | "success">("idle");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  function update(change: Partial<ProviderConfig>) {
    pending.current?.abort();
    setStatus("idle");
    setError("");
    setDraft({ ...draft, ...change });
  }

  function select(protocol: Protocol) {
    if (protocol === draft.protocol) return;
    const useDefault = draft.baseUrl === protocols[draft.protocol].url;
    update({ protocol, baseUrl: useDefault ? protocols[protocol].url : draft.baseUrl, apiKey: "" });
  }

  function validate() {
    const result = providerSchema.safeParse(draft);
    if (!result.success) setError(result.error.issues[0].message);
    return result.data;
  }

  function save(provider?: ProviderConfig) {
    pending.current?.abort();
    setStatus("idle");
    try {
      sessionStorage.removeItem(storageKey);
      if (provider) {
        const { protocol, baseUrl, model, apiKey } = provider;
        localStorage.setItem(storageKey, JSON.stringify({ protocol, baseUrl, model }));
        if (apiKey) sessionStorage.setItem(storageKey, JSON.stringify({ protocol, baseUrl, apiKey }));
      } else {
        localStorage.removeItem(storageKey);
      }
    } catch {
      setError("浏览器存储不可用，请检查站点权限后重试。");
      return;
    }
    onSave(provider);
    onClose();
  }

  async function check() {
    const provider = validate();
    if (!provider) return;
    const controller = new AbortController();
    pending.current = controller;
    setStatus("checking");
    setError("");
    try {
      const response = await fetch("/api/ai/check", {
        method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
        body: JSON.stringify({ provider }), signal: controller.signal,
      });
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok && result.ok) setStatus("success");
      else {
        setError(result.error || "无法连接模型服务。");
        setStatus("idle");
      }
    } catch {
      if (controller.signal.aborted) return;
      setError("无法访问工作台，请检查网络连接。");
      setStatus("idle");
    }
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 max-h-[92dvh] w-[min(460px,94vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border bg-panel text-sm shadow-2xl">
          <header className="border-b px-5 py-4">
            <Dialog.Title className="flex items-center gap-2 font-semibold text-heading"><Settings2 size={16} />模型设置</Dialog.Title>
            <Dialog.Description className="mt-1 text-xs text-muted-foreground">请选择支持工具调用的模型。对话、设计参数和结果摘要将发送到该服务。</Dialog.Description>
            <Dialog.Close asChild><Button aria-label="关闭" className="absolute top-3 right-3" size="icon-sm" variant="ghost"><X /></Button></Dialog.Close>
          </header>
          <form noValidate autoComplete="off" onSubmit={(event) => {
            event.preventDefault();
            const provider = validate();
            if (provider) save(provider);
          }}>
            <div className="grid gap-4 p-5">
              <fieldset>
                <legend className="mb-2">接口协议</legend>
                <div className="flex rounded-lg border bg-card p-1">
                  {(Object.keys(protocols) as Protocol[]).map((id) => (
                    <Button key={id} variant="ghost" size="sm" className="grow px-1" aria-pressed={draft.protocol === id} onClick={() => select(id)}>{protocols[id].label}</Button>
                  ))}
                </div>
              </fieldset>
              <label className="grid gap-1.5">服务地址
                <Input className="h-8 font-mono" type="url" spellCheck={false} placeholder={protocols[draft.protocol].url} value={draft.baseUrl} onChange={(e) => update({ baseUrl: e.target.value, apiKey: "" })} />
                <span className="text-xs text-muted-foreground">可填基础地址或以 {protocols[draft.protocol].path} 结尾的完整地址。</span>
              </label>
              <label className="grid gap-1.5">模型 ID
                <Input className="h-8 font-mono" spellCheck={false} placeholder={draft.protocol === "messages" ? "claude-sonnet-4-6" : "gpt-4.1-mini"} value={draft.model} onChange={(e) => update({ model: e.target.value })} />
              </label>
              <label className="grid gap-1.5">API 密钥
                <Input className="h-8" type="password" autoComplete="new-password" placeholder="本机服务可留空" value={draft.apiKey} onChange={(e) => update({ apiKey: e.target.value })} />
                <span className="text-xs text-muted-foreground">密钥仅保存在当前标签页会话中。更改协议或地址后需重新输入。</span>
              </label>
              <div className="flex items-center gap-3">
                <Button variant="outline" disabled={status === "checking"} onClick={check}>
                  {status === "checking" ? <LoaderCircle className="animate-spin" /> : <Plug />}测试连接
                </Button>
                <span role="status" className={`text-xs ${error ? "text-destructive" : status === "success" ? "text-success" : "text-muted-foreground"}`}>
                  {error || (status === "success" ? "连接成功，已收到流式回复。" : status === "checking" ? "正在等待模型回复…" : "将发送一条简短请求，可能产生费用。")}
                </span>
              </div>
            </div>
            <footer className="flex gap-2 border-t px-5 py-3">
              <Button variant="destructive" className="mr-auto" onClick={() => save()}>清除配置</Button>
              <Dialog.Close asChild><Button variant="outline">取消</Button></Dialog.Close>
              <Button type="submit">保存配置</Button>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
