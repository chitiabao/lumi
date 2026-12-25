import { z } from "zod";
import { constraints, type EstimateResponse } from "./generated";

const count = z.int().nonnegative();
const size = z.int().positive();
const amount = z.number().nonnegative();
const interval = z.strictObject({ low: amount, high: amount }).refine(v => v.high >= v.low).nullable();
const budget = z.strictObject({ reserved: amount, budget: amount, deficit: amount }).nullable();
const mesh = z.strictObject({
  columns: size, rows: size, fullColumns: size, fullRows: size, cells: size,
  widthNm: size, heightNm: size, wavelengthCells: z.number().positive(), widthCells: z.number().positive(),
}).refine(v => v.cells === v.fullColumns * v.fullRows).nullable();
const grid = z.int().min(constraints.MeshOption.gridNm.min).max(constraints.MeshOption.gridNm.max);
const strings = z.array(z.string());
export const estimateSchema: z.ZodType<EstimateResponse> = z.strictObject({
  configVersion: count, gridNm: grid.nullable(), size: mesh,
  presets: z.array(z.strictObject({
    preset: z.enum(constraints.MeshOption.preset), gridNm: grid, targetNm: count,
    limiting: strings, notes: strings, error: z.string().nullable(), size: mesh,
  })).refine(items => !items.length || (items.length === 4 && items.every((p,i) => p.preset === constraints.MeshOption.preset[i]))),
  snapshot: z.strictObject({
    sampledAt: z.string(), totalBytes: count.nullable(), availableBytes: count.nullable(), diskFreeBytes: count.nullable(),
    cpuCount: size.nullable(), cpuPercent: amount.max(100).nullable(),
  }),
  estimate: z.strictObject({
    workload: z.strictObject({ calibrations: count, forward: count, adjoint: count, cellSolves: count }),
    peakBytes: interval, outputBytes: interval, writeBytes: interval, seconds: interval,
    basis: z.string(), extrapolated: z.boolean(),
  }).nullable(),
  decision: z.strictObject({
    risk: z.enum(constraints.Decision.risk), conservative: z.boolean(), memory: budget, disk: budget,
    reasons: strings, suggestions: strings,
  }).nullable(),
  errors: z.record(z.string(), z.string()),
});
