import { z } from 'zod';
import { deviceSchema } from '@/lib/contracts/device';
import type { DeviceConfig, DeviceResult, DeviceProject } from '@/lib/contracts/generated';
import { request } from './live';
import { structure } from './device';

const version = z.int().positive();
const summary = z.object({projectId:z.string(), revision:version, designVersion:version});
const snapshot = summary.extend({config:deviceSchema, taskId:z.string().optional(), structureVersion:z.string().optional()})
  .refine(s => !!s.taskId === !!s.structureVersion, '器件任务与结构版本必须同时存在');
const entry = z.object({revision:version, designVersion:version, changes:z.array(z.string())});
export type { DeviceProject } from '@/lib/contracts/generated';
const call = <T>(url:string, schema:z.ZodType<T>, body?:object) => request('/api/devices/'+url,schema,new AbortController().signal,body);
const path = (id:string) => `projects/${encodeURIComponent(id)}`;
export const devices = {
  list:()=>call('projects',z.array(summary.extend({name:z.string()}))),
  open:(id:string, revision?:number)=>call(path(id)+(revision?`?revision=${revision}`:''),snapshot),
  preview:async (id:string, revision:number) => {
    const p = await devices.open(id, revision);
    if (!p.structureVersion) return { config: p.config };
    const result = await call(`${path(id)}/structure?revision=${revision}`, structure);
    if (result.version !== p.structureVersion) throw new Error('预览结构版本与工程不一致');
    return { config: p.config, structure: result };
  },
  history:(id:string)=>call(`${path(id)}/history`,z.array(entry)),
  save:(config:DeviceConfig,result?:DeviceResult,prior?:DeviceProject)=>call(prior?path(prior.projectId):'projects',snapshot,{
    config,revision:prior?.revision,taskId:result?.taskId,structureVersion:result?.structure.version,
  }),
  restore:(p:DeviceProject,fromRevision:number)=>call(`${path(p.projectId)}/restore`,snapshot,{revision:p.revision,fromRevision}),
  archive:(p:DeviceProject)=>call(`${path(p.projectId)}/archive?revision=${p.revision}`,z.record(z.string(),z.unknown())),
  import:(archive:object)=>call('import',snapshot,archive),
};
