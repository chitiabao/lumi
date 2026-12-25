import { useEffect, useRef, useState } from 'react';
import { findDraft } from '@/features/templates/drafts';
import { useProjectStatus, useWorkspace, useWorkspaceGuard } from '@/components/workbench/workspace';
import { useDiscard, useUnloadGuard } from '@/components/workbench/discard';
import type { ChipConfig, ChipRun, ChipSnapshot } from '@/lib/contracts/generated';
import { chips,matches,sameConditions,sameData,type Job,type Estimate,type Template,type Entry } from '@/lib/api/chip';

export function download(name:string,data:unknown) {
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
  a.download=name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}

const modelsChanged=(a:ChipConfig,b:ChipConfig)=>!sameData(a.design.models,b.design.models)||!sameData(a.design.overrides,b.design.overrides);


export function useChip(replay?: {config: ChipConfig; run: ChipRun; onGuide: () => void}){
  const workspace=useWorkspace();
  const [initial]=useState(workspace);
  const [attempt,setAttempt]=useState(0);
  const [config,setConfig]=useState<ChipConfig>();
  const [saved,setSaved]=useState<ChipSnapshot>();
  const [configVersion,setConfigVersion]=useState(1);
  const [history,setHistory]=useState<Entry[]>([]);
  const [baselineId,setBaselineId]=useState(initial.baselineId??'');
  const [notice,setNotice]=useState('');
  const [job,setJob]=useState<Job>();
  const [busy,setBusy]=useState(false);
  const [run,setRun]=useState<ChipRun>();
  const [conditions,setConditions]=useState<ChipConfig>();
  const [check,setCheck]=useState<{config:ChipConfig;estimate?:Estimate;error?:string}>();
  const seq=useRef(0);
  const current=useRef<ChipConfig>(undefined);
  const start=()=>{setNotice('');setBusy(true);setJob(undefined);return ++seq.current};
  const error=(e:unknown)=>setNotice(e instanceof Error?e.message:String(e));
  function change(c:ChipConfig){
    current.current=c;
    setConfigVersion(n=>n+1);
    setConfig(c);
    setNotice('');
  }
  function adopt(c:ChipConfig,s?:ChipSnapshot,record?:ChipRun){
    change(c); setSaved(s); setRun(record); if(s?.projectId!==saved?.projectId)setBaselineId(''); setConditions(record?c:undefined); setHistory([]);
  }
  async function refresh(s?:ChipSnapshot){
    const id=seq.current;
    const entries=s?await chips.history(s.projectId):[];
    if(id===seq.current)setHistory(entries);
  }
  const dirty=!!config&&!sameData(saved?.config,config);
  const edited=dirty && (!!saved || !findDraft(initial.id) || configVersion > 1);
  const {confirmDiscard,discardDialog}=useDiscard(edited,()=>chips.save({...config!,name:config!.name+' 副本'}));
  useProjectStatus(replay?.config.name ?? config?.name ?? '正在加载',edited,busy);
  useUnloadGuard(edited||busy);
  useWorkspaceGuard(async()=>!busy&&await confirmDiscard(),edited||busy);
  async function open(load:()=>Promise<ChipSnapshot>){
    if(busy||!await confirmDiscard())return;
    const before=current.current;
    const id=start();
    try{
      const s=await load();
      const runs=await chips.runs(s);
      if(id!==seq.current)return;
      if(current.current!==before)return setNotice('读取期间草稿已更改，已保留当前草稿');
      adopt(s.config,s,runs[0]);
      workspace.sync(s.projectId,s.revision,true);
      await refresh(s);
    }catch(e){if(id===seq.current)error(e)}finally{if(id===seq.current)setBusy(false)}
  }
  const offline = !!replay;
  useEffect(()=>{
    if (offline) return;
    const controller=new AbortController();
    async function load(){
      const {id,revision}=initial;
      const draft=findDraft(id);
      const preset=draft && 'design' in draft ? structuredClone(draft) : undefined;
      const snapshot=preset||['benes','mzi','blank'].includes(id)?undefined:await chips.open(encodeURIComponent(id),revision);
      const [c,runs,entries]=await Promise.all([snapshot?.config??preset??chips.template(id as Template),snapshot?chips.runs(snapshot):[],snapshot?chips.history(id):[]]);
      if(controller.signal.aborted||seq.current)return;
      current.current=c;setConfig(c);setSaved(snapshot);setHistory(entries);
      if(runs[0]){setRun(runs[0]);setConditions(c)}
      if(snapshot&&!revision)initial.sync(id,snapshot.revision);
    }
    load().catch(e=>{if(!controller.signal.aborted)error(e)});
    return ()=>controller.abort();
  },[initial,attempt,offline]);
  useEffect(()=>{
    if(!config)return;
    const ctrl=new AbortController();
    const timer=setTimeout(()=>chips.inspect(config,ctrl.signal).then(estimate=>{
      if(!ctrl.signal.aborted)setCheck({config,estimate});
    },e=>{if(!ctrl.signal.aborted)setCheck({config,error:e.message})}),150);
    return ()=>{clearTimeout(timer);ctrl.abort()};
  },[config]);
  const estimate=check?.config===config?check?.estimate:undefined;
  const stale=!!(run&&conditions&&config&&!sameConditions(conditions,config));
  const modelStale = !!(conditions && config && modelsChanged(conditions,config));
  async function commit(preview:import('@/lib/contracts/generated').ChipModelChangePreview,retest:boolean,requestId:string){
    if(!saved||busy||dirty||current.current!==config)throw new Error('请先保存草稿，再重新预览');
    const id=start();
    try{
      const result=await chips.commit(saved.projectId,preview,retest,requestId);
      const snapshot=await chips.open(saved.projectId,result.revision);
      if(id!==seq.current||current.current!==config)throw new Error(`已提交 r${result.revision}，保留期间编辑的草稿，请核对历史`);
      adopt(snapshot.config,snapshot);
      workspace.sync(snapshot.projectId,snapshot.revision);
      await refresh(snapshot);
      return result;
    }finally{if(id===seq.current)setBusy(false)}
  }
  function showExperiment(record:ChipRun){
    if(record.projectId!==saved?.projectId||record.revision!==saved.revision||dirty)return false;
    setRun(record);setConditions(saved.config);
    setNotice('当前显示实验运行，实际控制表见结果。普通运行仍使用工程设置。');
    return true;
  }
  async function perform(action:'save'|'copy'|'run'|'fresh'|'archive'|'resume'){
    if(!config||busy)return;
    const previous=job;
    const id=start();
    try{
      const copy=action==='copy';
      const s=copy||!saved||dirty?await chips.save(copy?{...config,name:config.name+' 副本'}:config,copy?undefined:saved):saved;
      if(id!==seq.current)return;
      if(copy&&workspace.bench)return workspace.bench.open(`/chip/${s.projectId}?revision=${s.revision}`);
      if(copy&&current.current!==config)return setNotice('副本已保存，保留保存期间编辑的草稿');
      if(copy)adopt(s.config,s);else setSaved(s);
      workspace.sync(s.projectId,s.revision);
      await refresh(s);
      if(id!==seq.current)return;
      if(action==='archive')download(s.config.name+'.lumi.json',await chips.archive(s));
      if(!['run','fresh','resume'].includes(action))return;
      let state=action==='resume'&&previous?await chips.status(previous.taskId):await chips.submit({projectId:s.projectId,revision:s.revision,requestId:crypto.randomUUID(),fresh:action==='fresh'});
      while(matches(state,s,id,seq.current)){
        setJob(state);
        if(state.status==='complete'){
          const record=await chips.result(state.taskId);
          if(matches(record,s,id,seq.current)&&record.taskId===state.taskId&&current.current&&sameConditions(current.current,s.config)){
            setRun(record);setConditions(s.config);
            return record;
          }
          break;
        }
        if(state.status==='cancelled'||state.status==='failed'){setNotice(state.reason??'已取消，保留上次结果');break}
        await new Promise(resolve=>setTimeout(resolve,180));
        if(id!==seq.current)return;
        state=await chips.status(state.taskId);
      }
    }catch(e){if(id===seq.current)error(e)}finally{if(id===seq.current)setBusy(false)}
  }
  return {config:replay?.config ?? config,saved,configVersion,history,baselineId,setBaselineId,commit,showExperiment,notice:notice||(check?.config===config?check?.error:'')||'',job,busy,run:replay?.run ?? run,conditions:replay?.config ?? conditions,dirty,estimate,stale,
    change:replay?.onGuide ?? change,open,perform,error,setNotice,confirmDiscard,modelStale,discardDialog,retry:()=>{setNotice('');setAttempt(n=>n+1)},cancel:()=>job&&chips.cancel(job.taskId).then(setJob,error)};
}
