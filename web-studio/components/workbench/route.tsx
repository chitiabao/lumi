"use client";

import { useSearchParams } from 'next/navigation';
import { flushSync } from 'react-dom';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CircuitBoard, FolderOpen, LoaderCircle, Waves, X } from 'lucide-react';
import { ChipStudio } from '@/features/chip/studio';
import { DeviceStudio } from '@/features/device/studio';
import { chips } from '@/lib/api/chip';
import { devices } from '@/lib/api/projects';
import { readPoint, workspaceUrl, WorkspaceProvider, type ProjectStatus, type Workspace, type Workbench } from './workspace';

type Tab = ProjectStatus & { key: number; point: Workspace; guide?: string; closeGuard: Workbench['closeGuard'] };
function newTab(key: number, point: Workspace, guide?: string): Tab {
  return { key, point, guide, closeGuard: { current: undefined }, name: '正在加载', dirty: false, busy: false };
}

function ProjectPicker({ open, dismiss }: { open: Workbench['open']; dismiss: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<(Workspace & { name: string })[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    let active = true;
    Promise.allSettled([chips.list(), devices.list()]).then(results => {
      if (!active) return;
      setItems(results.flatMap((result, i) => result.status === 'fulfilled' ? result.value.map(p => ({
        kind: i ? 'device' as const : 'chip' as const, name: p.name, id: p.projectId, selection: '', revision: p.revision,
      })) : []));
      setError(results.flatMap((result, i) => result.status === 'rejected' ? [`无法读取${i ? '器件' : '芯片'}工程`] : []).join('，'));
    });
    return () => { active = false; dialog.close(); };
  }, []);
  const list = items?.filter(p => `${p.name} ${p.id}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <dialog ref={ref} aria-label="打开工程" onCancel={dismiss} className="workbench m-auto w-[min(480px,95vw)] rounded-xl border bg-panel p-4 text-foreground shadow-xl backdrop:bg-black/60">
    <header className="mb-3 flex items-center justify-between"><h2 className="font-semibold text-heading">打开工程</h2><button onClick={dismiss} aria-label="关闭工程列表"><X size={16}/></button></header>
    <input type="search" aria-label="搜索已保存工程" placeholder="搜索工程名称或编号" className="mb-3 w-full rounded border bg-control px-3 py-2" value={query} onChange={e => setQuery(e.target.value)}/>
    <div className="max-h-[48dvh] overflow-auto">
      {error && <p role="alert" className="text-warning">{error}</p>}
      {list?.map(item => <button className="flex w-full items-center gap-3 rounded px-2 py-2 text-left hover:bg-hover" key={item.kind + item.id} onClick={() => open(workspaceUrl(item))}>
        {item.kind === 'chip' ? <CircuitBoard size={16}/> : <Waves size={16}/>}
        <span className="flex-1 truncate">{item.name}</span><small className="text-muted-foreground">{item.kind === 'chip' ? '芯片' : '器件'} · {item.id.slice(0, 7)} · r{item.revision}</small>
      </button>)}
      {!list ? '读取中…' : !list.length && !error && (query ? '未找到匹配工程' : '暂无已保存工程，可新建空白芯片。')}
    </div>
    <footer className="mt-3 flex gap-4 border-t pt-3 text-accent-foreground"><button onClick={() => open('/chip/blank')}>新建空白芯片</button><button onClick={() => open('/chip/draft-benes')}>打开 4×4 范例</button></footer>
  </dialog>;
}

function Panel({tab, bench, patch, children}: {tab: Tab; bench: Omit<Workbench, 'report' | 'update' | 'closeGuard'>; patch: (key: number, changes: Partial<Workspace>, status?: ProjectStatus) => void; children: ReactNode}) {
  const key = tab.key;
  const report = useCallback((status: ProjectStatus) => patch(key, {}, status), [key, patch]);
  const update = useCallback((changes: Partial<Workspace>) => patch(key, changes), [key, patch]);
  return <div hidden={!bench.active} data-project-panel={key}>
    <WorkspaceProvider initial={tab.point} bench={{...bench, update, report, closeGuard: tab.closeGuard}}>{children}</WorkspaceProvider>
  </div>;
}

type Replay = { projects: (Workspace & { content: ReactNode })[]; onGuide: () => void; navigate: (url: string) => void };

export function WorkspaceRoute({ kind, id, replay }: Pick<Workspace, 'kind' | 'id'> & { replay?: Replay }) {
  const params = useSearchParams();
  const [tabs, setTabs] = useState(() => replay ? replay.projects.map(({kind,id,selection}, i) => newTab(i, {kind,id,selection})) : [newTab(0, readPoint(kind, id, params), params.get('guide') ?? undefined)]);
  const [selected, setActive] = useState(0);
  const active = replay ? tabs.find(t => t.point.kind === kind)!.key : selected;
  const [picker, setPicker] = useState(false);
  const serial = useRef(0);
  const current = tabs.find(t => t.key === active)!;
  const patch = useCallback((key: number, changes: Partial<Workspace>, status?: ProjectStatus) => {
    setTabs(prev => prev.map(t => t.key !== key ? t : status ? {...t, ...status} : {...t, point: {...t.point, ...changes}}));
  }, []);
  useLayoutEffect(() => {
    if (replay) return;
    const url = workspaceUrl(current.point);
    if (location.pathname + location.search !== url) history.replaceState(null, '', url);
  }, [current.point, replay]);
  useLayoutEffect(() => {
    document.querySelector('.studio-project-tabs [aria-current="page"]')?.scrollIntoView({block:'nearest', inline:'nearest'});
  }, [active]);
  function open(url: string) {
    if (replay) return replay.navigate(url);
    setPicker(false);
    const dest = new URL(url, location.origin);
    const [, domain, project] = dest.pathname.split('/');
    const point = readPoint(domain as Workspace['kind'], decodeURIComponent(project), dest.searchParams);
    const found = tabs.find(t => t.point.kind === point.kind && t.point.id === point.id && point.id !== 'blank' &&
      (!point.origin || JSON.stringify(point.origin) === JSON.stringify(t.point.origin)));
    if (found && (!point.revision || point.revision === found.point.revision) && (!point.baselineId || point.baselineId === found.point.baselineId)) {
      if (point.selection) patch(found.key, {selection:point.selection});
      setActive(found.key);
      return;
    }
    const next = newTab(++serial.current, point, dest.searchParams.get('guide') ?? undefined);
    setTabs(prev => found && !found.dirty && !found.busy ? prev.map(t => t.key === found.key ? next : t) : [...prev, next]);
    setActive(next.key);
  }
  async function close(tab: Tab) {
    if (tab.busy) return;
    if (tab.dirty && active !== tab.key) flushSync(() => setActive(tab.key));
    if (tab.dirty && !await tab.closeGuard.current?.()) return;
    const remaining = tabs.filter(t => t !== tab);
    if (active === tab.key) setActive(remaining.at(-1)!.key);
    else if (tab.dirty) setActive(active);
    setTabs(prev => prev.filter(t => t.key !== tab.key));
  }
  function canLeave() {
    const other = tabs.find(t => t.key !== active && (t.dirty || t.busy));
    if (!other && !current.busy) return true;
    window.alert(`“${(other ?? current).name}”${(other ?? current).busy ? '还有任务正在处理，请完成或取消后再离开' : '有未保存的修改，请先保存或关闭该标签'}。`);
    return false;
  }
  const browse = replay?.onGuide ?? (() => setPicker(true));
  const strip = <nav className="studio-project-tabs" aria-label="已打开工程">
    <button className="studio-open" onClick={browse}><FolderOpen size={15}/>打开工程</button>
    <div className="studio-tab-list">{tabs.map(t => <div key={t.key} aria-current={active === t.key ? 'page' : undefined}>
      <button onClick={() => replay ? open(workspaceUrl(t.point)) : setActive(t.key)} title={`${t.name} · ${t.point.id}`}>
        {t.busy ? <LoaderCircle className="animate-spin" size={14} aria-label="处理中"/> : t.point.kind === 'chip' ? <CircuitBoard size={14}/> : <Waves size={14}/>}
        <span>{t.name || '未命名'}</span>{t.dirty && <i aria-label="未保存"/>}
      </button>
      {!replay && tabs.length > 1 && <button className="studio-close" disabled={t.busy} aria-label={`关闭 ${t.name}`} title={t.busy ? '任务处理中' : '关闭标签，保留已保存的工程'} onClick={() => close(t)}><X size={13}/></button>}
    </div>)}</div>
  </nav>;
  return <>{picker && <ProjectPicker open={open} dismiss={() => setPicker(false)}/>}
    {tabs.map(t => <Panel key={t.key} tab={t} patch={patch} bench={{active:t.key === active, tabs:t.key === active ? strip : null, guide:t.guide, open, browse, canLeave, onGuide:replay?.onGuide}}>
      {replay ? replay.projects[t.key].content : t.point.kind === 'chip' ? <ChipStudio/> : <DeviceStudio/>}
    </Panel>)}
  </>;
}
