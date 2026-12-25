"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

type Point = { kind: "chip" | "device"; id: string; revision?: number; baselineId?: string; selection: string };
export type Workspace = Point & { origin?: Point };
type Guard = () => Promise<boolean>;
export type ProjectStatus = { name: string; dirty: boolean; busy: boolean };
export type Workbench = {
  active: boolean;
  tabs: ReactNode;
  guide?: string;
  update: (patch: Partial<Workspace>) => void;
  report: (status: ProjectStatus) => void;
  open: (url: string) => void;
  browse: () => void;
  onGuide?: () => void;
  canLeave: () => boolean;
  closeGuard: { current: Guard | undefined };
};
type Navigation = Workspace & {
  bench?: Workbench;
  setSelection: (selection: string) => void;
  sync: (id: string, revision?: number, reset?: boolean) => void;
  guard: { current: Guard | undefined };
  protected: { current: boolean };
  navigate: (url: string, confirmed?: boolean) => Promise<void>;
};
const WorkspaceContext = createContext<Navigation | null>(null);
export const useWorkspace = () => useContext(WorkspaceContext)!;

export function workspaceUrl(point: Workspace) {
  const query = new URLSearchParams();
  if (point.revision) query.set("revision", String(point.revision));
  if (point.baselineId) query.set("baselineId", point.baselineId);
  if (point.selection) query.set("path", point.selection);
  if (point.origin) query.set("from", workspaceUrl(point.origin));
  return `/${point.kind}/${encodeURIComponent(point.id)}${query.size ? `?${query}` : ""}`;
}

export function readPoint(kind: Point["kind"], id: string, params: URLSearchParams): Workspace {
  const revision = Number(params.get("revision"));
  const from = params.get("from")?.match(/^\/chip\/([\w-]+)(?:\?(.*))?$/);
  return {kind, id, revision: Number.isSafeInteger(revision) && revision > 0 ? revision : undefined,
    baselineId: params.get("baselineId")?.match(/^[\w-]+$/)?.[0],
    selection: params.get("path") ?? "", origin: kind === "device" && from ? readPoint("chip", from[1], new URLSearchParams(from[2])) : undefined};
}

export function WorkspaceProvider({ initial, children, bench }: { initial: Workspace; children: ReactNode; bench?: Workbench }) {
  const [local, setPoint] = useState(initial);
  const point = bench ? initial : local;
  const [session,setSession]=useState(0);
  const localGuard = useRef<Guard>(undefined);
  const guard = bench?.closeGuard ?? localGuard;
  const protectedPage = useRef(false);
  const router = useRouter();
  useEffect(() => {
    if (bench && !bench.active) return;
    const current = location.href;
    function onBack(event: PopStateEvent) {
      if (location.href === current) return;
      const blocked = bench && !bench.canLeave();
      if (!blocked && (!protectedPage.current || !guard.current)) return;
      event.stopImmediatePropagation();
      const destination = location.href;
      history.pushState(null, "", current);
      if (!blocked) void guard.current?.().then(ok => { if (ok) router.replace(destination); });
    }
    window.addEventListener("popstate", onBack, true);
    return () => window.removeEventListener("popstate", onBack, true);
  }, [point, router, bench, guard]);
  function update(next: Workspace) {
    const url = new URL(workspaceUrl(next), location.origin);
    for (const [key, value] of new URLSearchParams(location.search)) {
      if (!["revision", "baselineId", "path", "from"].includes(key)) url.searchParams.set(key, value);
    }
    history.replaceState(null, "", url);
    setPoint(next);
  }
  const value: Navigation = { ...point, bench, guard, protected: protectedPage,
    setSelection: selection => bench ? bench.update({selection}) : update({...point, selection}),
    sync: (id, revision, reset) => bench ? bench.update({id, revision, ...(reset ? {selection:''} : {})}) : update({...point, id, revision, selection: reset ? "" : point.selection}),
    async navigate(url, confirmed = false) {
      if (bench && /^\/(chip|device)\//.test(url)) return bench.open(url);
      if (bench && !bench.canLeave()) return;
      if (!confirmed && guard.current && !await guard.current()) return;
      if (bench?.onGuide) return router.push(url);
      const destination = new URL(url,location.origin);
      if (destination.pathname === location.pathname) {
        update(readPoint(point.kind,point.id,destination.searchParams));
        setSession(n=>n+1);
        return;
      }
      router.push(url);
    },
  };
  return <WorkspaceContext.Provider key={session} value={value}>{children}</WorkspaceContext.Provider>;
}

export function useProjectStatus(name: string, dirty: boolean, busy: boolean) {
  const report = useWorkspace().bench?.report;
  useLayoutEffect(() => { report?.({ name, dirty, busy }); }, [report, name, dirty, busy]);
}

export function useWorkspaceGuard(confirm: Guard, when = true) {
  const { guard: guardRef, protected: protectedRef } = useWorkspace();
  useLayoutEffect(() => {
    guardRef.current = confirm;
    protectedRef.current = when;
    return () => { guardRef.current = undefined; protectedRef.current = false; };
  }, [guardRef, protectedRef, when, confirm]);
}
