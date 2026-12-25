import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import type { DeviceRequest, DeviceResult, DeviceSnapshot, DeviceTestRequest } from "@/lib/contracts/generated";
import { cancelDevice, getDeviceExample, runDevice, testDevice } from "./device";
import { ApiError, base } from "./live";

function example(name = "equal"): DeviceResult {
  const path = new URL(`../../../examples/photonic/${name}/result.json`, import.meta.url);
  const data: DeviceResult = JSON.parse(readFileSync(path, "utf8"));
  // 存储层将最终掩膜和光场另存于数组文件，这里只测试响应尺寸和契约。
  data.structure.mask.values = data.curve.at(-1)!.structure.mask.values;
  for (const { field } of data.cases) {
    field.real = Array(field.columns * field.rows).fill(0);
    field.intensity = Array(field.columns * field.rows).fill(0);
  }
  return data;
}

const signal = new AbortController().signal;
const data = example();
const body: DeviceRequest = { requestId: "req", configVersion: data.configVersion, config: data.config };
const queued: DeviceSnapshot = {
  kind: "snapshot", format: data.format, taskId: data.taskId, structureVersion: data.structure.version,
  configVersion: body.configVersion, status: "queued", sequence: 0, iteration: 0, total: body.config.iterations!, curve: [], logs: [],
};
const complete = { ...queued, status: "complete", sequence: 38, iteration: queued.total, curve: data.curve, structure: data.structure };
const testBody: DeviceTestRequest = {
  format: data.format, structureVersion: data.structure.version, sequence: 1,
  conditions: { ...data.config.cases[0], normalization: undefined },
};
const tested = { ...testBody, conditions: data.config.cases[0], source: "live", result: data.cases[0] };

function respond(...responses: unknown[]) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  for (const value of responses) fetch.mockImplementationOnce(async () => Response.json(value));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(["biased", "converter", "custom", "equal", "geometry", "joint", "router", "xor"])("校验预计算 %s", async name => {
  respond(example(name));
  expect((await getDeviceExample(name, signal)).taskId).toBe(name);
});

it("归一化结果中各层可选空值", async () => {
  const raw = example();
  Object.assign(raw.config, { initialMask: null, topologyMask: null });
  Object.assign(raw.config.objectives![0], { target: null, threshold: null });
  Object.assign(raw.curve[0], { met: null, highLowGap: null });
  Object.assign(raw.curve[0].terms[0], { decision: null });
  Object.assign(raw.curve[0].terms[0].objective, { target: null });
  Object.assign(raw.cases[0].field, { component: null });
  respond(raw);
  const result = await getDeviceExample(raw.taskId, signal);
  expect(result.config).not.toHaveProperty("initialMask");
  expect(result.config.objectives![0]).not.toHaveProperty("target");
  expect(result.curve[0]).not.toHaveProperty("met");
  expect(result.curve[0].terms[0]).not.toHaveProperty("decision");
  expect(result.cases[0].field).not.toHaveProperty("component");
});

it("拒绝以 null 覆盖不可空的默认字段", async () => {
  respond({ ...data, config: { ...data.config, seed: null } });
  await expect(getDeviceExample(data.taskId, signal)).rejects.toThrow(ApiError);
});

it("拒绝来源、任务或矩阵错误的示例", async () => {
  const broken = example();
  broken.cases[0].field.real.pop();
  respond({ ...data, source: "live" }, { ...data, taskId: "other" }, broken);
  for (let i = 0; i < 3; ++i) await expect(getDeviceExample(data.taskId, signal)).rejects.toThrow(ApiError);
});

it("串行轮询，跳过重复快照，保留同序号状态变化，仅获取一次结果", async () => {
  vi.useFakeTimers();
  const fetch = respond(queued, queued, { ...queued, status: "running" }, complete, { ...data, source: "live" });
  const callback = vi.fn();
  const running = runDevice(body, signal, callback);
  await vi.advanceTimersByTimeAsync(5000);
  expect((await running).taskId).toBe(data.taskId);
  expect(callback.mock.calls.map(([s]) => s.status)).toEqual(["queued", "running", "complete"]);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["", "/equal", "/equal", "/equal", "/equal/result"].map(p => `${base}/api/tasks${p}`));
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual(body);
});

it("中止等待时不再轮询", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const fetch = respond(queued);
  const running = runDevice(body, controller.signal, vi.fn());
  await vi.advanceTimersByTimeAsync(1);
  controller.abort();
  await expect(running).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each(["cancelled", "failed"])("终态 %s 停止请求", async status => {
  const fetch = respond({ ...queued, status, reason: "计算中断" });
  await expect(runDevice(body, signal, vi.fn())).rejects.toThrow(status === "failed" ? "计算中断" : "已取消");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("拒绝轮询中切换任务", async () => {
  vi.useFakeTimers();
  respond(queued, { ...complete, taskId: "other" });
  const callback = vi.fn();
  const rejected = expect(runDevice(body, signal, callback)).rejects.toThrow(ApiError);
  await vi.advanceTimersByTimeAsync(2000);
  await rejected;
  expect(callback).toHaveBeenCalledTimes(1);
});

it("拒绝与提交配置不匹配的实时结果", async () => {
  respond(complete, { ...data, source: "live", config: { ...data.config, seed: 123 } });
  await expect(runDevice(body, signal, vi.fn())).rejects.toThrow(/配置不一致/);
});

it("取消使用空 POST 并核对任务标识", async () => {
  const fetch = respond({ ...queued, status: "cancelling" }, queued);
  expect((await cancelDevice(queued.taskId, signal)).status).toBe("cancelling");
  expect(fetch).toHaveBeenCalledWith(`${base}/api/tasks/equal/cancel`, expect.objectContaining({ method: "POST", body: undefined }));
  await expect(cancelDevice("other", signal)).rejects.toThrow(ApiError);
});

it("固定测试补齐默认归一化并校验回传条件和指标", async () => {
  const fetch = respond(tested, { ...tested, sequence: 2 }, { ...tested, structureVersion: "wrong" },
    { ...tested, conditions: { ...tested.conditions, normalization: "single" } },
    { ...tested, result: { ...tested.result, wavelength: 1300 } });
  expect((await testDevice(testBody, signal)).result.id).toBe(tested.result.id);
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ ...testBody, conditions: tested.conditions });
  for (let i = 0; i < 4; ++i) await expect(testDevice(testBody, signal)).rejects.toThrow(ApiError);
});
