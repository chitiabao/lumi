import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readPoint, useWorkspace, useWorkspaceGuard, WorkspaceProvider, workspaceUrl } from '@/components/workbench/workspace';
import { useWizard } from './wizard';
import type { Config } from './catalog';

const api = vi.hoisted(() => ({
  push: vi.fn(), replace: vi.fn(), guard: vi.fn(), inspect: vi.fn(), chipSave: vi.fn(), deviceSave: vi.fn(),
  submit: vi.fn(), runDevice: vi.fn(), example: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: api.push, replace: api.replace }) }));
vi.mock('@/lib/api/chip', () => ({ chips: { save: api.chipSave, submit: api.submit } }));
vi.mock('@/lib/api/projects', () => ({ devices: { save: api.deviceSave } }));
vi.mock('@/lib/api/device', () => ({ getDeviceExample: api.example, runDevice: api.runDevice }));
vi.mock('./preview', () => ({ Preview: () => null }));
vi.mock('./settings', () => ({
  Settings: ({ config, onChange }: { config: Config; onChange: (value: Config) => void }) =>
    <button onClick={() => onChange({ ...config, name: '修改后' })}>{config.name}</button>,
}));
vi.mock('./catalog', () => {
  const common = { preview: { ports: [] }, assumptions: [], limits: [], nextSteps: [] };
  const chip = { ...common, kind: 'chip', id: 'benes', name: '芯片模板' };
  const device = { ...common, kind: 'device', id: 'coupler', name: '器件模板', example: 'saved' };
  return {
    catalog: async () => [chip, device], inspect: api.inspect,
    detail: async (id: string) => id === 'benes'
      ? { meta: chip, config: { name: '芯片初值', design: {}, test: { centerNm: 1550 }, control: { target: [] }, rules: {} } }
      : { meta: device, config: { name: '器件初值', ports: [], cases: [] } },
  };
});

// Node 环境只提供 ReactDOM 挂载、更新和委托点击所需的节点接口。
class TestNode extends EventTarget {
  ownerDocument = document;
  parentNode: TestNode | null = null;
  children: TestNode[] = [];
  attrs = new Map<string, string>();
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
  close() { this.removeAttribute('open'); }
  nodes(): TestNode[] { return [this, ...this.children.flatMap(child => child.nodes())]; }
}

let container: TestNode;
let root: Root;
const origin = { kind: 'chip' as const, id: 'source-1', revision: 7, selection: 's2/c1 + A' };
function Launcher() {
  const { show, wizard } = useWizard();
  const workspace = useWorkspace();
  useWorkspaceGuard(api.guard);
  return <><button onClick={() => show()}>新建</button>{wizard}
    {workspace.origin && <button onClick={() => workspace.navigate(workspaceUrl(workspace.origin!))}>返回芯片</button>}
  </>;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('location', new URL('http://localhost/device/current'));
  vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    createElement: (tag: string) => new TestNode(tag.toUpperCase()),
    createTextNode: (value: string) => new TestNode('#text', 3, value),
    defaultView: window,
  }));
  api.guard.mockResolvedValue(true);
  api.inspect.mockResolvedValue('预检通过');
  api.chipSave.mockResolvedValue({ projectId: 'c', revision: 2 });
  api.deviceSave.mockResolvedValue({ projectId: 'd', revision: 3 });
  container = new TestNode('DIV');
  root = createRoot(container as unknown as HTMLElement);
  const url = new URL(workspaceUrl({ kind: 'device', id: 'current', selection: '', origin }), location.origin);
  const initial = readPoint('device', 'current', url.searchParams);
  await act(async () => root.render(<WorkspaceProvider initial={initial}><Launcher /></WorkspaceProvider>));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetAllMocks();
});

function button(label: string) {
  const node = container.nodes().find(n => n.tagName === 'BUTTON' && n.textContent === label);
  if (!node) throw new Error(`未找到按钮 ${label}，当前界面 ${container.textContent}`);
  return node;
}
async function click(label: string) {
  const target = button(label);
  expect(target.attrs.has('disabled'), label).toBe(false);
  const event = new Event('click', { bubbles: true });
  Object.defineProperty(event, 'target', { value: target });
  await act(async () => { container.dispatchEvent(event); });
}
function step(label: string) {
  expect(container.nodes().filter(n => n.attrs.get('aria-current') === 'step').map(n => n.textContent.trim().slice(1).trim())).toEqual([label]);
}
async function inspect() {
  await act(async () => { await vi.runOnlyPendingTimersAsync(); });
}

it('三步往返保留设置，预检和未保存确认通过后才允许创建芯片', async () => {
  await click('新建');
  step('选模板');
  await click('下一步');
  step('基础设置');
  expect(button('下一步').attrs.has('disabled')).toBe(true);
  await click('芯片初值');
  await inspect();
  api.guard.mockResolvedValueOnce(false);
  await click('下一步');
  step('基础设置');
  expect(api.push).not.toHaveBeenCalled();
  await click('下一步');
  step('确认与启动');
  await click('上一步');
  await click('上一步');
  step('选模板');
  await click('下一步');
  await inspect();
  await click('下一步');
  expect(api.chipSave).not.toHaveBeenCalled();
  await click('创建并进入工作台');
  expect(api.chipSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: '修改后' }));
  expect(api.push).toHaveBeenCalledExactlyOnceWith('/chip/c?revision=2&guide=benes');
  expect(api.submit).not.toHaveBeenCalled();
});

it('多工程模式在新标签打开芯片，保留原工程草稿且不触发离开确认', async () => {
  const open = vi.fn();
  const bench = { active: true, tabs: null, update: vi.fn(), report: vi.fn(), open, browse: vi.fn(), canLeave: vi.fn(), closeGuard: { current: undefined } };
  await act(async () => root.render(<WorkspaceProvider initial={origin} bench={bench}><Launcher /></WorkspaceProvider>));
  await click('新建');
  await click('下一步');
  await inspect();
  await click('下一步');
  await inspect();
  await click('创建并进入工作台');
  expect(api.guard).not.toHaveBeenCalled();
  expect(api.push).not.toHaveBeenCalled();
  expect(open).toHaveBeenCalledExactlyOnceWith('/chip/c?revision=2&guide=benes');
  expect(container.nodes().some(n => n.tagName === 'DIALOG')).toBe(false);
});

it('取消关闭保留草稿，确认退出后重开恢复默认设置，原工作区未跳转', async () => {
  await click('新建');
  await click('下一步');
  await click('芯片初值');
  await click('关闭');
  await click('继续编辑');
  step('基础设置');
  expect(button('修改后')).toBeDefined();
  await click('关闭');
  await click('退出向导');
  expect(container.nodes().some(n => n.tagName === 'DIALOG')).toBe(false);
  expect(api.push).not.toHaveBeenCalled();
  expect(api.chipSave).not.toHaveBeenCalled();
  await click('新建');
  await click('下一步');
  expect(button('芯片初值')).toBeDefined();
});

it.each([true, false])('器件创建不提交求解，使用预计算示例 %s', async example => {
  const result = { source: 'precomputed', config: { name: '示例配置' } };
  api.example.mockResolvedValue(result);
  await click('新建');
  await click('器件模板');
  await click('下一步');
  if (!example) await click('器件初值');
  await inspect();
  await click('下一步');
  expect(button('创建并运行示例').attrs.has('disabled')).toBe(!example);
  await click(example ? '创建并运行示例' : '创建并进入工作台');
  if (example) {
    expect(api.example).toHaveBeenCalledExactlyOnceWith('saved', expect.any(AbortSignal));
    expect(api.deviceSave).toHaveBeenCalledExactlyOnceWith(result.config, result);
  } else {
    expect(api.example).not.toHaveBeenCalled();
    expect(api.deviceSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: '修改后' }), undefined);
  }
  expect(api.push).toHaveBeenCalledExactlyOnceWith('/device/d?revision=3&guide=coupler');
  expect(api.runDevice).not.toHaveBeenCalled();
});

it('历史后退先恢复器件地址，放弃未保存改动后才跳转芯片', async () => {
  const current = location.href;
  const destination = new URL(workspaceUrl(origin), location.origin).href;
  const pushState = vi.fn((_state, _title, url) => { location.href = url; });
  vi.stubGlobal('history', { pushState });
  async function back() {
    location.href = destination;
    await act(async () => { window.dispatchEvent(new Event('popstate')); });
  }
  api.guard.mockResolvedValueOnce(false);
  await back();
  expect(pushState).toHaveBeenCalledExactlyOnceWith(null, '', current);
  expect(location.href).toBe(current);
  expect(api.replace).not.toHaveBeenCalled();
  await back();
  expect(api.replace).toHaveBeenCalledExactlyOnceWith(destination);
});

it('器件返回芯片受未保存确认保护，保留来源修订与实例路径', async () => {
  api.guard.mockResolvedValueOnce(false);
  await click('返回芯片');
  expect(api.push).not.toHaveBeenCalled();
  await click('返回芯片');
  expect(api.push).toHaveBeenCalledExactlyOnceWith('/chip/source-1?revision=7&path=s2%2Fc1+%2B+A');
});
