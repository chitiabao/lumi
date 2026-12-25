import { z } from 'zod';
import { call } from './chip';
import { chipModel, chipExtraction, chipExtractionPreflight } from '@/lib/contracts/chip';
import type { ChipExtractionCreate, ChipExtractionRequest } from '@/lib/contracts/generated';

const id = z.string().min(1);
const source = z.object({id, name:id, version:id, deviceProjectId:id, taskId:id, structureVersion:id, portMap:z.record(id,id)});
const extraction = source.extend({revision:z.int().positive(), wavelengths:z.array(z.number()).min(1), save:z.boolean()});
const entry = source.extend({model:chipModel, structureDigest:id, references:z.array(id)});
export type ChipLibraryEntry = z.infer<typeof entry>;
export const models = {
  list:()=>call('models',z.array(entry)),
  preflight:(body:ChipExtractionRequest)=>call('models/preflight',chipExtractionPreflight,body),
  start:(body:ChipExtractionCreate)=>call('models/extractions',chipExtraction,body),
  jobs:(deviceProjectId:string,revision:number,signal?:AbortSignal)=>call(`models/extractions?${new URLSearchParams({deviceProjectId,revision:String(revision)})}`,z.array(chipExtraction),undefined,signal),
  job:(tid:string,signal?:AbortSignal)=>call(`models/extractions/${encodeURIComponent(tid)}`,chipExtraction,undefined,signal),
  cancel:(tid:string)=>call(`models/extractions/${encodeURIComponent(tid)}/cancel`,chipExtraction,{}),
  publish:(tid:string,digest:string)=>call(`models/extractions/${encodeURIComponent(tid)}/publish`,entry,{digest}),
  source:(model:ChipLibraryEntry['model'])=>call('models/source',z.object({deviceProjectId:id,revision:z.int().positive()}),model),
  extract:(body:z.infer<typeof extraction>)=>call('models/extract',entry,extraction.parse(body)),
};
