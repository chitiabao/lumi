"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export function useUnloadGuard(when: boolean) {
  useEffect(() => {
    if (!when) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [when]);
}

export function useDiscard(dirty: boolean, saveCopy: () => Promise<unknown>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<(ok: boolean) => void>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  function confirmDiscard() {
    if (!dirty) return Promise.resolve(true);
    if (!dialog.current || pending.current) return Promise.resolve(false);
    setError("");
    dialog.current.showModal();
    return new Promise<boolean>(resolve => { pending.current = resolve; });
  }
  function finish(ok: boolean) {
    dialog.current?.close();
    pending.current?.(ok);
    pending.current = undefined;
  }
  async function copy() {
    setSaving(true);
    try { await saveCopy(); finish(true); }
    catch (e) { setError(e instanceof Error ? e.message : "副本保存失败，草稿已保留"); }
    finally { setSaving(false); }
  }
  const discardDialog = <dialog ref={dialog} className="m-auto max-w-md rounded-lg border bg-panel p-5 text-foreground backdrop:bg-black/60" aria-label="未保存的更改" onCancel={e => { e.preventDefault(); if (!saving) finish(false); }}>
    <h2 className="font-semibold">当前工程有未保存的更改</h2>
    <p className="my-3">继续会替换当前草稿。可以先将草稿另存为独立工程。</p>
    {error && <p role="alert" className="mb-3 text-warning">{error}</p>}
    <fieldset disabled={saving} className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" onClick={() => finish(false)}>取消</Button>
      <Button variant="ghost" onClick={() => finish(true)}>放弃更改</Button>
      <Button onClick={copy}>{saving ? "保存中…" : "另存为副本并继续"}</Button>
    </fieldset>
  </dialog>;
  return { confirmDiscard, discardDialog };
}
