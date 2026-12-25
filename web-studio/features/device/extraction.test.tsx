import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { chips } from "@/lib/api/chip";
import type { ChipExtraction, ChipExtractionPreflight, ChipSnapshot, ChipModelChange, ChipModelChangePreview } from "@/lib/contracts/generated";
import { CalibrationPreview, Extraction, ExtractionDialog, previewExtraction, suggestedMapping, validateExtraction } from "./extraction";
import type { DeviceProject } from "@/lib/api/projects";
import type { DeviceResult, Port } from "@/lib/contracts/generated";
import { models, type ChipLibraryEntry } from "@/lib/api/models";

const port = (id: string, side: Port["side"], centerNm: number): Port => ({ id, side, centerNm, widthNm: 400, modes: ["TE0"] });
const ports = [port("OUT1", "right", 600), port("IN2", "left", 600), port("OUT2", "right", 1800), port("IN1", "left", 1800)];
const result = {
  taskId: "task-1", config: { name: "2×2 定向耦合器", ports }, structure: { version: "structure-1", ports },
  cases: [{ wavelength: 1550 }, { wavelength: 1550 }],
} as DeviceResult;
const project = { projectId: "project-1", revision: 3, designVersion: 1, config: result.config, taskId: result.taskId, structureVersion: result.structure.version } as DeviceProject;
const mapping = { IN1: "IN1", IN2: "IN2", OUT1: "OUT1", OUT2: "OUT2" };
const request = { deviceProjectId: project.projectId, revision: 3, taskId: result.taskId, structureVersion: result.structure.version, id: "model-project-1", name: `${result.config.name}-model`, version: "1.0.0", portMap: mapping, wavelengths: [1550], chipProjectId: 'chip', chipRevision: 7, mergeVersion: '' };
const continuous = { incidentError: 0.0001, amplitudeError: 1e-12, powerError: 2e-12, reflectionPower: 0.001, maxSingularValue: 0.95 };
const records = { "1550": { wavelengthNm: 1550, continuous, solid: { ...continuous, powerError: 3e-12, maxSingularValue: 0.9 } } };
const entry = { ...request, model: { minNm: 1550, maxNm: 1550, samples: { '1550': [] }, calibration: { verified: true, records } } } as unknown as ChipLibraryEntry;
const info: ChipExtractionPreflight = { portMap: mapping, wavelengths: [1550], missing: [], solves: 8, resources: {}, issues: [], digest: 'info' };
const completed: ChipExtraction = { taskId: 'extraction', requestId: 'request', request, entry, status: 'complete', digest: 'info', done: 8, total: 8, stage: 'solid', reason: '', evidence: {}, previewDigest: 'preview' };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// 与模板向导测试相同，提供 ReactDOM 挂载和事件委托需要的节点接口。
class TestNode extends EventTarget {
  ownerDocument = document;
  parentNode: TestNode | null = null;
  children: TestNode[] = [];
  attrs = new Map<string, string>();
  options: TestNode[] = [];
  type = '';
  checked = false;
  constructor(public tagName: string, public nodeType = 1, public nodeValue = '') { super(); }
  get nodeName() { return this.tagName; }
  get firstChild() { return this.children[0] ?? null; }
  get textContent(): string { return this.nodeValue + this.children.map(n => n.textContent).join(''); }
  set textContent(value: string) { this.children = []; this.nodeValue = value; }
  appendChild(child: TestNode) { this.insertBefore(child, null); }
  insertBefore(child: TestNode, before: TestNode | null) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
  }
  removeChild(child: TestNode) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; }
  setAttribute(key: string, value: string) { this.attrs.set(key, String(value)); }
  removeAttribute(key: string) { this.attrs.delete(key); }
  showModal() { this.setAttribute('open', ''); }
  nodes(): TestNode[] { return [this, ...this.children.flatMap(child => child.nodes())]; }
}

async function mountDialog(baselineId?: string, standalone = false, autoStart = true) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    createElement: (tag: string) => new TestNode(tag.toUpperCase()),
    createTextNode: (value: string) => new TestNode('#text', 3, value), defaultView: window,
  }));
  const target = { projectId: 'chip', revision: 7, path: 's2/c1', baselineId, open: vi.fn() };
  const container = new TestNode('DIV');
  const root = createRoot(container as unknown as HTMLElement);
  vi.spyOn(models, 'jobs').mockResolvedValue([]);
  const preflight = vi.spyOn(models, 'preflight').mockResolvedValue(info);
  const start = vi.spyOn(models, 'start').mockImplementation(async body => ({ ...completed, ...body }));
  const publish = vi.spyOn(models, 'publish').mockResolvedValue(entry);
  const close = vi.fn();
  const openChip = vi.fn();
  await act(async () => root.render(<ExtractionDialog {...{ result, project, target: standalone ? undefined : target, openChip, close }} />));
  const button = (label: string) => container.nodes().find(n => n.tagName === 'BUTTON' && n.textContent === label);
  async function click(label: string) {
    const node = label === '确认' ? container.nodes().find(n => n.type === 'checkbox') : button(label);
    if (!node) throw new Error(`${label} 不可用：${container.textContent}`);
    expect(node.attrs.has('disabled')).toBe(false);
    if (label === '确认') node.checked = true;
    const event = new Event('click', { bubbles: true });
    Object.defineProperty(event, 'target', { value: node });
    await act(async () => { container.dispatchEvent(event); });
  }
  async function select(label: string, value: string) {
    const node = container.nodes().find(n => n.attrs.get('aria-label') === label)!;
    Object.assign(node, { value });
    const event = new Event('change', { bubbles: true });
    Object.defineProperty(event, 'target', { value: node });
    await act(async () => { container.dispatchEvent(event); });
  }
  if (autoStart) {
    await click('提取预检');
    await click('开始提取');
    expect(button(standalone ? '发布模型' : '仅入库')?.attrs.has('disabled')).toBe(true);
    await click('确认');
  }
  return { container, target, button, click, select, publish, preflight, start, openChip, close, unmount: () => act(async () => root.unmount()) };
}

const impact = {
  intent: { expectedRevision: 7, operation: 'replace', scope: 'current', path: 's2/c1', modelId: entry.id, version: entry.version, baselineId: 'base', revertId: '' },
  instanceId: '', paths: ['s2/c1'], restoredPaths: ['s1/c2'], before: {}, after: {}, staleRuns: [], missing: [], conflicts: [], digest: 'digest', canRetest: true,
} satisfies ChipModelChangePreview;

it.each([[1, 1], [1, 3], [3, 2]])('动态渲染 %i 输入和 %i 输出并校验一一映射', (n, m) => {
  const channels = [...Array.from({length:n}, (_,i) => port(`a${i}`, 'left', i * 500)), ...Array.from({length:m}, (_,i) => port(`b${i}`, 'right', i * 500))];
  const config = { ...result.config, name: '单模模型', ports: channels };
  const map = suggestedMapping(config);
  expect(map.a0).toBe(`IN${n}`);
  expect(map.b0).toBe(`OUT${m}`);
  expect(validateExtraction(channels, map, '1550', 'sample')).toEqual([1550]);
  const html = renderToStaticMarkup(<ExtractionDialog result={{ ...result, config }} project={project} close={vi.fn()}/>);
  expect(html).toContain(`${n} 输入 × ${m} 输出`);
});

it('预检缺样阻止求解，补齐后重新预检', async () => {
  const ui = await mountDialog(undefined, false, false);
  ui.preflight.mockResolvedValueOnce({ ...info, missing: [1560], issues: ['缺少 1560'] });
  await ui.click('提取预检');
  expect(ui.button('开始提取')?.attrs.has('disabled')).toBe(true);
  await ui.click('补齐来源缺样 1560 nm');
  await ui.click('提取预检');
  expect(ui.preflight).toHaveBeenLastCalledWith({ ...request, wavelengths: [1550, 1560] });
  expect(ui.start).not.toHaveBeenCalled();
  await ui.unmount();
});

it('启动断线复用请求 ID，运行中可取消且无法发布', async () => {
  const ui = await mountDialog(undefined, false, false);
  const running = { ...completed, entry: null, status: 'running' as const, done: 3, previewDigest: '' };
  ui.start.mockRejectedValueOnce(new Error('断线')).mockResolvedValueOnce(running);
  const cancel = vi.spyOn(models, 'cancel').mockResolvedValue({ ...running, status: 'cancelled' });
  await ui.click('提取预检');
  await ui.click('开始提取');
  await ui.click('重试提交');
  expect(ui.start.mock.calls[0]).toEqual(ui.start.mock.calls[1]);
  expect(ui.container.textContent).toContain('3/8');
  await ui.click('取消提取');
  expect(cancel).toHaveBeenCalledExactlyOnceWith('extraction');
  expect(ui.container.textContent).toContain('已取消');
  expect(ui.button('仅入库')).toBeUndefined();
  expect(ui.publish).not.toHaveBeenCalled();
  await ui.unmount();
});

it('重开已完成任务无需再次求解，编辑映射使确认过期', async () => {
  const ui = await mountDialog(undefined, false, false);
  vi.mocked(models.jobs).mockResolvedValue([completed]);
  vi.spyOn(models, 'job').mockResolvedValue(completed);
  await ui.click('刷新任务');
  await ui.select('提取任务历史', 'extraction');
  await ui.click('确认');
  await ui.select('IN1 映射', 'IN2');
  expect(ui.button('仅入库')).toBeUndefined();
  expect(ui.start).not.toHaveBeenCalled();
  await ui.unmount();
});

it('独立发布断线重试沿用摘要，新建芯片选中模型实例', async () => {
  const ui = await mountDialog(undefined, true);
  ui.publish.mockRejectedValueOnce(new Error('断线'));
  const create = vi.spyOn(chips, 'fromModel').mockResolvedValue({ projectId: 'new-chip', revision: 1, config: { design: { root: 'root', circuits: [{ id: 'root', instances: [{id:'unit'}] }] } } } as ChipSnapshot);
  await ui.click('发布模型');
  await ui.click('发布模型');
  expect(ui.publish.mock.calls).toEqual([['extraction','preview'], ['extraction','preview']]);
  await ui.click('用此模型新建芯片');
  expect(create).toHaveBeenCalledExactlyOnceWith(entry, entry.name, expect.any(String));
  expect(ui.openChip).toHaveBeenCalledExactlyOnceWith('new-chip', 1, 'unit');
  expect(ui.start).toHaveBeenCalledTimes(1);
  await ui.unmount();
});

it('已有工程放置前预览并确认，按返回修订和实例定位', async () => {
  const ui = await mountDialog(undefined, true);
  vi.spyOn(chips, 'list').mockResolvedValue([{ projectId: 'dest', name: '芯片', revision: 7, designVersion: 1 }]);
  const placement = { ...impact, intent: { ...impact.intent, operation: 'place' as const }, instanceId: 'unit-2' };
  const preview = vi.spyOn(chips, 'preview').mockResolvedValue(placement);
  const commit = vi.spyOn(chips, 'commit').mockResolvedValue({ changeId: 'placement', projectId: 'dest', revision: 8, preview: placement, attempts: [] });
  await ui.click('发布模型');
  await ui.click('选择已有工程放置');
  await ui.select('选择芯片工程', 'dest');
  await ui.click('预览放置');
  expect(preview).toHaveBeenCalledExactlyOnceWith('dest', {operation:'place', expectedRevision:7, modelId:entry.id, version:entry.version, path:''});
  expect(commit).not.toHaveBeenCalled();
  await ui.click('确认放置');
  expect(commit).toHaveBeenCalledExactlyOnceWith('dest', placement, false, expect.any(String));
  expect(ui.openChip).toHaveBeenCalledExactlyOnceWith('dest', 8, 'unit-2');
  await ui.unmount();
});

it('重开已发布任务可改选芯片，补采样保留旧版本并要求新版本号', async () => {
  const ui = await mountDialog(undefined, false, false);
  const published = { ...completed, status: 'published' as const };
  vi.mocked(models.jobs).mockResolvedValue([published]);
  vi.spyOn(models, 'job').mockResolvedValue(published);
  await ui.click('刷新任务');
  await ui.select('提取任务历史', 'extraction');
  await ui.click('选择其他芯片');
  expect(ui.button('用此模型新建芯片')).toBeDefined();
  await ui.click('补采样并发布新版本');
  expect(ui.button('提取预检')?.attrs.has('disabled')).toBe(true);
  expect(ui.container.textContent).toContain('请填写模型名称和版本');
  expect(ui.publish).not.toHaveBeenCalled();
  await ui.unmount();
});

it('合并旧版采样后核验完整预检波长', () => {
  const merged = { ...entry, model: { ...entry.model, maxNm: 1560, samples: { ...entry.model.samples, '1560': [] }, calibration: { verified: true, records: { ...records, '1560': { ...records['1550'], wavelengthNm: 1560 } } } } };
  const body = { ...request, mergeVersion: '0.9.0' };
  expect(previewExtraction(body, merged, [1550,1560]).rows).toHaveLength(2);
  expect(() => previewExtraction(body, merged, [1550,1570])).toThrow('波长');
});

it('仅入库不预览芯片或提交变更', async () => {
  const preview = vi.spyOn(chips, 'preview');
  const commit = vi.spyOn(chips, 'commit');
  const ui = await mountDialog();
  await ui.click('仅入库');
  expect(ui.close).toHaveBeenCalledWith(expect.stringContaining('已入库'));
  expect(preview).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  await ui.unmount();
});

it('无基线可仅替换，按提交返回的新修订打开芯片', async () => {
  const preview = { ...impact, intent: { ...impact.intent, baselineId: '' }, canRetest: false };
  vi.spyOn(chips, 'preview').mockResolvedValue(preview);
  const commit = vi.spyOn(chips, 'commit').mockResolvedValue({ changeId: 'change', projectId: 'chip', revision: 8, preview, attempts: [] });
  const ui = await mountDialog();
  await ui.click('入库并预览替换');
  await ui.click('仅替换');
  expect(commit).toHaveBeenCalledExactlyOnceWith('chip', preview, false, expect.any(String));
  await ui.click('返回芯片 r8');
  expect(ui.target.open).toHaveBeenCalledExactlyOnceWith(8);
  await ui.unmount();
});

it('无基线时显示参数冲突、采样缺口及恢复路径，阻止提交', async () => {
  vi.spyOn(chips, 'preview').mockResolvedValue({ ...impact, conflicts: ['s2/c1.params.ratio'], missing: [1560], canRetest: false });
  const ui = await mountDialog();
  await ui.click('入库并预览替换');
  expect(ui.container.textContent).toContain('s2/c1.params.ratio');
  expect(ui.container.textContent).toContain('1560 nm');
  expect(ui.container.textContent).toContain('s1/c2');
  expect(ui.button('仅替换')?.attrs.has('disabled')).toBe(true);
  expect(ui.button('替换并复测')).toBeUndefined();
  await ui.unmount();
});

it('重试预览不再入库，重试提交沿用请求，失败后仅重试复测并返回新修订', async () => {
  const preview = vi.spyOn(chips, 'preview').mockRejectedValueOnce(new Error('断线')).mockResolvedValue(impact);
  const change: ChipModelChange = { changeId: 'change', projectId: 'chip', revision: 8, preview: impact,
    attempts: [{ mode: 'fixed', requestId: 'request', attemptId: 'attempt', taskId: 'task', status: 'failed', reason: '排队失败', report: null }] };
  const commit = vi.spyOn(chips, 'commit').mockRejectedValueOnce(new Error('断线')).mockResolvedValue(change);
  const retry = vi.spyOn(chips, 'retest').mockResolvedValue({ ...change, attempts: [{ ...change.attempts[0], status: 'queued', reason: '' },...change.attempts] });
  const ui = await mountDialog('base');
  await ui.click('入库并预览替换');
  expect(ui.container.textContent).toContain('已入库');
  await ui.click('重试预览');
  expect(preview).toHaveBeenCalledWith('chip', expect.objectContaining({ path: 's2/c1', expectedRevision: 7, baselineId: 'base', scope: 'current', modelId: entry.id, version: entry.version }));
  expect(commit).not.toHaveBeenCalled();
  await ui.click('替换并复测');
  await ui.click('重试提交');
  expect(commit.mock.calls[0]).toEqual(['chip', impact, true, expect.any(String)]);
  expect(commit.mock.calls[1]).toEqual(commit.mock.calls[0]);
  expect(ui.container.textContent).toContain('排队失败');
  await ui.click('仅重试复测');
  expect(retry).toHaveBeenCalledExactlyOnceWith('chip', 'change', 'fixed', expect.any(String));
  expect(ui.container.textContent).not.toContain('排队失败');
  expect(commit).toHaveBeenCalledTimes(2);
  expect(ui.publish).toHaveBeenCalledExactlyOnceWith('extraction', 'preview');
  expect(ui.start).toHaveBeenCalledTimes(1);
  await ui.click('返回芯片 r8');
  expect(ui.target.open).toHaveBeenCalledExactlyOnceWith(8);
  await ui.unmount();
});

it("默认仅显示紧凑入口，弹窗使用合法库 ID，保存前需校准并确认", () => {
  const props = { project, result, target: { projectId: 'chip', revision: 7, path: 's2/c1', open: vi.fn() }, onSaved: vi.fn() };
  const html = renderToStaticMarkup(<Extraction {...props} />);
  expect(html).toContain("提取为模型");
  expect(html).not.toMatch(/disabled=|dialog|校准预览|替换/);
  const dialog = renderToStaticMarkup(<ExtractionDialog {...props} close={vi.fn()} />);
  expect(dialog).toContain("<dialog");
  expect(dialog).toContain('value="model-project-1"');
  expect(dialog).toContain('value="1550"');
  expect(dialog).toContain("反向编号");
  expect(dialog).toContain("+i");
  expect(dialog).toContain("未选择基线");
  expect(dialog).toContain('提取预检');
  expect(dialog).not.toContain('入库并预览替换');
  expect(props.target.open).not.toHaveBeenCalled();
  expect(props.onSaved).not.toHaveBeenCalled();
});

it.each([
  [ports.filter(p => p.side === 'left'), '至少需要'],
  [ports.filter(p => p.side === 'right'), '至少需要'],
  [[{ ...ports[0], modes: ["TE1"] }, ...ports.slice(1)], "TE0"],
  [[{ ...ports[0], modes: ["TE0", "TE1"] }, ...ports.slice(1)], "TE0"],
  [[ports[2], ...ports.slice(1)], "ID 不能重复"],
] as [Port[], string][])("拒绝不合格端口 %#", (invalid, reason) => {
  const html = renderToStaticMarkup(<Extraction result={{ ...result, config: { ...result.config, ports: invalid } }} project={project} />);
  expect(html).toContain(reason);
  expect(html).toContain("disabled=");
});

it.each([{ taskId: "other" }, { structureVersion: "other" }, { taskId: undefined, structureVersion: undefined }] as Partial<DeviceProject>[])("拒绝未绑定或不一致的项目 %#", changes => {
  const html = renderToStaticMarkup(<Extraction result={result} project={{ ...project, ...changes }} />);
  expect(html).toContain("不一致");
  expect(html).toContain("disabled=");
});

it("标准端口按编号映射，其他端口按纵向位置建议", () => {
  expect(suggestedMapping(result.config)).toEqual(mapping);
  const custom = { ...result.config, ports: ports.map((p, index) => ({ ...p, id: `p${index}` })) };
  expect(suggestedMapping(custom)).toEqual({ p0: "OUT2", p1: "IN2", p2: "OUT1", p3: "IN1" });
  expect(suggestedMapping({ ...custom, name: "其他" })).toEqual({ p0: "OUT2", p1: "IN2", p2: "OUT1", p3: "IN1" });
});

it.each(["", "1550,", "1550,坏值", "1550,,1560", "1550 1550.00", "1199", "1701", "1550.001", "Infinity", "0x60e", Array.from({ length: 502 }, (_, i) => (1200 + i / 100).toFixed(2)).join(",")])("拒绝非法采样 %#", text => {
  expect(validateExtraction(ports, mapping, text, request.id)).toBeTypeOf("string");
});

it("校验方向、唯一性和库 ID，支持中英文分隔和边界波长", () => {
  expect(validateExtraction(ports, mapping, "1700， 1550.25 1200", request.id)).toEqual([1200, 1550.25, 1700]);
  expect(validateExtraction(ports, { ...mapping, IN1: "OUT1", OUT1: "IN1" }, "1550", request.id)).toContain("输入端口");
  expect(validateExtraction(ports, { ...mapping, IN1: "IN2" }, "1550", request.id)).toContain("不能重复");
  for (const id of ["中文", "1abc", "a".repeat(65)]) expect(validateExtraction(ports, mapping, "1550", id)).toContain("库 ID");
});

it("预览请求不写库，并展示服务端两个阶段的真实校准值", async () => {
  const preview = previewExtraction(request, entry);
  const html = renderToStaticMarkup(<CalibrationPreview preview={preview} />);
  for (const text of ["1550–1550 nm", "连续", "固化", "1e-12", "2e-12", "3e-12", "0.1%", "0.95", "90.25%", "81%"]) expect(html).toContain(text);
});

it("拒绝未验证、缺记录、波长或来源不符的预览", async () => {
  for (const calibration of [{ verified: false, records }, { verified: true, records: {} }]) {
    expect(() => previewExtraction(request, { ...entry, model: { ...entry.model, calibration } })).toThrow('校准');
  }
  for (const changes of [{ taskId: 'other' }, { structureVersion: 'other' }, { wavelengths: [1560] }, { version: 'other' }]) {
    expect(() => previewExtraction({ ...request, ...changes }, entry)).toThrow('不一致');
  }
});
