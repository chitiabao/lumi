"use client";

import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { compatibilityIssue, modelPaths, phaseWarning } from '@/features/chip/models';
import { ModelActions, ModelPicker } from '@/features/schematic/ModelPicker';
import { locate } from '@/features/schematic/net';
import { catalog, type Meta } from '@/features/templates/catalog';
import { chips } from '@/lib/api/chip';
import { models, type ChipLibraryEntry } from '@/lib/api/models';
import { z } from 'zod';
import { devices } from '@/lib/api/projects';
import type { ChipConfig, ChipModel } from '@/lib/contracts/generated';
import { useWorkspace, workspaceUrl } from './workspace';

type Props = {
  show: (id: string) => void;
  importControl?: ReactNode;
  config?: ChipConfig;
  selection?: string;
  onSelect?: (path: string) => void;
  onChange?: (config: ChipConfig) => void;
};

const tabs = ['模板', '我的工程', '模型库', '示例', '外部导入'];
const modelNames = { coupler: '耦合器', phase: '移相器', waveguide: '波导', extracted: '提取模型' };
const loadIdeal = async () => (await chips.template('blank')).design.models.filter(m => m.kind !== 'extracted');
const sourceSchema = z.object({
  revision: z.int().positive(), deviceProjectId: z.string().min(1), taskId: z.string().min(1),
  structureVersion: z.string().min(1), portMap: z.record(z.string().min(1), z.string().min(1)),
});
const metrics = z.object({ amplitudeError: z.number(), powerError: z.number(), reflectionPower: z.number(), maxSingularValue: z.number() });
const recordsSchema = z.record(z.string(), z.object({ wavelengthNm: z.number(), continuous: metrics, solid: metrics }));

const kinds = { chip: '芯片工程', circuit: '子电路', device: '基础器件' };
const row = 'block w-full rounded-md border p-2 text-left hover:border-ring hover:bg-hover';

function useList<T>(load: (signal: AbortSignal) => Promise<T[]>, enabled = true) {
  const [items, setItems] = useState<T[]>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled || items || error) return;
    const controller = new AbortController();
    load(controller.signal).then(data => {
      if (!controller.signal.aborted) setItems(data);
    }, reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error && reason.message || '加载失败');
    });
    return () => controller.abort();
  }, [load, enabled, items, error]);
  return { items, error, retry: () => setError('') };
}

function Results<T>({ data, empty, children }: {
  data: ReturnType<typeof useList<T>>;
  empty: string;
  children: (items: T[]) => ReactNode[];
}) {
  const { items, error, retry } = data;
  if (error) return <div role="alert" className="space-y-1 text-warning">
    <p>{error}</p><Button size="sm" variant="outline" onClick={retry}>重试</Button>
  </div>;
  if (!items) return <p role="status">加载中…</p>;
  const rows = children(items);
  return rows.length ? rows : <p role="status" className="text-muted-foreground">{empty}</p>;
}

function matches(query: string, ...fields: string[]) {
  return fields.join(' ').toLowerCase().includes(query.trim().toLowerCase());
}

export function filterTemplates(items: Meta[], query: string, examples: boolean) {
  return items.filter(m => (!examples || m.example) && matches(query, m.name, m.id, kinds[m.kind], m.category, m.summary, m.description, m.study));
}

export function sourceRevision(entry: ChipLibraryEntry) {
  const parsed = sourceSchema.safeParse(entry.model.calibration.source);
  if (!parsed.success) return;
  const { revision, deviceProjectId, taskId, structureVersion, portMap } = parsed.data;
  if (deviceProjectId !== entry.deviceProjectId || taskId !== entry.taskId || structureVersion !== entry.structureVersion) return;
  const pairs = Object.entries(portMap);
  if (!pairs.length || pairs.length !== Object.keys(entry.portMap).length || pairs.some(([key, value]) => entry.portMap[key] !== value)) return;
  return revision;
}

function Verification({ model }: { model: ChipModel }) {
  const parsed = recordsSchema.safeParse(model.calibration.records);
  const records = parsed.success ? Object.values(parsed.data).sort((a, b) => a.wavelengthNm - b.wavelengthNm) : [];
  return <details>
    <summary className="cursor-pointer text-accent-foreground">查看验证记录（{records.length}）</summary>
    {typeof model.calibration.scope === 'string' && <p>{model.calibration.scope}</p>}
    {!records.length && <p>暂无完整验证记录</p>}
    <div className="max-h-64 overflow-auto tabular-nums">
      {records.map(record => <section key={record.wavelengthNm} className="mt-1 border-t pt-1">
        <strong>{record.wavelengthNm} nm</strong>
        {(['continuous', 'solid'] as const).map(stage => {
          const data = record[stage];
          return <div key={stage} className="mt-1">
            <p>{stage === 'continuous' ? '连续结构' : '固化结构'}</p>
            <p>复振幅误差 {data.amplitudeError}</p><p>功率误差 {data.powerError}</p>
            <p>反射功率比 {data.reflectionPower}</p><p>最大奇异值 {data.maxSingularValue}</p>
          </div>;
        })}
      </section>)}
    </div>
  </details>;
}

type Target = { config?: ChipConfig; selection?: string; current?: ChipModel };

function EntryActions({ entry, config, selection = '', current }: Target & { entry: ChipLibraryEntry }) {
  const workspace = useWorkspace();
  const preview = useContext(ModelActions);
  const [name, setName] = useState(entry.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<{ name: string; id: string }>(undefined);
  const placement = config && compatibilityIssue(config, entry.model);
  const replacement = config && current && compatibilityIssue(config, entry.model, current);
  const unsaved = !workspace?.revision;
  async function create() {
    const title = name.trim();
    if (!title || busy) return;
    setBusy(true);
    setError('');
    try {
      if (request.current?.name !== title) request.current = { name: title, id: crypto.randomUUID() };
      const snapshot = await chips.fromModel(entry, title, request.current.id);
      const design = snapshot.config.design;
      const selection = design.circuits.find(c=>c.id===design.root)?.instances[0]?.id ?? '';
      await workspace.navigate(workspaceUrl({ kind: 'chip', id: snapshot.projectId, revision: snapshot.revision, selection }));
      request.current = undefined;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }
  return <div className="space-y-1">
    <label>新芯片名称<input value={name} disabled={busy} onChange={e => setName(e.target.value)}/></label>
    <Button size="sm" disabled={busy || !name.trim() || entry.model.calibration.verified !== true} onClick={create}>{busy ? '正在新建…' : '用此模型新建芯片'}</Button>
    {error && <p role="alert" className="text-warning">{error}</p>}
    {config && preview && <>
      {unsaved && <p>请先保存当前芯片，再添加或替换模型。</p>}
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="outline" disabled={unsaved || !!placement} onClick={() => preview(locate(config.design, selection).prefix, entry, 'place')}>添加到当前电路</Button>
        <Button size="sm" variant="outline" disabled={unsaved || !current || !!replacement} onClick={() => preview(selection, entry, 'current')}>替换兼容实例</Button>
      </div>
      {placement && <p className="text-warning">{placement}</p>}
      {replacement && replacement !== placement && <p className="text-warning">无法替换 {selection}，{replacement}</p>}
      {current && !replacement && <p>可替换 {selection}，保留原接线。请在预览中核对实例参数。</p>}
    </>}
  </div>;
}

export function ModelCard({ model, entry, paths = [], ...target }: Target & { model: ChipModel; entry?: ChipLibraryEntry; paths?: string[] }) {
  const workspace = useWorkspace();
  const revision = entry && sourceRevision(entry);
  const [sourceError,setSourceError]=useState('');
  async function openSource(){
    try{
      const result=await models.source(model);
      if(result.deviceProjectId!==entry?.deviceProjectId||revision!==result.revision)throw new Error('来源不匹配');
      await workspace.navigate(workspaceUrl({kind:'device',id:result.deviceProjectId,revision,selection:''}));
    }catch{setSourceError('仅模型快照，无法打开来源')}
  }
  return <article className="min-w-0 space-y-1 rounded-md border p-2">
    <h4 className="font-semibold text-heading">{entry?.name ?? modelNames[model.kind]} · v{entry?.version ?? model.version}</h4>
    <p className="text-muted-foreground">{entry?.id ?? model.id} · {model.minNm}–{model.maxNm} nm</p>
    {entry ? <>
      <p>来源 提取 · {entry.deviceProjectId} {revision && `r${revision}`}</p>
      <p>任务 {entry.taskId} · 结构 {entry.structureVersion}</p>
      <p>{model.calibration.verified === true ? '已校准' : '未通过校准'} · 仅限采样波长</p>
      <p>引用芯片工程 {entry.references.join('、') || '无'}</p>
    </> : <p>来源 理想模型</p>}
    {paths.length > 0 && <p>当前芯片引用 {paths.join('、')}</p>}
    <details>
      <summary className="cursor-pointer">端口（{model.ports.length}）</summary>
      {model.ports.map(port => <p key={port.id}>{port.id} · {port.direction === 'in' ? '输入' : '输出'} · {port.mode}</p>)}
      {entry && <p>映射 {Object.entries(entry.portMap).map(([a,b]) => `${a}→${b}`).join('、') || '无'}</p>}
      <p>参考面 {model.reference}</p>
    </details>
    <Verification model={model}/>
    {entry && <EntryActions entry={entry} {...target}/>}
    {entry && (revision ? <Button size="sm" variant="outline" onClick={openSource}>打开器件 r{revision}</Button>
      : <p className="text-warning">缺少有效来源版本，仅模型快照，无法打开来源</p>)}
    {sourceError&&<p role="alert" className="text-warning">{sourceError}</p>}
  </article>;
}

function ModelTarget({ config, selection, onSelect, onChange, entries }: Omit<Props, 'show'> & {entries:ChipLibraryEntry[]}) {
  if (!config || !onChange) return null;
  const instances = modelPaths(config).filter(({ model }) => model.kind !== 'phase');
  const current = instances.find(item => item.path === selection);
  if (!instances.length) return <p className="text-muted-foreground">当前芯片没有可替换模型的实例</p>;
  return <div className="space-y-2 border-b pb-2 [&_section]:space-y-1 [&_section_div]:flex [&_section_div]:flex-wrap [&_section_div]:gap-1">
    {onSelect && <select aria-label="目标实例" value={current?.path ?? ''} onChange={e => onSelect(e.target.value)}>
      <option value="" disabled>选择芯片实例</option>
      {instances.map(({ path }) => <option key={path} value={path}>{path}</option>)}
    </select>}
    {current ? <ModelPicker key={current.path} library={entries} config={config} path={current.path} onChange={onChange}/>
      : <p className="text-muted-foreground">选择耦合器、波导或提取模型实例后可替换模型。{phaseWarning}。</p>}
  </div>;
}

export function Library({ show, config, selection, onSelect, onChange, importControl }: Props) {
  const workspace = useWorkspace();
  const [active, setActive] = useState('模板');
  const [modelsVisited, setModelsVisited] = useState(false);
  const templates = useList(catalog);
  const chipProjects = useList(chips.list, active === '我的工程');
  const deviceProjects = useList(devices.list, active === '我的工程');
  const projects = [['chip', '芯片', chipProjects], ['device', '器件', deviceProjects]] as const;
  const extracted = useList(models.list, modelsVisited);
  const local = config?.design.models.filter(model => model.kind !== 'extracted');
  const ideal = useList(loadIdeal, modelsVisited && !local?.length);
  const paths = config && active === '模型库' ? modelPaths(config) : [];
  const current = paths.find(item => item.path === selection)?.model;
  const references = (model: ChipModel) => paths.filter(item => item.model.id === model.id).map(item => item.path);
  const [query, setQuery] = useState('');
  const empty = (label: string) => query.trim() ? `没有匹配的${label}` : `暂无${label}`;
  function open(kind: 'chip' | 'device', id: string, revision?: number) {
    void workspace.navigate(workspaceUrl({ kind, id, revision, selection: '' }));
  }
  return <Tabs value={active} onValueChange={tab => { setActive(tab); if (tab === '模型库') setModelsVisited(true); }} className="min-w-0 wrap-anywhere text-xs [&_[role=tabpanel]]:space-y-2 [&_[role=tabpanel]]:text-xs">
    <TabsList aria-label="器件库" className="h-auto w-full flex-wrap">
      {tabs.map(tab => <TabsTrigger key={tab} value={tab} className="flex-auto px-1 text-xs">{tab}</TabsTrigger>)}
    </TabsList>
    {active !== '外部导入' && <input type="search" aria-label="搜索器件库" placeholder="搜索当前分类" value={query} onChange={e => setQuery(e.target.value)}/>}
    {['模板', '示例'].map(tab => <TabsContent key={tab} value={tab}>
      <Results data={templates} empty={empty(tab)}>{items => filterTemplates(items, query, tab === '示例').map(m =>
        <button key={m.id} data-sample={workspace?.bench?.onGuide && ['benes','xor'].includes(m.id) || undefined} className={row} onClick={() => show(m.id)}>
          <strong className="text-heading">{m.name}</strong>
          <span className="my-1 block text-muted-foreground">{kinds[m.kind]} · {m.category}</span>
          {m.summary}
          <span className="mt-1 block text-accent-foreground">{workspace?.bench?.onGuide ? ['benes','xor'].includes(m.id) ? '打开交互样例' : '完整版可用' : tab === '示例' ? '在向导中查看示例' : '用此模板新建'}</span>
        </button>)}</Results>
    </TabsContent>)}
    <TabsContent value="我的工程">
      {projects.map(([kind, label, data]) => <section key={kind} className="space-y-2">
        <h3 className="font-semibold text-heading">{label}工程</h3>
        <Results data={data} empty={empty(`${label}工程`)}>{items => items.filter(p => matches(query, p.name, p.projectId, label)).map(p =>
          <button key={p.projectId} className={row} onClick={() => open(kind, p.projectId, p.revision)}>
            {p.name}<span className="mt-1 block text-muted-foreground">D{p.designVersion} · r{p.revision}</span>
          </button>)}</Results>
      </section>)}
    </TabsContent>
    <TabsContent value="模型库" forceMount={modelsVisited || undefined} className="data-[state=inactive]:hidden">
      <ModelTarget config={config} entries={extracted.items??[]} selection={selection} onSelect={onSelect} onChange={onChange}/>
      <h3 className="font-semibold text-heading">理想模型</h3>
      <Results data={local?.length ? { ...ideal, items: local, error: '' } : ideal} empty={empty('理想模型')}>{items => items.filter(m => matches(query, '理想模型', modelNames[m.kind], m.id, m.version)).map(m =>
        <ModelCard key={m.id} model={m} paths={references(m)}/>)}</Results>
      <h3 className="font-semibold text-heading">提取模型</h3>
      <Results data={extracted} empty={empty('提取模型')}>{items => items.filter(m => matches(query, '提取模型', m.name, m.id, m.version, m.taskId, m.deviceProjectId, ...m.references)).map(m =>
        <ModelCard key={`${m.id}@${m.version}`} model={m.model} entry={m} paths={references(m.model)} config={config} selection={selection} current={current}/>)}</Results>
    </TabsContent>
    <TabsContent value="外部导入" className="min-w-0 [&_button]:max-w-full">
      {importControl ?? <p className="text-muted-foreground">当前工作台暂无可用导入方式</p>}
    </TabsContent>
  </Tabs>;
}
