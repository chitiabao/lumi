import { z } from 'zod';
import type { ChipConfig, ChipRun, ChipSnapshot, ChipRequest } from '@/lib/contracts/generated';
import { chipConfig, chipSnapshot, chipRun, chipBaseline, chipModelChange, chipModelChangePreview } from '@/lib/contracts/chip';
import type { ChipModelChangeIntent, ChipModelChangePreview } from '@/lib/contracts/generated';
import { request } from './live';

const summary = z.object({projectId:z.string(), name:z.string(), revision:z.number(),designVersion:z.number()});
const history = z.object({revision:z.number(),designVersion:z.number(),changes:z.array(z.string())});
const issue = z.object({path:z.string(),field:z.string(),message:z.string(),action:z.string()});
const job = z.object({taskId:z.string(),projectId:z.string(),revision:z.number(),status:z.string(),done:z.number(),total:z.number(),reason:z.string().optional()});
const estimate = z.object({instances:z.number(),channels:z.number(),states:z.number(),samples:z.number(),records:z.number(),bytes:z.number(),issues:z.array(issue)});
export type Summary = z.infer<typeof summary>;
export type Entry = z.infer<typeof history>;
export type Job = z.infer<typeof job>;
export type Estimate = z.infer<typeof estimate>;
export type Template = 'mzi'|'benes'|'blank';
export const call = <T>(url:string,schema:z.ZodType<T>,body?:object,signal = new AbortController().signal) => request('/api/chips/'+url,schema,signal,body);
export const chips = {
  template:(kind:Template)=>call('templates/'+kind,chipConfig),
  list:()=>call('projects',z.array(summary)),
  fromModel:(entry:import('./models').ChipLibraryEntry,name:string,requestId:string)=>call('projects/from-model',chipSnapshot,{modelId:entry.id,version:entry.version,digest:entry.model.calibration.digest,name,requestId}),
  open:(id:string,revision?:number)=>call(`projects/${id}${revision?'?revision='+revision:''}`,chipSnapshot),
  history:(id:string)=>call(`projects/${id}/history`,z.array(history)),
  save:(config:ChipConfig, snap?:ChipSnapshot)=>snap ? call(`projects/${snap.projectId}`,chipSnapshot,{revision:snap.revision,config}) : call('projects',chipSnapshot,config),
  restore:(snap:ChipSnapshot,fromRevision:number)=>call(`projects/${snap.projectId}/restore`,chipSnapshot,{revision:snap.revision,fromRevision}),
  runs:(snap:ChipSnapshot)=>call(`projects/${snap.projectId}/runs?revision=${snap.revision}`,z.array(chipRun)),
  allRuns:(id:string)=>call(`projects/${id}/runs`,z.array(chipRun)),
  exactRun:(id:string,revision:number,task:string)=>call(`projects/${id}/runs/${task}?revision=${revision}`,chipRun),
  freeze:(id:string,sourceRevision:number,sourceRunId:string)=>call(`projects/${id}/baselines`,chipBaseline,{sourceRevision,sourceRunId}),
  baselines:(id:string)=>call(`projects/${id}/baselines`,z.array(chipBaseline)),
  changes:(id:string,baselineId?:string)=>call(`projects/${id}/model-changes${baselineId?'?baselineId='+baselineId:''}`,z.array(chipModelChange)),
  detail:(id:string,cid:string)=>call(`projects/${id}/model-changes/${cid}`,chipModelChange),
  preview:(id:string,body:Pick<ChipModelChangeIntent,'expectedRevision'> & Partial<ChipModelChangeIntent>)=>call(`projects/${id}/model-changes/preview`,chipModelChangePreview,body),
  commit:(id:string,{intent,digest}:ChipModelChangePreview,retest:boolean,requestId:string)=>call(`projects/${id}/model-changes${intent.operation==='revert'?'/'+intent.revertId+'/revert':''}`,chipModelChange,{intent,digest,retest,requestId}),
  retest:(id:string,cid:string,mode:'fixed'|'reroute',requestId:string)=>call(`projects/${id}/model-changes/${cid}/runs`,chipModelChange,{mode,requestId}),
  inspect:(config:ChipConfig,signal?:AbortSignal)=>call('estimate',estimate,config,signal),
  submit:(body:ChipRequest)=>call('tasks',job,body),
  status:(id:string)=>call('tasks/'+id,job),
  cancel:(id:string)=>call('tasks/'+id+'/cancel',job,{}),
  result:(id:string)=>call('tasks/'+id+'/result',chipRun),
  archive:(s:ChipSnapshot)=>call(`projects/${s.projectId}/archive?revision=${s.revision}`,z.record(z.string(),z.unknown())),
  import:(archive:object)=>call('import',chipSnapshot,archive),
};

export function matches(run:ChipRun|Job, snap:ChipSnapshot, sequence:number, latest:number){
  return sequence===latest && run.projectId===snap.projectId && run.revision===snap.revision;
}

// 后端序列化会重新排列对象字段，只有数组的顺序影响配置。
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v,i) => sameData(v,b[i]));
  }
  const entries = Object.entries(a);
  return entries.length === Object.keys(b).length && entries.every(([k,v]) => Object.hasOwn(b,k) && sameData(v,(b as Record<string,unknown>)[k]));
}

export function sameConditions(a:ChipConfig,b:ChipConfig){
  return (['design','control','test','rules'] as const).every(key=>sameData(a[key],b[key]));
}
