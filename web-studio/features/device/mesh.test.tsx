import { afterEach, expect, it, vi } from "vitest";
import { canSolve, checkDevice, Resources, riskLabel } from "./estimate";
import { renderToStaticMarkup } from "react-dom/server";
import { estimateSchema } from "@/lib/contracts/estimate";
import { deviceSchema } from "@/lib/contracts/device";
import { templateConfig } from "@/lib/device-templates";
import { followGrid, maskConflict, MeshEditor, parseGrid } from "./mesh";

const size = { columns: 48, rows: 66, fullColumns: 132, fullRows: 124, cells: 16368, widthNm: 2400, heightNm: 3300, wavelengthCells: 11, widthCells: 9 };
const response = estimateSchema.parse({
  configVersion: 3, gridNm: 50, size, errors: {},
  presets: ["quick", "standard", "fine", "verify"].map((preset,i) => ({ preset, gridNm: [100,50,30,10][i], targetNm: [100,50,30,8][i], limiting: ["介质波长"], notes: [], error: i === 3 ? "模式截止" : null, size: i === 1 ? size : null })),
  snapshot: { sampledAt: "2026-12-13T10:00:00Z", totalBytes: 8e9, availableBytes: 4e9, diskFreeBytes: 5e9, cpuCount: 8, cpuPercent: 90 },
  estimate: { workload: { calibrations: 3, forward: 33, adjoint: 32, cellSolves: 1113024 }, peakBytes: { low: 1e8, high: 2e8 }, outputBytes: null, writeBytes: null, seconds: null, basis: "样例", extrapolated: false },
  decision: { risk: "normal", conservative: false, memory: { reserved: 8e8, budget: 32e8, deficit: 0 }, disk: null, reasons: [], suggestions: [] },
});

it("保留自定义原文，拒绝空值、非整数及越界值", () => {
  for (const text of ["", " ", "abc", "1e2", "50.0", "50.5", "9", "101"]) {
    expect(parseGrid(text)).toBeNull();
    expect(followGrid({ mode: "custom", text }, response.presets).text).toBe(text);
  }
  for (const text of ["10", "050", "100"]) {
    expect(parseGrid(text)).toBe(Number(text));
    expect(followGrid({ mode: "custom", text }, response.presets).text).toBe(text);
  }
});
it("只跟随物理建议，四档展示约束及自定义欠采样", () => {
  for (const option of response.presets) expect(followGrid({ mode: option.preset, text: "80" }, response.presets).text).toBe(String(option.gridNm));
  const html = renderToStaticMarkup(<MeshEditor response={response} grid={{ mode: "custom", text: "80" }} change={() => { throw Error(); }} />);
  for (const item of ["快速", "标准", "精细", "验证", "欠采样", "未达到目标", "模式截止", "介质波长", "2400 × 3300"]) expect(html).toContain(item);
});
it("掩膜冲突保留原矩阵，只有明确应用才移除失配项，导入定位字段", () => {
  const initialMask = { columns: 24, rows: 33, values: Array(24*33).fill(0) };
  const topologyMask = { columns: 48, rows: 66, values: Array(48*66).fill(1) };
  const config = { ...templateConfig("custom"), gridNm: 50, initialMask, topologyMask };
  const conflict = maskConflict(config)!;
  expect(conflict.message).toMatch(/24 × 33.*48 × 66/);
  expect(config.initialMask).toBe(initialMask);
  expect(conflict.next.initialMask).toBeUndefined();
  expect(conflict.next.topologyMask).toBe(topologyMask);
  expect(deviceSchema.safeParse(config).error?.issues[0].path).toEqual(["initialMask"]);
  expect(maskConflict(conflict.next)).toBeUndefined();
});

afterEach(() => vi.unstubAllGlobals());
it("旧版本、错误网格、离线及取消不可用，重检只访问预检接口且不改草稿", async () => {
  const config = { ...templateConfig("custom"), gridNm: 50 };
  const before = structuredClone(config);
  const fetchMock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ...response, configVersion: 2 }))
    .mockResolvedValueOnce(Response.json({ ...response, gridNm: 100 }))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json(response))
    .mockResolvedValueOnce(Response.json({ ...response, gridNm: null, decision: null, errors: { gridNm: "无效" } }))
    .mockResolvedValueOnce(Response.json(response));
  vi.stubGlobal("fetch", fetchMock);
  const controller = new AbortController();
  const run = (grid: number | null = 50) => checkDevice(config, grid, 3, controller.signal);
  await expect(run()).rejects.toThrow(/版本/);
  await expect(run()).rejects.toThrow(/网格/);
  await expect(run()).rejects.toThrow(/连接/);
  expect(canSolve(await run())).toBe(true);
  const invalid = await run(null);
  expect(invalid.presets).toEqual(response.presets);
  expect(canSolve(invalid)).toBe(false);
  expect(JSON.parse(String(fetchMock.mock.calls[4][1]?.body))).toEqual({ configVersion: 3, config: { ...config, gridNm: null } });
  const stale = run();
  controller.abort();
  await expect(stale).rejects.toThrow();
  for (const [url, init] of fetchMock.mock.calls) {
    expect(String(url)).toMatch(/\/api\/estimate$/);
    expect(init?.method).toBe("POST");
  }
  expect(config).toEqual(before);
});
it("提醒与保守模式按服务端等级放行，缺失、物理错误和资源不足均禁止提交", () => {
  expect(canSolve()).toBe(false);
  expect(canSolve({ ...response, errors: { ports: "几何冲突" } })).toBe(false);
  expect(canSolve({ ...response, decision: null })).toBe(false);
  for (const risk of ["normal", "tight", "insufficient"] as const) {
    const data = { ...response, decision: { ...response.decision!, risk, conservative: true, reasons: ["检测缺失"], suggestions: ["重新检测"] } };
    expect(canSolve(data)).toBe(risk !== "insufficient");
    expect(riskLabel(data)).toContain("保守模式");
    const html = renderToStaticMarkup(<Resources data={data} failure="" refresh={() => { throw Error(); }} />);
    for (const label of ["132 × 124", "16,368", "1,113,024", "本机计时样本不足", "检测缺失", "重新检测", "峰值", "预算", "缺口", "结果盘"]) expect(html).toContain(label);
    expect(followGrid({ mode: "standard", text: "50" }, data.presets).text).toBe("50");
  }
  expect(renderToStaticMarkup(<Resources failure="离线" refresh={() => {}} />)).toContain("未检测");
  const timed = { ...response, estimate: { ...response.estimate!, seconds: { low: 11.05967, high: 61.44259 } } };
  expect(renderToStaticMarkup(<Resources data={timed} failure="" refresh={() => {}} />)).toContain("11.1–61.4 秒");
});
