"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";
import { PanelLeft, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TourActions } from './first-tour';
import { useWorkspace } from './workspace';
import "./workbench.css";

function subscribe(callback: () => void) {
  window.addEventListener("resize", callback);
  return () => window.removeEventListener("resize", callback);
}
function viewport() {
  return window.innerWidth < 1000 ? "small" : window.innerWidth < 1320 ? "compact" : "wide";
}

export function useWorkbenchPanels() {
  const size = useSyncExternalStore(subscribe, viewport, () => "wide");
  const small = size === "small";
  const [left, setLeft] = useState<boolean>();
  const [right, setRight] = useState<boolean>();
  const [overlay, setOverlay] = useState(false);
  const assistant = size === "wide" ? right ?? true : overlay;
  const inspector = (left ?? !small) && !(small && assistant);
  function showInspector() {
    setLeft(true);
    setOverlay(false);
  }
  function setAssistant(open: boolean) {
    if (size === "wide") setRight(open);
    else setOverlay(open);
  }
  return { small, inspector, assistant, showInspector, hideInspector: () => setLeft(false), setAssistant };
}

type ShellProps = {
  panels: ReturnType<typeof useWorkbenchPanels>;
  domain: "芯片" | "器件";
  home: () => void;
  project: ReactNode;
  mode: ReactNode;
  actions: ReactNode;
  activity: ReactNode;
  library?: ReactNode;
  title: string;
  detail?: ReactNode;
  inspector: ReactNode;
  inspectorFooter?: ReactNode;
  canvas: ReactNode;
  results: ReactNode;
  assistant: ReactNode;
  status: ReactNode;
};

export function WorkbenchShell(props: ShellProps) {
  const { panels, domain } = props;
  const bench = useWorkspace()?.bench;
  const toggleLabel = panels.assistant ? "收起 AI 助手" : "展开 AI 助手";
  return <div className="studio-shell workbench" data-inspector={panels.inspector} data-assistant={panels.assistant} data-tour-root>
    <header className="studio-topbar">
      <div className="studio-project">
        <button className="studio-brand" data-tour="product" onClick={props.home} title="工程中心" aria-label="工程中心">lumi<span className="text-xs tracking-normal">工程中心</span></button>
        <i className="studio-divider" />{props.project}
      </div>
      <div className="studio-mode" data-tour="mode">{props.mode}</div>
      <div className="studio-actions">{props.actions}</div>
    </header>
    {bench?.tabs}
    <main className="studio-workspace">
      <nav className="studio-rail" aria-label={`${domain}设计工具`} data-tour="tools">{props.activity}
        {props.library}
        <button className={bench?.onGuide ? 'review-ai-toggle' : undefined} data-tour="assistant" aria-pressed={panels.assistant} aria-label={toggleLabel} title={toggleLabel} aria-expanded={panels.assistant} onClick={() => panels.setAssistant(!panels.assistant)}><Sparkles />AI 助手</button>
        <TourActions domain={domain} active={bench?.active} onGuide={bench?.onGuide} />
      </nav>
      <aside className="studio-inspector" hidden={!panels.inspector} aria-label={`${domain}编辑器`} data-tour="inspector">
        <div className="studio-bar"><h2 className="flex-1 font-semibold text-heading">{props.title}</h2>{props.detail}
          <Button size="icon-sm" variant="ghost" aria-label="收起参数区" onClick={panels.hideInspector}><PanelLeft /></Button>
        </div>
        <div key={props.title} className="studio-inspector-scroll p-3">{props.inspector}</div>
        {props.inspectorFooter}
      </aside>
      <section className="studio-central" aria-label={`${domain}与求解结果`}>
        <div className="studio-viewport flex flex-col" data-tour="editor">{props.canvas}</div>
        <div className="studio-results" data-tour="results">{props.results}</div>
      </section>
      <aside className="studio-assistant" hidden={!panels.assistant} aria-label="AI 助手">{props.assistant}</aside>
    </main>
    <footer className="studio-statusbar">{props.status}</footer>
  </div>;
}
