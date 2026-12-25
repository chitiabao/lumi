import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { ChipConfig, ChipPort, Circuit } from '@/lib/contracts/generated';
import fixture from '../../../schema/fixtures/chip.json';
import { Schematic } from './index';
import { Inspector } from './Inspector';
import { addPorts, canInsert, locate, move, occupied, positions, regroup, removePort } from './net';

function config() {
  const config = structuredClone(fixture.snapshot.config) as ChipConfig;
  const ports: ChipPort[] = [{ id: 'IN1', direction: 'in', mode: 'TE0' }, { id: 'OUT1', direction: 'out', mode: 'TE0' }];
  const link = { id: 'l1', source: 'p.OUT1', target: 'w.IN1', lengthUm: 10, neff: 2.4, lossDb: .1 };
  const mzi: Circuit = { id: 'mzi', ports, instances: ['p', 'w'].map(id => ({ id, ref: 'phase', name: '', params: {} })),
    links: [link], bindings: { IN1: 'p.IN1', OUT1: 'w.OUT1' } };
  config.design.models.push({ id: 'phase', kind: 'phase', ports, reference: 'facet', version: '1', direction: 'forward', reflection: 'neglected',
    units: 'nm,um,rad,dB', minNm: 1200, maxNm: 1700, params: { phaseRad: 0 }, samples: {}, calibration: {} });
  config.design.circuits.push(mzi);
  const top = config.design.circuits[0];
  top.instances = ['s1', 's2'].map(id => ({ id, ref: 'mzi', name: '', params: {} }));
  top.ports = ports;
  top.links = [{ ...link, source: 's1.OUT1', target: 's2.IN1' }];
  top.bindings = { IN1: 's1.IN1', OUT1: 's2.OUT1' };
  config.design.switches = ['s1/p', 's2/p'];
  config.control.phases = { 's1/p': 1, 's2/p': 0 };
  config.design.overrides = { 's2/p': 'phase' };
  return config;
}

it('受控移相器不提供静态替换，只有可追溯的快照才允许打开器件', () => {
  const c = config();
  const layer = c.design.circuits[1];
  const show = () => renderToStaticMarkup(<Inspector config={c} circuit={layer} selected={layer.instances[0]} prefix="s1" onChange={()=>{}} onSelect={()=>{}} onDesign={()=>{}}/>);
  expect(show()).toContain('受控移相器不可替换');
  expect(show()).not.toContain('在器件工作台设计');
  const model = c.design.models.find(m=>m.id==='phase')!;
  model.kind='extracted';
  expect(show()).toContain('仅模型快照，无法打开来源');
  expect(show()).not.toContain('在器件工作台设计');
});

it('只记录层级图面坐标，保留设计、激励和控制', () => {
  const before = config();
  const after = move(before, 's1/p', { x: 20, y: 50 });
  expect(after.design).toBe(before.design);
  expect(after.control).toBe(before.control);
  expect(after.test).toBe(before.test);
  expect(before.view).toEqual({});
  expect(positions(after)['s1/p']).toEqual({ x: 20, y: 50 });
});

it('局部封装跨边界重接原链路，在每个引用位置迁移控制路径', () => {
  const before = move(config(), 's2/p', { x: 4, y: 8 });
  const mzi = before.design.circuits[1];
  const after = regroup(before, mzi, ['p'], 'block1');
  const [, parent, child] = after.design.circuits;
  expect(child.bindings).toEqual({ IN1: 'p.IN1', OUT1: 'p.OUT1' });
  expect(parent.bindings.IN1).toBe('block1.IN1');
  expect(parent.links).toEqual([{ ...mzi.links[0], source: 'block1.OUT1' }]);
  expect(after.control.phases).toEqual({ 's1/block1/p': 1, 's2/block1/p': 0 });
  expect(after.design.switches).toEqual(['s1/block1/p', 's2/block1/p']);
  expect(after.design.overrides).toEqual({ 's2/block1/p': 'phase' });
  expect(positions(after)['s2/block1/p']).toEqual({ x: 4, y: 8 });
  expect(locate(after.design, 's2/block1/p.OUT1').selected?.id).toBe('p');
  expect(canInsert(after.design, 'block1', 'top')).toBe(false);
  expect(mzi.bindings.IN1).toBe('p.IN1');
});

it('整层封装保留内连，删除清理路径和映射', () => {
  const before = config();
  const mzi = before.design.circuits[1];
  const after = regroup(before, mzi, ['p', 'w'], 'block');
  expect(after.design.circuits[2].links).toEqual(mzi.links);
  expect(occupied(after.design.circuits[1])).toEqual(new Set(['block.IN1', 'block.OUT1']));
  const removed = regroup(after, after.design.circuits[1], ['block']);
  expect(removed.design.switches).toEqual([]);
  expect(removed.control.phases).toEqual({});
  expect(removed.design.circuits[1].bindings).toEqual({});
});

it('删除子电路端口同步断开上层连线与映射', () => {
  const before = config();
  const [top, sub] = removePort(before, before.design.circuits[1], 'OUT1').design.circuits;
  expect(top.links).toEqual([]);
  expect(top.bindings).toEqual({ IN1: 's1.IN1' });
  expect(sub.bindings).toEqual({ IN1: 'p.IN1' });
});

const render = (selection: string, powers: Record<string, number>, editing = false) => renderToStaticMarkup(
  <Schematic config={config()} selection={selection} powers={powers} path={['s1', 's2']} editing={editing} onSelect={() => {}} onChange={() => {}} />);

it('只读视图分开目标与实算，零功率区别于无结果', () => {
  const empty = render('s1', {});
  expect(empty).toContain('目标路径');
  expect(empty).toContain('暂无端口功率');
  expect(empty).not.toContain('工程树');
  expect(empty).not.toContain('data-lit="true"');
  expect(render('s1', { 's1.OUT1': 0 })).toContain('实算端口功率');
  expect(render('s1', { 's1.OUT1': .99 })).toContain('data-lit="true"');
});

function sidebar(data: ChipConfig, selection: string) {
  const { circuit, prefix, selected } = locate(data.design, selection);
  return renderToStaticMarkup(<Inspector config={data} circuit={circuit!} prefix={prefix} selected={selected} onChange={() => {}} onSelect={() => {}} />);
}

it('独立工程树展开选中路径，区分显示名、实例 id 与模型 id', () => {
  const data = config();
  data.design.circuits[1].instances[0].name = '上臂';
  const html = sidebar(data, 's2/p.OUT1');
  for (const label of ['工程树', '展开 s1', '折叠 s2', '进入子电路 s2', '上臂</span><small>p</small>', '移相器 · phase', 'aria-pressed="true"', 'data-instance="s2/p"', '封装子电路', '外部端口映射', '引出全部悬空端口']) expect(html).toContain(label);
  expect(html).not.toContain('mzi 原理图');
  const canvas = render('s2/p', { 's2/p.OUT1': .123 }, true);
  expect(canvas).not.toContain('工程树');
  for (const label of ['mzi 原理图', '返回', 's2/p.OUT1', '0.123', '无局部场', '/device/new']) expect(canvas).toContain(label);
});

it('空子电路的尾斜杠定位到子层，不显示父实例属性', () => {
  const data = config();
  data.design.circuits[1].instances = [];
  expect(locate(data.design, 's1/')).toMatchObject({ prefix: 's1', selected: undefined, circuit: { id: 'mzi' } });
  const html = sidebar(data, 's1/');
  expect(html).toContain('正在编辑 mzi');
  expect(html).toContain('当前电路为空');
  expect(html).not.toContain('data-instance=');
});

function unbound() {
  const data = config();
  data.test.inputs = {};
  const top = data.design.circuits[0];
  top.ports = [];
  top.bindings = {};
  return data;
}

it.each(['in', undefined] as const)('手动或批量创建首个顶层输入时仅为首个端口设置单位激励 %s', direction => {
  const data = unbound();
  const top = data.design.circuits[0];
  top.links = [];
  expect(sidebar(data, '')).toContain('单位激励');
  const next = addPorts(data, top, direction);
  expect(next.test.inputs).toEqual({ IN1: { re: 1, im: 0 } });
  expect(sidebar(next, '')).toContain('IN1 使用单位激励（1 + 0i），可在「仿真」中修改');
  expect(next.design.circuits[0].bindings).toEqual(direction ? { IN1: 's1.IN1' } : {
    IN1: 's1.IN1', OUT1: 's1.OUT1', IN2: 's2.IN1', OUT2: 's2.OUT1',
  });
  expect(data.test.inputs).toEqual({});
  expect(top.ports).toEqual([]);
});

it('批量引出保留已有映射与连线，只复用同向同模式的未映射端口', () => {
  const data = unbound();
  const [top, sub] = data.design.circuits;
  sub.ports[0].mode = 'TE1';
  top.ports = [
    { id: 'IN1', direction: 'in', mode: 'TE0' },
    { id: 'OUT1', direction: 'out', mode: 'TE1' },
    { id: 'custom', direction: 'in', mode: 'TE1' },
    { id: 'OUT2', direction: 'out', mode: 'TE0' },
  ];
  top.bindings = { OUT2: 's2.OUT1' };
  const next = addPorts(data, top);
  const result = next.design.circuits[0];
  expect(result.bindings).toEqual({ custom: 's1.IN1', OUT2: 's2.OUT1' });
  expect(result.links).toEqual(top.links);
  expect(result.ports).toEqual(top.ports);
  expect(next.test.inputs).toEqual({});
  expect(addPorts(next, result)).toBe(next);
});

it('已有激励、已有输入端口、子层、纯输出和非单次模式不自动激励', () => {
  const data = unbound();
  const [top, sub] = data.design.circuits;
  expect(addPorts(data, top, 'out').test).toBe(data.test);
  expect(addPorts(data, { ...sub, ports: [], bindings: {} }).test).toBe(data.test);
  expect(addPorts(data, { ...top, ports: sub.ports }, 'in').test).toBe(data.test);
  data.test.inputs = { IN1: { re: 0, im: 0 } };
  expect(addPorts(data, top).test).toBe(data.test);
  data.test.inputs = {};
  data.test.mode = 'sweep';
  expect(addPorts(data, top).test).toBe(data.test);
});

it('选中内部端口时保留层级路径并放大端口标记', () => {
  const html = render('s2/p.OUT1', { 's2/p.OUT1': .123 }, true);
  expect(html).toContain('aria-label="s2/p.OUT1"');
  expect(html).toContain('r="6"');
  expect(html).toContain('stroke="#d8d0ff"');
});
