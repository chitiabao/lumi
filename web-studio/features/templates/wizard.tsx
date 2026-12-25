"use client";

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { useWorkspace } from '@/components/workbench/workspace';
import { chips } from '@/lib/api/chip';
import { chipConfig } from '@/lib/contracts/chip';
import { deviceSchema } from '@/lib/contracts/device';
import { devices } from '@/lib/api/projects';
import { getDeviceExample } from '@/lib/api/device';
import { catalog, detail, inspect, type Config, type Meta } from './catalog';
import { Settings } from './settings';
import { Preview } from './preview';

const groups = {chip: '芯片工程', circuit: '子电路', device: '基础器件'};
const steps = ['选模板', '基础设置', '确认与启动'];
const message = (e: unknown) => e instanceof Error ? e.message : '操作失败，请重试';

export function useWizard() {
  const [start, setStart] = useState<string>();
  return { show: (id = 'benes') => setStart(id), wizard: start && <Wizard start={start} close={() => setStart(undefined)} /> };
}

function Wizard({start, close}: {start: string; close: () => void}) {
  const router = useRouter();
  const workspace = useWorkspace();
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<Meta[]>([]);
  const [query, setQuery] = useState('');
  const [id, setId] = useState(start);
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState<{meta: Meta; config: Config}>();
  const [edited, setEdited] = useState<Config>();
  const [archive, setArchive] = useState<object>();
  const [check, setCheck] = useState<{config: Config; hint?: string; error?: string}>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const {meta, config: defaults} = selected ?? {};
  const config = edited ?? defaults;
  const ready = config && check?.config === config && check?.hint;
  const filtered = items.filter(m => [m.name,m.summary,m.category,groups[m.kind]].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const controller = new AbortController();
    catalog(controller.signal).then(setItems, e => {if (!controller.signal.aborted) setError(message(e));});
    return () => {controller.abort();el.close();};
  }, []);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    detail(id, controller.signal).then(value => { if (!controller.signal.aborted) setSelected(value); }, e => {if (!controller.signal.aborted) setError(message(e));});
    return () => controller.abort();
  }, [id]);
  useEffect(() => {
    if (!config || !step) return;
    const controller = new AbortController();
    const timer = setTimeout(() => inspect(config, controller.signal).then(hint => {
      if (!controller.signal.aborted) setCheck({config, hint});
    }, e => { if (!controller.signal.aborted) setCheck({config, error: message(e)}); }), 220);
    return () => {clearTimeout(timer);controller.abort();};
  }, [config, step]);
  function choose(next: string) {
    if (id === next) return;
    setId(next);setError('');setSelected(undefined);setEdited(undefined);setArchive(undefined);
  }
  async function importFile(file: File) {
    setBusy(true);
    try {
      const raw = JSON.parse(await file.text());
      const packed = raw.format === 'lumi-chip-archive/1' || raw.format === 'lumi-device-archive/1';
      const value = packed ? (raw.snapshot ?? raw.project)?.config : raw.config ?? raw;
      const data = value?.design ? chipConfig.parse(value) : deviceSchema.parse(value);
      const template = await detail('design' in data ? 'blank' : 'new', new AbortController().signal);
      choose('');setSelected({meta: {...template.meta, name: file.name, example: undefined}, config: data});
      setArchive(packed ? raw : undefined);setStep(1);setError('');
    } catch(e) { setError(`导入失败 · ${message(e)}`); }
    finally {setBusy(false);}
  }
  async function next() {
    if (step === 1 && !workspace?.bench && workspace?.guard.current && !await workspace.guard.current()) return;
    setStep(step + 1);
  }
  async function create(example = false) {
    if (!config || !ready || busy || !meta) return;
    setBusy(true);setError('');
    try {
      const guide = encodeURIComponent(meta.id);
      const enter = (url: string) => {
        if (workspace?.bench) { close(); workspace.bench.open(url); }
        else router.push(url);
      };
      if ('design' in config) {
        const s = archive ? await chips.import(archive) : await chips.save(config);
        enter(`/chip/${s.projectId}?revision=${s.revision}&guide=${guide}`);
      } else {
        const data = example && meta.example ? await getDeviceExample(meta.example, new AbortController().signal) : undefined;
        const s = archive ? await devices.import(archive) : await devices.save(data?.config ?? config, data);
        enter(`/device/${s.projectId}?revision=${s.revision}&guide=${guide}`);
      }
    } catch(e) {setError(message(e));setBusy(false);}
  }
  function dismiss() { if (!busy) { if (step || edited) setClosing(true); else close(); } }
  return <dialog ref={dialog} aria-label="新建工程" onCancel={e => {e.preventDefault();dismiss();}} className="workbench m-auto flex h-[min(800px,94dvh)] w-[min(1120px,96vw)] flex-col gap-4 rounded-xl border bg-panel p-5 text-foreground shadow-xl backdrop:bg-black/65">
    <header className="flex flex-wrap items-center gap-5 border-b pb-4"><h1 className="text-lg font-semibold text-heading">新建工程</h1>
      {steps.map((label,i) => <span key={label} aria-current={i === step ? 'step' : undefined} className={i === step ? 'font-semibold text-accent-foreground' : 'text-muted-foreground'}>{i+1}　{label}</span>)}
      <Button variant="ghost" className="ml-auto" disabled={busy} onClick={dismiss}>关闭</Button>
    </header>
    {closing && <div role="alert" className="flex items-center gap-3 text-warning">退出将丢弃向导内的设置。<Button onClick={() => setClosing(false)}>继续编辑</Button><Button variant="outline" onClick={close}>退出向导</Button></div>}
    <div className="grid min-h-0 flex-1 gap-5 overflow-auto md:grid-cols-[minmax(210px,25%)_1fr]">
      {step === 0 ? <aside className="space-y-3 overflow-auto border-r pr-3">
        <input type="search" placeholder="搜索模板或用途" aria-label="搜索模板" value={query} onChange={e => setQuery(e.target.value)} className="w-full rounded border bg-control px-3 py-2"/>
        {Object.entries(groups).map(([kind,label]) => <details key={kind} open><summary className="cursor-pointer py-1 font-semibold">{label}</summary>
          {filtered.filter(m => m.kind === kind).map(m => <button className="block w-full rounded px-3 py-2 text-left hover:bg-hover aria-pressed:bg-accent aria-pressed:text-accent-foreground" key={m.id} aria-pressed={id===m.id} onClick={() => choose(m.id)}>{m.name}{m.id==='joint' && ' · 联合优化'}</button>)}</details>)}
        {!filtered.length && <p>{items.length ? '未找到匹配的模板' : '正在加载模板…'}</p>}
      </aside> : <aside className="space-y-3 overflow-auto border-r pr-3"><h2 className="text-base font-semibold">{meta?.name}</h2><p>{meta?.summary}</p>{config && <Preview config={config}/>}
        {!edited && !archive && <p className="text-xs text-muted-foreground">{meta?.estimateHint}</p>}<p role="status" className="text-accent-foreground">{ready || (check?.config===config && check?.error ? '预检未通过' : '预检中…')}</p></aside>}
      {config && meta && <section key={step} className="min-h-0 space-y-4 overflow-auto pr-3">
        {step===0 ? <><h2 className="text-xl font-semibold text-heading">{meta.name}</h2><p>{meta.description}</p><Preview config={config}/>
          <p>{meta.preview.ports.map(p => p.id).join(' · ')}</p><p>{meta.study}　{meta.estimateHint}</p></> : step===1 && !archive ? <div className="studio-inspector-scroll"><Settings config={config} onChange={setEdited}/></div> : <>
          <h2 className="text-xl font-semibold text-heading">{config.name}</h2>
          {archive && <p>按完整归档恢复原始修订与结果，进入工作台后可编辑。</p>}
          {'design' in config ? <p>{config.test.centerNm} nm · 目标 {config.control.target.join('、') || '相干激励'} · 插损 ≤ {config.rules.maxLossDb} dB · 串扰 ≤ {config.rules.maxXtDb} dB</p> : <p>{config.material} {config.thicknessNm} nm · {config.widthUm} × {config.heightUm} μm · 网格 {config.gridNm} nm · {config.ports.length} 端口 · {config.cases.length} 工况 · {config.objectives?.length} 项目标</p>}
          <h3 className="font-semibold">创建后引导</h3><ol className="list-inside list-decimal space-y-1">{meta.nextSteps.map(s => <li key={s.label}>{s.label}</li>)}</ol>
          {meta.example && <p className="text-muted-foreground">示例使用已登记的真实预计算结果，修改设置后请创建并自行运行。</p>}
        </>}
        {step!==1 && <div className="space-y-2 border-t pt-3 text-muted-foreground"><h3 className="text-heading">模型假设与适用边界</h3>{[...meta.assumptions,...meta.limits].map(line => <p key={line}>{line}</p>)}</div>}
      </section>}
    </div>
    {(error || (step>0 && check?.config===config && check?.error)) && <p className="max-h-20 overflow-auto text-warning" role="alert">{error || check?.error}</p>}
    <footer className="flex flex-wrap justify-end gap-2 border-t pt-4">
      {step === 0 ? <><label className="cursor-pointer rounded border px-3 py-2 focus-within:ring">从 JSON / 归档导入<input className="sr-only" type="file" accept=".json" disabled={busy} onChange={e => {const f=e.target.files?.[0];if(f)void importFile(f);e.target.value='';}}/></label><Button variant="outline" onClick={() => choose('blank')}>空白工程</Button></> : <Button disabled={busy} variant="outline" onClick={() => {setStep(step-1);setError('');}}>上一步</Button>}
      <span className="flex-1"/>{step<2 ? <Button onClick={next} disabled={busy||!config||step===1&&!ready}>下一步</Button> : <>
        {meta?.example && <Button variant="outline" disabled={busy||!ready||!!edited} onClick={() => create(true)}>创建并运行示例</Button>}
        <Button disabled={busy||!ready} onClick={() => create()}>创建并进入工作台</Button></>}
    </footer>
  </dialog>;
}
