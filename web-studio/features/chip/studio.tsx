"use client";
import { Fragment, useRef, useState, type ReactNode } from 'react';
import { Inspector } from '@/features/schematic/Inspector';
import { addPorts, endpoints, locate, occupied, owner } from '@/features/schematic/net';
import { FolderOpen, Save, Play, History, Square, RefreshCw, SlidersHorizontal, Cpu, ClipboardCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { WorkbenchShell, useWorkbenchPanels } from '@/components/workbench/shell';
import { workspaceUrl, useWorkspace } from '@/components/workbench/workspace';
import { chips } from '@/lib/api/chip';
import { useWizard } from '@/features/templates/wizard';
import { Library } from '@/components/workbench/library';
import { Guide } from '@/features/templates/guide';
import { useChip } from './session';
import { Excitation } from './excitation';
import { Matrix, Routing, type Focus, type Report } from './routing';
import { Schematic } from '@/features/schematic';
import { devices } from '@/lib/api/projects';
import { models } from '@/lib/api/models';
import { detail } from '@/features/templates/catalog';
import { deviceSchema } from '@/lib/contracts/device';
import { modelPaths } from './models';
import { Experiments } from './comparison';
import { ModelActions } from '@/features/schematic/ModelPicker';
import type { ChipModelChangePreview,ChipModelChangeIntent } from '@/lib/contracts/generated';
import { AssistantPanel } from '@/features/assistant/assistant-panel';
import { explainChip, type ChipProject } from '@/lib/ai/chip';
import { flushSync } from 'react-dom';
import { Evidence } from '@/features/verification/evidence';
import './studio.css';

type Replay = NonNullable<Parameters<typeof useChip>[0]> & {
  controls: ReactNode; summary: ReactNode; reset: () => void;
  assistant: (close: () => void) => ReactNode;
  focus: Focus; choose: (focus: Focus) => void; swap: (input: number, output: number) => void;
};

export function ChipStudio({ replay }: { replay?: Replay } = {}){
  const s=useChip(replay);
  const {show,wizard}=useWizard();
  const {config:c,job,run,saved,busy,estimate}=s;
  const workspace=useWorkspace();
  const [tab,setTab]=useState('工程');
  const projectPane=useRef<HTMLDivElement>(null);
  const {selection,setSelection}=workspace;
  const panels=useWorkbenchPanels();
  const path=selection.split('/').filter(Boolean);
  function reveal(target: 'name'|'instance'|'add') {
    open('工程');
    requestAnimationFrame(()=>{
      const node=projectPane.current?.querySelector<HTMLElement>(target==='name'?'input':target==='instance'?'[data-instance]':'select[aria-label="实例类型"]');
      if (!node) return;
      const section=node.closest('details');
      if(section)section.open=true;
      node.focus({preventScroll:true});
      node.scrollIntoView({block:'nearest'});
    });
  }
  function open(next:string){setTab(next);panels.showInspector();}
  const [picked,setPicked]=useState<Focus>();
  const [pending,setPending]=useState<{preview:ChipModelChangePreview;requestId:string;projectId:string;error?:string}>();
  const generation=useRef(0);
  async function previewChange(intent:Partial<ChipModelChangeIntent>){
    if(busy)return s.setNotice('正在处理当前任务，请在任务结束后预览变更。');
    if(!saved||s.dirty)return s.setNotice('请先保存当前芯片，再预览变更。草稿已保留。');
    const id=++generation.current;
    try{
      const preview=await chips.preview(saved.projectId,{expectedRevision:saved.revision,...intent});
      if(id===generation.current)setPending({preview,projectId:saved.projectId,requestId:crypto.randomUUID()});
    }catch(e){if(id===generation.current)s.error(e)}
  }
  async function apply(retest:boolean){
    if(!pending)return;
    try{
      const {preview}=await s.commit(pending.preview,retest,pending.requestId);
      setPending(undefined);
      if(preview.instanceId){setSelection([preview.intent.path,preview.instanceId].filter(Boolean).join('/'));open('工程')}
      s.setNotice(retest?'已应用，固定复测已提交。请在结果栏查看任务。':'已保存变更，可在历史中查看修订。');
    }catch(e){setPending({...pending,error:e instanceof Error?e.message:String(e)})}
  }
  const preview=pending&&pending.projectId===saved?.projectId&&pending.preview.intent.expectedRevision===saved.revision?pending.preview:undefined;
  const blocked=busy||s.dirty||!!preview?.conflicts.length||!!preview?.missing.length;
  const r=run?.result.matrices?run.result as Report:undefined;
  const index=Math.max(0,r?.matrices.findIndex(m=>m.target.join()===s.conditions?.control.target.join()&&m.wavelengthNm===s.conditions.test.centerNm)??0);
  const focus=replay?.focus ?? (picked&&picked.id===run?.taskId?picked:{id:run?.taskId??'',index,input:0,output:(r?.matrices[index]?.target[0]??1)-1});
  if(!c)return <>{workspace.bench?.tabs}<section className="flex min-h-[80dvh] flex-col items-center justify-center gap-4">{s.discardDialog}<h1>lumi　芯片工程</h1>{s.notice||'正在读取工程…'}{s.notice&&<Button onClick={s.retry}>重新连接</Button>}<Button variant="ghost" onClick={()=>workspace.navigate('/')}>工程中心</Button><Button variant="ghost" onClick={()=>workspace.navigate('/device/new')}>独立器件工作台</Button></section></>;
  const location=locate(c.design,selection);
  const root=c.design.circuits.find(item=>item.id===c.design.root);
  const empty=!root?.instances.length;
  const used=root&&occupied(root);
  const free=root?endpoints(c.design,root).filter(p=>!used?.has(p.key)).length:0;
  const valid=!!estimate&&!estimate.issues.length;
  const noLight=c.test.mode==='single'&&!Object.values(c.test.inputs).some(input=>input.re||input.im);
  const mode={single:'相干激励',route:'当前排列',all:'全部排列',sweep:'全排列扫频'}[c.test.mode];
  const selected=modelPaths(c).find(item=>item.path===selection)?.model;
  const linked=selected?.calibration.source as {deviceProjectId?:string}|undefined;
  const assistantProject:ChipProject={
    chip:'chip-v1', projectId:saved?.projectId??workspace.id, name:c.name,
    revision:replay?'预计算回放':saved?`D${saved.designVersion}/r${saved.revision}`:'草稿', selection,
    available:!busy, configVersion:s.configVersion,
    target:c.control.target, centerNm:c.test.centerNm, rules:c.rules, modelIds:c.design.models.map(m=>`${m.id}@${m.version}`),
    selectedModel:selected&&{id:selected.id,version:selected.version,deviceProjectId:linked?.deviceProjectId},
    task:{id:job?.taskId??run?.taskId,status:busy?job?.status??'submitting':run?'complete':'idle',iteration:job?.done??0,total:job?.total??0},
    report:run?[`${s.stale?'历史结果，条件已变更':'当前结果'} · ${run.source} · r${run.revision}`,...explainChip(run)]:[],
  };
  const row=r?.records[focus.index*r.matrices[focus.index].inputIds.length+focus.input];
  const route=row?.path??[];
  const design=async (instance:string)=>{
    if (replay) return replay.onGuide();
    if(!saved||s.dirty||busy){s.setNotice('请先保存当前芯片修订，再进入器件设计');return;}
    try{
      const model=modelPaths(saved.config).find(item=>item.path===instance)?.model;
      if(!model||!['coupler','extracted'].includes(model.kind))throw new Error('请选择理想耦合器或已提取的模型');
      const source=model.kind==='extracted'?await models.source(model):undefined;
      const device=source?await devices.open(source.deviceProjectId,source.revision):await devices.save(deviceSchema.parse((await detail('coupler',new AbortController().signal)).config));
      await workspace.navigate(workspaceUrl({kind:'device',id:device.projectId,revision:device.revision,selection:'',origin:{kind:'chip',id:saved.projectId,revision:saved.revision,selection:instance,baselineId:s.baselineId}}));
    }catch(e){s.error(e)}
  };
  const obs=run?.result.coherent as {wavelengthNm:number;internal:Record<string,{power:number}>;outputs:Record<string,{power:number;re:number;im:number}>;phases:Record<string,number>}|undefined;
  const powers=s.stale?{}:row?.portPowers??Object.fromEntries(Object.entries(obs?.internal??{}).map(([k,v])=>[k,v.power]));
  const source=replay?'预计算回放':run?({live:'实时求解',cache:'缓存 · 原始实时求解',archive:'归档记录'}[run.source]):'尚未计算';
  return <>
    {s.discardDialog}{wizard}
    {preview&&<dialog aria-label="变更预览" ref={node=>{if(node&&!node.open)node.showModal()}} onCancel={event=>{if(busy)event.preventDefault();else setPending(undefined)}} className="m-auto max-h-[80vh] w-[32rem] max-w-[92vw] overflow-auto rounded-lg border bg-card p-5 text-sm text-foreground shadow-xl backdrop:bg-black/25">
      <section className="cp-stack"><h3>变更预览 · r{preview.intent.expectedRevision}</h3>
        {preview.intent.modelId&&<p>{preview.intent.modelId} · v{preview.intent.version}</p>}
        {preview.intent.baselineId&&<p>固定基线 {preview.intent.baselineId.slice(0,10)} · {preview.canRetest?'可按原条件复测':'当前无法复测'}</p>}
        {!!preview.restoredPaths.length&&<p className="cp-warn">将先撤销同一基线的候选覆盖　{preview.restoredPaths.join('、')}</p>}
        <p>影响 {preview.paths.length} 个实例 · {preview.staleRuns.length} 个旧结果保留在原修订</p>
        <div className="max-h-56 overflow-auto">{Object.keys(preview.after).map(path=>{
          const before=preview.before[path] as {model:string;version:string}|undefined;
          const after=preview.after[path] as {model:string;version:string};
          return <p className="mb-1 wrap-anywhere" key={path}>{path}　{before?`${before.model} @ ${before.version}`:'新增'} → {after.model} @ {after.version}</p>;
        })}</div>
        {preview.intent.operation==='place'&&<p>保存为未接线草稿。请连接或引出端口后再运行。</p>}
        {!!preview.missing.length&&<p className="cp-warn">缺少采样 {preview.missing.join('、')} nm</p>}
        {preview.conflicts.map(issue=><p key={issue} className="cp-warn">{issue}</p>)}
        {pending?.error&&<p role="alert" className="cp-warn">{pending.error}</p>}
        <div className="cp-row"><Button variant="ghost" disabled={busy} onClick={()=>setPending(undefined)}>取消</Button>
          <Button variant="outline" disabled={blocked} onClick={()=>apply(false)}>{{replace:'仅替换',place:'添加到当前电路',revert:'确认撤销'}[preview.intent.operation]}</Button>
          {preview.canRetest&&<Button disabled={blocked} onClick={()=>apply(true)}>替换并复测</Button>}</div>
      </section></dialog>}
    <ModelActions value={(path,entry,scope)=>previewChange({operation:scope==='place'?'place':'replace',path,modelId:entry.id,version:entry.version,scope:scope==='all'?'all':'current',baselineId:scope==='place'?'':s.baselineId})}>
    <WorkbenchShell panels={panels} domain="芯片" home={()=>workspace.navigate('/')}
      project={<nav aria-label="芯片层级" className="cp-crumbs">
        <button title="浏览并打开已保存的工程" onClick={workspace.bench?.browse}><FolderOpen size={16}/>工程库</button>
        / <button className="font-semibold text-heading" title="回到芯片顶层，编辑工程名称" onClick={()=>{setSelection('');reveal('name')}}>{c.name||'未命名'}</button>
        {path.map((id,i)=>{
          const key=path.slice(0,i+1).join('/');
          const node=locate(c.design,key).selected;
          const child=c.design.circuits.find(item=>item.id===node?.ref);
          const title=child&&selection!==key+'/'?`进入子电路 ${child.id}`:`查看实例 ${owner(key)} 的属性`;
          return <Fragment key={key}> / <button title={title} onClick={()=>{
            if(child&&selection!==key+'/'){setSelection(key+'/');reveal('add')}
            else {setSelection(key);reveal('instance')}
          }}>{node?.name||node?.ref||'实例'} <small>{id}</small></button></Fragment>;
        })}
      </nav>}
      mode={<div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">{replay?'预计算回放':saved?`D${saved.designVersion} / r${saved.revision}`:'新工程'}</span>
        <Button variant="ghost" size="sm" onClick={()=>show('blank')}>新建</Button>
        <Button variant="outline" size="sm" onClick={()=>s.perform('save')} disabled={busy||!s.dirty}><Save/>保存</Button>
        <Button variant="ghost" size="icon-sm" title="修订历史" aria-label="修订历史" onClick={()=>open('历史')}><History/></Button>
      </div>}
      actions={<>
        {replay?<><Button data-run title="实时仿真需使用完整版，当前为预计算回放" onClick={replay.onGuide}><Play/>运行仿真</Button><Button variant="ghost" size="icon-sm" aria-label="重置实验" title="重置实验" onClick={replay.reset}><RefreshCw/></Button></>:busy&&job?<Button variant="outline" onClick={s.cancel}><Square/>取消 {job.done}/{job.total}</Button>:<><Button data-run disabled={!valid||busy} onClick={()=>s.perform('run')}><Play/>运行仿真</Button><Button variant="ghost" size="icon-sm" title="跳过缓存重新求解" aria-label="重新求解" disabled={!valid||busy} onClick={()=>s.perform('fresh')}><RefreshCw/></Button></>}
      </>}
      activity={([['工程',FolderOpen],['仿真',SlidersHorizontal],['历史',History],['验证证据',ClipboardCheck]] as const).map(([t,Icon])=><button key={t} aria-pressed={panels.inspector&&t===tab} onClick={()=>panels.inspector&&t===tab?panels.hideInspector():open(t)}><Icon/>{t}</button>)}
      library={<button aria-pressed={panels.inspector&&tab==='器件库'} onClick={()=>panels.inspector&&tab==='器件库'?panels.hideInspector():open('器件库')}><Cpu/>器件库</button>}
      title={tab}
      inspector={tab==='验证证据'?<Evidence config={c} onChange={s.change}/>:<div className="cp-stack">
        {tab==='工程'?<div ref={projectPane} className="cp-stack">
          <label className="cp-name">工程名称<input readOnly={!!replay} onClick={replay?.onGuide} value={c.name} onChange={e=>s.change({...c,name:e.target.value})}/></label>
          <div className="cp-files"><button disabled={busy} onClick={replay?.onGuide ?? (()=>s.perform('copy'))}>另存为副本</button>
          <button disabled={!valid||busy} onClick={()=>s.perform('archive')}>导出工程归档</button></div>
          {location.circuit&&<Inspector key={location.prefix} onGuide={replay?.onGuide} config={c} selected={location.selected} prefix={location.prefix} circuit={location.circuit} onChange={s.change} onSelect={setSelection} onDesign={design}/>}
        </div>:tab==='器件库'?<Library show={show} config={c} selection={selection} onSelect={setSelection} onChange={s.change}
          importControl={<label onClick={replay ? e => {e.preventDefault(); replay.onGuide();} : undefined}>导入芯片归档<input type="file" accept=".json" disabled={busy} onChange={e=>{const file=e.target.files?.[0];if(file)void file.text().then(raw=>chips.import(JSON.parse(raw))).then(p=>workspace.navigate(workspaceUrl({kind:'chip',id:p.projectId,revision:p.revision,selection:''}))).catch(s.error);e.target.value=''}}/></label>}/>:tab==='历史'?<>{!s.history.length&&<small>保存后可在这里查看设计版本和修订历史。</small>}{s.history.map(h=><div className="cp-stack" key={h.revision}><h3>D{h.designVersion} / r{h.revision}</h3>{h.changes.join(' · ')}<button disabled={busy||saved?.revision===h.revision} onClick={()=>saved&&s.open(()=>chips.restore(saved,h.revision))}>恢复 r{h.revision}</button></div>)}</>:c.design.switches.length?<Routing config={c} onChange={s.change} swap={replay?.swap}/>:<Excitation config={c} onChange={s.change}/>}
        <details className="cp-assumptions"><summary>模型约定 · TE₀</summary>{c.assumptions.map(a=><small key={a}>{a}</small>)}</details>
      </div>}
      canvas={<>
        <div className="cp-study"><button onClick={()=>open('仿真')}><SlidersHorizontal size={14}/>{mode} · {replay && '中心 '}{c.test.centerNm} nm</button>
          {row&&!location.prefix&&!s.stale&&<span>{row.inputId} → {row.outputId} · {row.wavelengthNm} nm · 归一化功率</span>}
          <Guide fallback={c.design.switches.length?'benes':empty?'blank':'mzi'} locate={target=>open(target==='project'?'工程':'仿真')}/></div>
        {replay?.controls}
        {s.notice&&<div role="alert" className="cp-warn">{s.notice}{job&&!busy&&job.status==='running'&&<button onClick={()=>s.perform('resume')}>重新连接</button>}</div>}
        {!empty&&estimate?.issues.length?<div className="cp-warn">{estimate.issues.map((e,i)=><div key={i}>{e.path} · {e.field}　{e.message}，{e.action}</div>)}
          {root&&free>0&&!location.prefix&&<Button size="sm" variant="outline" onClick={()=>s.change(addPorts(c,root))}>引出 {free} 个悬空端口</Button>}
        </div>:null}
        {valid&&noLight&&<button className="cp-warn" onClick={()=>open('仿真')}>当前所有输入均为零，点击设置输入光</button>}
        <div className="cp-canvas"><Schematic config={c} onChange={s.change} selection={selection} onSelect={key=>{
            if(replay && r && root){
              const matrix = r.matrices[focus.index];
              const input = matrix.inputIds.findIndex(id => root.bindings[id] === key);
              if(input >= 0) replay.choose({...focus,input,output:matrix.target[input]-1});
            }
            setSelection(key);
            if (!replay || !panels.small) open('工程');
          }} onDesign={design} path={s.stale?[]:route} powers={powers} editing={!replay && tab==='工程'}/></div>
      </>}
      results={<section className="cp-results"><h2>{source}　{replay?.summary ?? (run&&`D${run.designVersion} / r${run.revision}`)} {s.stale&&<b>条件已改变 · 历史结果</b>}{s.modelStale&&<b>模型已替换 · 结果过期</b>}</h2>
          {!run&&<div className="cp-start">
            <p>{empty?'添加一个器件，再将它的输入和输出引出到芯片端口。':valid?'网表预检通过，运行仿真将保存当前修订及计算结果。':estimate?'按上方预检提示补齐网表，未完成的方案也可以保存。':'正在检查网表与仿真条件…'}</p>
            <div className="cp-row"><button onClick={()=>reveal('add')}>编辑电路 · {root?.instances.length??0} 个顶层实例</button>
            <button onClick={()=>open('仿真')}>设置激励 · {c.test.centerNm} nm</button>
            {valid&&<span className="cp-ok">{estimate.channels} 输入 · {estimate.samples} 采样点</span>}</div>
            <small>{c.assumptions.join(' · ')}</small>
          </div>}
          {saved&&<Experiments saved={saved} run={run} baselineId={s.baselineId} onBaseline={s.setBaselineId} onError={s.error}
            onRevert={revertId=>previewChange({operation:'revert',revertId})}
            onLocate={(item,record)=>{
              if(!s.showExperiment(record))return s.setNotice(`请先打开 r${record.revision} 并保存当前草稿，再定位此光路`);
              const matrices=(record.result as Report).matrices;
              const index=matrices.findIndex(m=>m.target.join()===item.target.join()&&m.wavelengthNm===item.wavelengthNm);
              if(index>=0)setPicked({id:record.taskId,index,input:matrices[index].inputIds.indexOf(item.inputId),output:matrices[index].outputIds.indexOf(item.outputId)});
              setSelection(item.path[0]??'');
            }}/> }
          {run&&r&&<><div className="cp-row">路径实例 {route.map(block=><button key={block} onClick={()=>{open('工程');setSelection(block);}}>{block}</button>)}</div>
            <Matrix run={run} report={r} config={c} focus={focus} choose={(next,item)=>{(replay?.choose ?? setPicked)(next);setSelection(item.path[0]??'')}} stale={s.stale}/></>}
          {obs&&<><p>相干输入 · {obs.wavelengthNm} nm　{Object.entries(obs.phases).map(([k,v])=>`${k} = ${v.toPrecision(5)} rad`).join(' · ')}</p>
          <table><thead><tr><th>出口</th><th>实部</th><th>虚部</th><th>功率 |a|²</th></tr></thead><tbody>{Object.entries(obs.outputs).map(([k,v])=><tr key={k}><th>{k}</th><td>{v.re.toPrecision(6)}</td><td>{v.im.toPrecision(6)}</td><td>{v.power.toPrecision(6)}</td></tr>)}</tbody></table></>}
          {run&&<small>{replay ? run.solver : `运行 ${run.taskId}　来源 ${run.origin}`}</small>}
      </section>}
      assistant={replay ? replay.assistant(() => panels.setAssistant(false)) : <AssistantPanel project={assistantProject} chipConfig={c} onClose={()=>panels.setAssistant(false)} execute={async(action,candidate)=>{
        if(action.name==='inspect_chip')return chips.inspect(c);
        if(action.name==='run_chip'){
          if(!valid)throw new Error('请等待网表预检通过。');
          const record=await s.perform('run');
          if(!record)throw new Error('未取得当前测试集的有效结果，请查看工作台提示。');
          return {taskId:record.taskId,source:record.source,report:explainChip(record)};
        }
        if(action.name==='replace_model'){
          if(!saved||s.dirty)throw new Error('请先保存芯片草稿。');
          const proposal=await chips.preview(saved.projectId,{expectedRevision:saved.revision,path:action.path,modelId:action.id,version:action.version});
          if(proposal.missing.length||proposal.conflicts.length)throw new Error([...proposal.conflicts,...proposal.missing].join('、'));
          const change=await s.commit(proposal,false,crypto.randomUUID());
          return {changeId:change.changeId,revision:change.revision};
        }
        if(!candidate)throw new Error('缺少预检通过的芯片草稿。');
        if(action.name==='configure_chip'&&!await s.confirmDiscard())throw new Error('已保留当前芯片草稿。');
        flushSync(()=>{
          s.change(candidate);
          if(action.name==='configure_chip')setSelection('');
          open('仿真');
        });
        return {configVersion:s.configVersion+1,target:candidate.control.target};
      }}/>}
      status={<>{replay?'只读样例':s.dirty?'草稿 · 未保存':'已保存'}　|　{c.test.centerNm} nm · TE₀　|　{source}　|　{replay && r ? `${modelPaths(c).length} 实例 · ${r.matrices[0].inputIds.length} 输入 · ${r.samples.length} 采样点` : estimate?`${estimate.instances} 实例 · ${estimate.channels} 输入 · ${estimate.samples} 采样点`:'正在预检'}</>}
    />
    </ModelActions>
  </>;
}
