import { z } from "zod";
import { caseSchema, deviceSchema, gridCells, guideSchema, maskSchema, objectiveSchema, portSchema } from "@/lib/contracts/device";
import type {
  CaseMetrics, DeviceRequest, DeviceResult, DeviceSnapshot, DeviceTestRequest, DeviceTestResult, OperatingCase,
} from "@/lib/contracts/generated";
import { constraints } from "@/lib/contracts/generated";
import { ApiError, request, taskPath } from "./live";

const format = z.literal(constraints.DeviceResult.format);
const id = z.string().min(1);
const count = z.int().nonnegative();
const power = z.number().nonnegative();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Pydantic 可能把可选字段序列化为空值，仅处理对应对象，避免遍历矩阵。
function omitNulls(...keys: string[]) {
  return (value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const copy: Record<string, unknown> = { ...value };
    for (const key of keys) if (copy[key] === null) delete copy[key];
    return copy;
  };
}
const normalizeObjective = omitNulls("target", "ratios", "threshold");

const resultConfig = z.preprocess(value => {
  const config = omitNulls("initialMask", "topologyMask")(value);
  if (config && typeof config === "object" && "objectives" in config && Array.isArray(config.objectives)) {
    return { ...config, objectives: config.objectives.map(normalizeObjective) };
  }
  return config;
}, deviceSchema);

export const structure = z.strictObject({
  version: id, widthUm: z.number().positive(), heightUm: z.number().positive(), gridNm: z.number().positive(),
  ports: z.array(portSchema).min(2), guides: z.array(guideSchema), mask: maskSchema,
});
const metrics = z.strictObject({
  id, wavelength: z.int(), normalization: z.enum(["incident", "single"]), incidentPower: power, referencePower: power,
  outputs: z.array(z.strictObject({ port: id, mode: z.enum(["TE0", "TE1"]), power })), total: power,
});
const field = constraints.FieldMatrix;
const fieldSchema = z.strictObject({
  columns: z.int().positive(), rows: z.int().positive(),
  origin: z.literal(field.origin), normalization: z.literal(field.normalization), component: z.enum(field.component).optional(),
  xMinUm: z.number(), yMinUm: z.number(), widthUm: z.number().positive(), heightUm: z.number().positive(),
  real: z.array(z.number().min(field.real.min).max(field.real.max)),
  intensity: z.array(z.number().min(field.intensity.min).max(field.intensity.max)),
}).refine(f => f.columns * f.rows === f.real.length && f.real.length === f.intensity.length, "光场矩阵尺寸不匹配");
const logEntrySchema = z.strictObject({
  sequence: count, iteration: count, message: z.string(), level: z.enum(constraints.LogEntry.level),
});
const caseResult = metrics.extend({ field: z.preprocess(omitNulls("component"), fieldSchema), balance: z.record(z.string(), z.number()) });
const term = z.preprocess(omitNulls("decision"), z.strictObject({
  objective: z.preprocess(normalizeObjective, objectiveSchema), measured: z.array(power), loss: power,
  met: z.boolean(), decision: z.boolean().optional(),
}));
const point = z.preprocess(omitNulls("met", "highLowGap"), z.strictObject({
  iteration: count, elapsedSec: z.number().nonnegative(), structure, valuesNm: z.array(z.number()), cases: z.array(metrics),
  terms: z.array(term), loss: z.number().nonnegative(), met: z.boolean().optional(), highLowGap: z.number().optional(),
}));
const snapshot = z.preprocess(omitNulls("structure", "reason"), z.strictObject({
  kind: z.literal(constraints.DeviceSnapshot.kind), format, taskId: id, structureVersion: id, configVersion: z.int(),
  status: z.enum(constraints.DeviceSnapshot.status), sequence: count, iteration: count, total: count,
  logs: z.array(logEntrySchema), reason: z.string().optional(), structure: structure.optional(), curve: z.array(point),
})).refine(s => s.iteration <= s.total && (!s.structure || s.structure.version === s.structureVersion)
  && s.curve.every((p, i) => p.iteration === i && i <= s.iteration && p.structure.version === s.structureVersion),
"快照的结构版本或迭代进度不一致");

function matchesCase(actual: CaseMetrics, expected: OperatingCase) {
  return actual.id === expected.id && actual.wavelength === expected.wavelength && actual.normalization === expected.normalization;
}

const result = z.strictObject({
  format, source: z.enum(["live", "precomputed"]), taskId: id, configVersion: z.int(), config: resultConfig,
  structure, cases: z.array(caseResult), curve: z.array(point), logs: z.array(logEntrySchema),
  metadata: z.strictObject({
    engineVersion: z.string(), seed: z.int(), elapsedSec: z.number(), model: z.string(), parameters: z.record(z.string(), z.number()),
  }),
}).refine(({ config, structure, cases, curve }) => {
  const last = curve.at(-1);
  return last && curve.length === (config.iterations ?? 0) + 1
    && structure.gridNm === config.gridNm
    && structure.mask.columns === gridCells(config.widthUm * 1000 / config.gridNm)
    && structure.mask.rows === gridCells(config.heightUm * 1000 / config.gridNm)
    && structure.mask.columns * config.gridNm / 1000 === structure.widthUm
    && structure.mask.rows * config.gridNm / 1000 === structure.heightUm
    && same(structure.ports, config.ports) && same(last.structure, structure)
    && cases.length === config.cases.length && cases.every((c, i) => matchesCase(c, config.cases[i]))
    && curve.every((p, i) => p.iteration === i && p.structure.version === structure.version
      && p.cases.length === cases.length && p.cases.every((c, j) => matchesCase(c, config.cases[j])))
    && last.cases.every((c, i) => c.incidentPower === cases[i].incidentPower && c.referencePower === cases[i].referencePower
      && c.total === cases[i].total && same(c.outputs, cases[i].outputs));
}, "结果的结构、工况或迭代记录与配置不一致");

const submission = z.strictObject({ requestId: z.string().regex(/\S/), configVersion: z.int(), config: deviceSchema });
const testRequest = z.strictObject({ format, sequence: z.int().positive(), structureVersion: id, conditions: caseSchema });
const testResult = testRequest.extend({ source: z.literal("live"), result: caseResult });

export async function getDeviceResult(id: string, version: string, signal: AbortSignal) {
  const data = await request(`${taskPath(id)}/result`, result, signal);
  if (data.taskId !== id || data.structure.version !== version) throw new ApiError('工程关联的任务或结构版本不一致');
  return data;
}

export async function getDeviceExample(id: string, signal: AbortSignal): Promise<DeviceResult> {
  const data = await request(`${taskPath(id)}/result`, result, signal);
  if (data.taskId !== id || data.source !== "precomputed") throw new ApiError("示例身份或来源与服务声明不一致。");
  return data;
}

export async function testDevice(body: DeviceTestRequest, signal: AbortSignal): Promise<DeviceTestResult> {
  const input = testRequest.parse(body);
  const data = await request("/api/tests", testResult, signal, input);
  if (data.sequence !== input.sequence || data.structureVersion !== input.structureVersion
    || !same(data.conditions, input.conditions) || !matchesCase(data.result, input.conditions)) {
    throw new ApiError("固定测试响应与请求的序号、结构或工况不一致。");
  }
  return data;
}

export async function cancelDevice(taskId: string, signal: AbortSignal): Promise<DeviceSnapshot> {
  const frame = await request(`${taskPath(taskId)}/cancel`, snapshot, signal, null);
  if (frame.taskId !== taskId) throw new ApiError("取消响应与任务标识不匹配。");
  return frame;
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function runDevice(body: DeviceRequest, signal: AbortSignal, onSnapshot: (s: DeviceSnapshot) => void): Promise<DeviceResult> {
  signal.throwIfAborted();
  const input = submission.parse(body);
  let frame = await request("/api/tasks", snapshot, signal, input);
  const { taskId, structureVersion } = frame;
  const path = taskPath(taskId);
  let sequence = -1;
  let status: DeviceSnapshot["status"] | undefined;
  let delay = 500;
  for (;;) {
    if (frame.taskId !== taskId || frame.structureVersion !== structureVersion || frame.configVersion !== input.configVersion
      || frame.total !== input.config.iterations || frame.sequence < sequence) {
      throw new ApiError("快照与提交的任务、版本或进度不匹配。");
    }
    // 运行和取消状态可能在没有新进度事件时变化。
    if (frame.sequence !== sequence || frame.status !== status) {
      sequence = frame.sequence;
      status = frame.status;
      onSnapshot(frame);
      signal.throwIfAborted();
      delay = 500;
    } else {
      delay = Math.min(delay * 2, 2000);
    }
    if (status === "failed") throw new ApiError(frame.reason || "计算失败，请重试。");
    if (status === "cancelled") throw new ApiError("任务已取消。");
    if (status === "complete") break;
    await wait(delay, signal);
    frame = await request(path, snapshot, signal);
  }
  const data = await request(`${path}/result`, result, signal);
  if (data.source !== "live" || data.taskId !== taskId || data.structure.version !== structureVersion
    || data.configVersion !== input.configVersion || !same(data.config, input.config)) {
    throw new ApiError("优化结果与提交的任务、结构或配置不一致。");
  }
  return data;
}
