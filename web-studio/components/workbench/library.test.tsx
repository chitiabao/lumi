import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { Meta } from '@/features/templates/catalog';
import type { ChipLibraryEntry } from '@/lib/api/models';
import { filterTemplates, Library, ModelCard, sourceRevision } from './library';
import { ModelActions, ModelPicker } from '@/features/schematic/ModelPicker';
import type { ChipConfig, ChipModel } from '@/lib/contracts/generated';
import fixture from '../../../schema/fixtures/chip.json';

it('器件库提供五个页签和共用搜索框，默认加载模板', () => {
  const html = renderToStaticMarkup(<Library show={vi.fn()}/>);
  expect(html.match(/role="tab"/g)).toHaveLength(5);
  for (const label of ['模板', '我的工程', '模型库', '示例', '外部导入']) expect(html).toContain(`>${label}</button>`);
  expect(html.match(/type="search"/g)).toHaveLength(1);
  expect(html).toContain('加载中');
});

const metrics = { amplitudeError: 0.01, powerError: 0.02, reflectionPower: 0.001, maxSingularValue: 0.98 };
const entry = {
  name: '定向耦合器', id: 'test', version: '2', deviceProjectId: 'device-a', taskId: 'task-a', structureVersion: 's1',
  portMap: { left: 'IN1' }, references: ['测试芯片'], structureDigest: 'digest',
  model: {
    kind: 'extracted', id: 'model-a', version: '1', minNm: 1520, maxNm: 1560, ports: [{ id: 'IN1', direction: 'in', mode: 'TE0' }],
    reference: 'face', direction: 'forward', reflection: 'neglected', units: 'nm,um,rad,dB', samples: {}, params: {},
    calibration: { verified: true, source: { revision: 7, deviceProjectId: 'device-a', taskId: 'task-a', structureVersion: 's1', portMap: { left: 'IN1' } }, records: {
      '1550': { wavelengthNm: 1550, continuous: metrics, solid: { ...metrics, maxSingularValue: 0.96 } },
    } },
  },
} satisfies ChipLibraryEntry;

it('提取条目保留来源版本、端口、芯片引用与两种结构验证指标', () => {
  const html = renderToStaticMarkup(<ModelCard model={entry.model} entry={entry}/>);
  for (const label of ['定向耦合器 · v2', '1520–1560 nm', '任务 task-a', '已校准', '测试芯片', 'IN1 · 输入 · TE0', 'left→IN1', '1550 nm', '最大奇异值 0.98', '最大奇异值 0.96', '打开器件 r7']) expect(html).toContain(label);
  expect(sourceRevision(entry)).toBe(7);
});

it('来源版本无效或工程不符时不回退到最新版', () => {
  const valid = entry.model.calibration.source;
  for (const source of [undefined, { ...valid, revision: 0 }, { ...valid, deviceProjectId: 'other' },
    { ...valid, taskId: 'other' }, { ...valid, structureVersion: 'other' }, { ...valid, portMap: {} },
    { ...valid, portMap: { left: 'IN2' } }, { ...valid, portMap: { left: 'IN1', right: 'OUT1' } }]) {
    const model = { ...entry.model, calibration: { source } };
    const html = renderToStaticMarkup(<ModelCard model={model} entry={{ ...entry, model }}/>);
    expect(html).toContain('缺少有效来源版本');
    expect(html).not.toContain('打开器件');
  }
});

it('库卡片允许用模型新建芯片，未保存芯片提示保存，移相器禁换', () => {
  const config = structuredClone(fixture.snapshot.config) as ChipConfig;
  const current: ChipModel = { ...entry.model, kind: 'phase' };
  const html = renderToStaticMarkup(<ModelActions value={vi.fn()}><ModelCard model={entry.model} entry={entry} config={config} selection="p" current={current}/></ModelActions>);
  for (const text of ['用此模型新建芯片', '添加到当前电路', '替换兼容实例', '请先保存当前芯片', '受控移相器不可替换']) expect(html).toContain(text);
  expect(html).toMatch(/disabled=""[^>]*>添加到当前电路/);
});

it('选择器列出波导采样兼容性，移相器没有应用入口', () => {
  const config = structuredClone(fixture.snapshot.config) as ChipConfig;
  const model: ChipModel = { ...entry.model, kind: 'waveguide' };
  config.design.models = [model];
  config.design.circuits.find(c => c.id === config.design.root)!.instances = [{ id: 'w', ref: model.id, name: '', params: {} }];
  const render = () => renderToStaticMarkup(<ModelPicker config={config} path="w" library={[entry]} onChange={vi.fn()}/>);
  expect(render()).toContain('模型缺少测试波长采样');
  model.kind = 'phase';
  expect(render()).not.toContain('选择库模型');
});

it('理想模型显示当前芯片引用路径，不显示提取任务或来源跳转', () => {
  const html = renderToStaticMarkup(<ModelCard model={{ ...entry.model, kind: 'coupler', calibration: {} }} paths={['s1/c1']}/>);
  expect(html).toContain('来源 理想模型');
  expect(html).toContain('当前芯片引用 s1/c1');
  expect(html).not.toMatch(/打开器件|任务|未通过校准/);
});

it('示例仅包含已登记的模板，支持按名称、类型和描述筛选', () => {
  const chip = { id: 'mzi', name: 'MZI', kind: 'chip', summary: '光开关' } as Meta;
  const device = { id: 'coupler', name: '耦合器', kind: 'device', description: '光开关', example: 'saved' } as Meta;
  const items = [chip, device];
  expect(filterTemplates(items, '', false)).toEqual(items);
  expect(filterTemplates(items, ' mZi ', false)).toEqual([chip]);
  expect(filterTemplates(items, '基础器件', true)).toEqual([device]);
  expect(filterTemplates(items, '光开关', true)).toEqual([device]);
  expect(filterTemplates(items, 'MZI', true)).toEqual([]);
});
