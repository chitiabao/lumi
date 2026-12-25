import { z } from 'zod';
import { chipSchema as schema } from './generated';
import type { ChipConfig, ChipModel, ChipSnapshot, ChipMetric, ChipMatrix, ChipRun } from './generated';

function contract<T>(name: keyof typeof schema.$defs) {
  return z.fromJSONSchema({ ...schema.$defs[name], $defs: schema.$defs } as Parameters<typeof z.fromJSONSchema>[0]) as z.ZodType<T>;
}

export const chipBaseline = contract<import('./generated').ChipBaseline>('ChipBaseline');
export const chipModelChange = contract<import('./generated').ChipModelChange>('ChipModelChange');
export const chipModelChangePreview = contract<import('./generated').ChipModelChangePreview>('ChipModelChangePreview');
export const chipExtraction = contract<import('./generated').ChipExtraction>('ChipExtraction');
export const chipExtractionPreflight = contract<import('./generated').ChipExtractionPreflight>('ChipExtractionPreflight');
export const chipModel = contract<ChipModel>('ChipModel');
export const chipConfig = contract<ChipConfig>('ChipConfig');
export const chipSnapshot = contract<ChipSnapshot>('ChipSnapshot');
export const chipRun = contract<ChipRun>('ChipRun');
export const chipMatrix = contract<ChipMatrix>('ChipMatrix').refine(m => m.inputIds.length === m.powers.length && m.powers.every(row => row.length === m.outputIds.length));
export const chipMetric = contract<ChipMetric>('ChipMetric').refine(m => (m.lossDb !== null) === ['ok','zero-leakage'].includes(m.state) && (m.xtDb !== null) === (m.state === 'ok') && (!m.passed || m.lossDb !== null));
