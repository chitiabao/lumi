import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { chips, type Job } from '@/lib/api/chip';
import type { ChipBaseline, ChipComparison, ChipModelChange, ChipModelChangeAttempt, ChipRun, ChipSnapshot } from '@/lib/contracts/generated';
import { db, type Row } from './routing';

type Props={
  saved:ChipSnapshot; run?:ChipRun; baselineId:string;
  onBaseline:(id:string)=>void; onRevert:(changeId:string)=>void;
  onLocate:(row:Row,run:ChipRun)=>void; onError:(e:unknown)=>void;
};
type Route=Omit<Row,'portPowers'>;
type Pair={before:Route;after:Route;category:string};
type Output={port:string;beforePower:number;afterPower:number;beforePhase:number|null;afterPhase:number|null;deltaPhase:number|null};
type Stats={passed:number;failures:number;worstLoss:Route;worstXt:Route};
const modes={fixed:'固定复测',reroute:'重新选路'};
const statuses={queued:'排队中',running:'复测中',cancelling:'取消中',cancelled:'已取消',interrupted:'已中断',failed:'失败',complete:'完成'};
const active=(status:string)=>['queued','running','cancelling'].includes(status);
const condition=(r:Route)=>`${r.target.join(',')} · ${r.wavelengthNm} nm · ${r.inputId} → ${r.outputId}`;
const loss=(r:Route)=>r.lossDb===null?'目标零功率':`${db(r.lossDb)} dB`;
const xt=(r:Route)=>r.state==='zero-leakage'?'零泄漏 (−∞ dB)':r.xtDb===null?'不适用':`${db(r.xtDb)} dB`;
const phase=(n:number|null)=>n===null?'无定义':n.toPrecision(5);

export function Comparison({report,locate}:{report:ChipComparison;locate:(row:Route)=>void}){
  const [category,setCategory]=useState('');
  const [limit,setLimit]=useState(30);
  if(report.kind==='incompatible')return <p className="cp-fail">不可比较 · {report.reasons.join('；')}</p>;
  if(!report.rows.length)return <p>暂无报告记录</p>;
  if('port' in report.rows[0])return <>
    <p>相干输出 · 相位参考 {report.reference||'无定义'}</p>
    <table><thead><tr><th>端口</th><th>输出功率</th><th>相对相位 rad</th><th>相位差 rad</th></tr></thead>
      <tbody>{(report.rows as Output[]).map(r=><tr key={r.port}><td>{r.port}</td><td>{r.beforePower.toPrecision(5)} → {r.afterPower.toPrecision(5)}</td><td>{phase(r.beforePhase)} → {phase(r.afterPhase)}</td><td>{phase(r.deltaPhase)}</td></tr>)}</tbody>
    </table></>;
  const pairs=report.rows as Pair[];
  const tested=new Set(pairs.map(p=>p.after.target.join())).size;
  const rows=category?pairs.filter(p=>p.category===category):pairs;
  return <section aria-label="复测对照">
    <strong>{report.kind==='fixed'?'固定条件对照':'重新选路 · 结果包含选路影响'}</strong>
    {(['before','after'] as const).map(side=>{
      const s=report[side] as Stats;
      return <p key={side}>{side==='before'?'基线':'复测'} · 达标排列 {s.passed}/{tested} · 失败 {s.failures} 路 · 最差插损 {loss(s.worstLoss)}（{condition(s.worstLoss)}） · 最差串扰 {xt(s.worstXt)}（{condition(s.worstXt)}）</p>;
    })}
    <div className="cp-row">{Object.entries(report.counts).map(([name,count])=><button key={name} aria-pressed={category===name} onClick={()=>{setCategory(category===name?'':name);setLimit(30)}}>{name} {count}</button>)}</div>
    <table><thead><tr><th>排列 / 波长 / 光路</th><th>控制字</th><th>插损</th><th>串扰</th><th>分类</th></tr></thead>
      <tbody>{rows.slice(0,limit).map(({before:a,after:b,category:name},i)=><tr key={i}>
        <td><button title={b.path.join(' → ')} onClick={()=>locate(b)}>定位 {condition(b)}</button></td>
        <td>{a.word} → {b.word}</td><td>{loss(a)} → {loss(b)}</td><td>{xt(a)} → {xt(b)}</td><td>{name}</td>
      </tr>)}</tbody></table>
    {rows.length>limit&&<button onClick={()=>setLimit(limit+30)}>继续显示（剩余 {rows.length-limit} 路）</button>}
  </section>;
}

export async function locateRun(change:ChipModelChange,taskId:string,row:Route,onLocate:Props['onLocate']){
  const run=await chips.exactRun(change.projectId,change.revision,taskId);
  const match=(run.result.records as Row[]).find(r=>r.inputId===row.inputId&&r.outputId===row.outputId&&r.wavelengthNm===row.wavelengthNm&&r.target.join()===row.target.join()&&r.word===row.word);
  if(!match||run.projectId!==change.projectId||run.revision!==change.revision||run.taskId!==taskId)throw new Error('复测运行与报告光路不符');
  onLocate(match,run);
}

function model(value:unknown){
  const item=value as {model:string;version:string}|undefined;
  return item?`${item.model} @ ${item.version}`:'—';
}

export function Experiments(props:Props){
  return <Panel key={`${props.saved.projectId}:${props.saved.revision}`} {...props}/>;
}

function Panel({saved,run,baselineId,onBaseline,onRevert,onLocate,onError}:Props){
  const {projectId:id}=saved;
  const storageKey=`chip:baseline:${id}`;
  const [bases,setBases]=useState<ChipBaseline[]>([]);
  const [changes,setChanges]=useState<ChipModelChange[]>([]);
  const [progress,setProgress]=useState<Record<string,Job>>({});
  const [refresh,setRefresh]=useState(0);
  const [loading,setLoading]=useState(true);
  const [working,setBusy]=useState(false);
  const busy=loading||working;
  const [revision,setRevision]=useState(saved.revision);
  const [history,setHistory]=useState<string[]>();
  const [opened,setOpened]=useState<{task:string;report:ChipComparison}>();
  const mounted=useRef(false);
  const requests=useRef(new Map<string,string>());
  const fail=useEffectEvent(onError);
  const restore=useEffectEvent((items:ChipBaseline[])=>{
    const previous=baselineId||localStorage.getItem(storageKey)||'';
    const selected=items.some(b=>b.baselineId===previous)?previous:'';
    if(selected!==baselineId)onBaseline(selected);
    if(selected!==localStorage.getItem(storageKey))localStorage.setItem(storageKey,selected);
  });
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false};
  },[]);
  useEffect(()=>{
    let disposed=false;
    Promise.all([chips.baselines(id),chips.changes(id)]).then(([items,list])=>{
      if(disposed)return;
      setBases(items);setChanges(list);restore(items);
    }).catch(e=>{if(!disposed)fail(e)}).finally(()=>{if(!disposed)setLoading(false)});
    return ()=>{disposed=true};
  },[id,refresh]);
  useEffect(()=>{
    const tasks=changes.flatMap(c=>c.attempts).filter(a=>active(a.status));
    if(!tasks.length)return;
    let disposed=false,timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try{
        const jobs=await Promise.all(tasks.map(a=>chips.status(a.taskId)));
        if(disposed)return;
        setProgress(Object.fromEntries(jobs.map(j=>[j.taskId,j])));
        if(jobs.some(j=>!active(j.status))){
          const list=await chips.changes(id);
          if(!disposed)setChanges(list);
        }else timer=setTimeout(poll,650);
      }catch(e){
        if(disposed)return;
        try{
          const list=await chips.changes(id);
          if(disposed)return;
          const remaining=new Set(list.flatMap(c=>c.attempts).filter(a=>active(a.status)).map(a=>a.taskId));
          if(tasks.some(a=>!remaining.has(a.taskId)))setChanges(list);
          else fail(e);
        }catch(error){if(!disposed)fail(error)}
      }
    }
    void poll();
    return ()=>{disposed=true;clearTimeout(timer)};
  },[changes,id]);

  function reload(){setLoading(true);setRefresh(n=>n+1)}
  async function act(action:()=>Promise<void>){
    if(busy)return;
    setBusy(true);
    try{await action()}catch(e){if(mounted.current)onError(e)}finally{if(mounted.current)setBusy(false)}
  }
  function select(value:string){
    onBaseline(value);
    localStorage.setItem(storageKey,value);
  }
  function freeze(rev:number,task:string){
    return act(async()=>{
      const base=await chips.freeze(id,rev,task);
      if(!mounted.current)return;
      setBases(items=>[base,...items.filter(b=>b.baselineId!==base.baselineId)]);
      select(base.baselineId);
    });
  }
  function retest(c:ChipModelChange,mode:ChipModelChangeAttempt['mode']){
    return act(async()=>{
      const key=`${c.changeId}:${mode}`;
      const requestId=requests.current.get(key)??crypto.randomUUID();
      requests.current.set(key,requestId);
      const updated=await chips.retest(id,c.changeId,mode,requestId);
      requests.current.delete(key);
      setChanges(list=>list.map(item=>item.changeId===updated.changeId?updated:item));
    });
  }
  function show(c:ChipModelChange,a:ChipModelChangeAttempt){
    if(opened?.task===a.taskId)return setOpened(undefined);
    return act(async()=>{
      const detail=await chips.detail(id,c.changeId);
      const report=detail.attempts.find(item=>item.attemptId===a.attemptId&&item.taskId===a.taskId)?.report;
      if(!report)throw new Error('未找到本次复测报告');
      setOpened({task:a.taskId,report});
    });
  }
  const selected=bases.find(b=>b.baselineId===baselineId);
  const visible=changes.filter(c=>!baselineId||c.preview.intent.baselineId===baselineId);
  return <section aria-label="基线与复测" className="my-2 border-y py-2">
    <div className="cp-row"><h2>基线与复测</h2>
      {run?.projectId===id&&<button disabled={busy} title={run.taskId} onClick={()=>freeze(run.revision,run.taskId)}>固定为基线 · r{run.revision}</button>}
      <select aria-label="历史基线" disabled={busy} value={baselineId} onChange={e=>select(e.target.value)}>
        <option value="">不选基线 · 全部变更</option>
        {bases.map(b=><option key={b.baselineId} value={b.baselineId}>r{b.sourceRevision} · {b.sourceRunId.slice(0,10)} · {b.solver}</option>)}
      </select>
      <button disabled={busy} onClick={reload}>刷新</button>
    </div>
    {selected&&<details><summary>基线条件 · r{selected.sourceRevision} · {selected.sourceRunId}</summary>
      <p>{selected.solver} · 基线 {selected.baselineId.slice(0,10)} · {Object.keys(selected.conditions.table as object).length} 项控制字</p>
      <p>波长 nm　{(selected.conditions.samples as number[]).join('、')}</p>
      <details><summary>控制、相位及完整条件</summary><pre className="max-h-48 overflow-auto">{JSON.stringify(selected.conditions,null,2)}</pre></details></details>}
    <details><summary>历史普通运行</summary><div className="cp-row">
      <label>修订 r<input type="number" className="w-20" min={1} value={revision||''} disabled={busy} onChange={e=>{setRevision(+e.target.value);setHistory(undefined)}}/></label>
      <button disabled={busy||!Number.isInteger(revision)||revision<1} onClick={()=>act(async()=>setHistory((await chips.runs({...saved,revision})).map(r=>r.taskId)))}>读取运行</button>
      {history?.length===0&&<small>此修订没有普通运行</small>}
      {history?.map(task=><button key={task} disabled={busy} title={task} onClick={()=>freeze(revision,task)}>固定为基线 · {task.slice(0,10)}</button>)}
    </div></details>
    {visible.map(c=>{
      const {intent,before,after,canRetest}=c.preview;
      const base=bases.find(b=>b.baselineId===intent.baselineId);
      const single=(base?.conditions.test as {mode:string}|undefined)?.mode==='single';
      const pending=c.attempts.some(a=>active(a.status));
      return <details key={c.changeId} open={pending||c.revision===saved.revision}>
        <summary>r{c.revision} · {{replace:'已应用',place:'已放置',revert:'已撤销'}[intent.operation]} {intent.modelId} {intent.version} · {c.preview.paths.length} 个实例 {base&&`· 基线 r${base.sourceRevision} / ${base.sourceRunId.slice(0,10)}`} · {c.attempts.length} 次实验</summary>
        {Object.keys(after).map(path=><p key={path}>{path}　{model(before[path])} → {model(after[path])}</p>)}
        <div className="cp-row">
          {canRetest&&<button disabled={busy||pending} onClick={()=>retest(c,'fixed')}>{c.attempts.some(a=>a.mode==='fixed')?'重试固定复测':'固定复测'}</button>}
          {canRetest&&base&&!single&&<button disabled={busy||pending} onClick={()=>retest(c,'reroute')}>另测重新选路</button>}
          {intent.operation==='replace'&&<button disabled={busy} onClick={()=>onRevert(c.changeId)}>撤销本次替换</button>}
        </div>
        {c.attempts.map(a=>{
          const job=progress[a.taskId];
          const expanded=opened?.task===a.taskId;
          const status=active(a.status)&&job&&active(job.status)?job.status as ChipModelChangeAttempt['status']:a.status;
          return <div key={a.attemptId}><div className="cp-row">
            <span>{modes[a.mode]} · {statuses[status]}</span><small title={a.taskId}>{a.taskId.slice(0,10)}</small>
            {a.reason&&<span className="cp-fail">{a.reason}</span>}
            {active(a.status)&&<>{job&&<span>{job.done}/{job.total}</span>}<button disabled={busy||status==='cancelling'} onClick={()=>act(async()=>{await chips.cancel(a.taskId);reload()})}>取消</button></>}
            {a.status==='complete'&&<><button disabled={busy} aria-expanded={expanded} onClick={()=>show(c,a)}>{expanded?'收起报告':'打开报告'}</button><button disabled={busy} onClick={()=>freeze(c.revision,a.taskId)}>固定为基线</button></>}
          </div>
          {expanded&&<Comparison key={a.taskId} report={opened.report} locate={row=>act(()=>locateRun(c,a.taskId,row,(r,record)=>{if(mounted.current)onLocate(r,record)}))}/>}
          </div>;
        })}
      </details>;
    })}
  </section>;
}
