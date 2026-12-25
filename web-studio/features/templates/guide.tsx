"use client";

import { useEffect, useState } from 'react';
import { useWorkspace } from '@/components/workbench/workspace';
import { detail, type Meta } from './catalog';

export function Guide({ fallback, locate }: {fallback: string; locate: (target: string) => void}) {
  const { guide, onGuide } = useWorkspace().bench ?? {};
  const [template] = useState(guide);
  const [visible, setVisible] = useState(!!guide);
  const [steps, setSteps] = useState<Meta['nextSteps']>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    detail(template || fallback, controller.signal).then(({meta}) => { if (!controller.signal.aborted) setSteps(meta.nextSteps); }, e => {if (!controller.signal.aborted) setError(e.message);});
    return () => controller.abort();
  }, [template, fallback, visible]);
  function skip() { setVisible(false); }
  if (!visible) return <button className="shrink-0 text-accent-foreground" onClick={onGuide ?? (() => setVisible(true))}>查看引导</button>;
  return <details open className="max-h-32 shrink-0 overflow-auto border-b bg-chrome px-3 py-2 text-xs">
    <summary className="cursor-pointer text-heading">下一步 · 操作引导</summary>
    <div className="mt-2 flex flex-wrap gap-3">{error || steps.map(({label,target},i) => <button className="text-accent-foreground hover:underline" key={i} onClick={event => {
      if (target === 'run' || target === 'results') {
        const node = event.currentTarget.closest('.studio-shell')?.querySelector<HTMLElement>(target === 'run' ? '[data-run]' : '.studio-results');
        if (node) { node.tabIndex = -1; node.focus(); }
      } else locate(target);
    }}>{i+1}. {label}</button>)}<button className="ml-auto text-muted-foreground" onClick={skip}>跳过引导</button></div>
  </details>;
}
