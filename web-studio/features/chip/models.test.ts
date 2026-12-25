import { expect, it } from 'vitest';
import type { ChipConfig, ChipModel } from '@/lib/contracts/generated';
import fixture from '../../../schema/fixtures/chip.json';
import { modelPaths, replaceModel, testWavelengths } from './models';

function config() {
  const c = structuredClone(fixture.snapshot.config) as ChipConfig;
  const ports = [{ id: 'IN', direction: 'in' as const, mode: 'TE0' as const }, { id: 'OUT', direction: 'out' as const, mode: 'TE0' as const }];
  const waveguide: ChipModel = { id: 'waveguide', version: '1', kind: 'waveguide', ports, params: {}, minNm: 1200, maxNm: 1700, reference: 'facet', direction: 'forward', reflection: 'neglected', units: 'nm,um,rad,dB', samples: { '1550': [] }, calibration: {} };
  c.design.models = [waveguide];
  c.design.circuits = [
    { id: 'top', ports, instances: [{ id: 's1', ref: 'sub', name: '', params: {} }, { id: 's2', ref: 'sub', name: '', params: {} }], links: [], bindings: {} },
    { id: 'sub', ports, instances: [{ id: 'p', ref: 'waveguide', name: '', params: {} }], links: [], bindings: {} },
  ];
  c.design.overrides = { 's2/p': 'waveguide' };
  c.design.root = 'top';
  return c;
}
function model(c: ChipConfig, id = 'waveguide'): ChipModel { return c.design.models.find(item => item.id === id)!; }

it('展开叶实例并按覆盖取模型，循环引用安全', () => {
  const c = config();
  expect(modelPaths(c).map(item => item.path)).toEqual(expect.arrayContaining(['s1/p', 's2/p']));
  c.design.circuits.push({ id: 'loop', ports: [], instances: [{ id: 'self', ref: 'loop', name: '', params: {} }], links: [], bindings: {} });
  c.design.root = 'loop';
  expect(modelPaths(c)).toEqual([]);
});

it('批量替换写独立快照，不得用缺少采样或端口不匹配的模型', () => {
  const c=config();
  const source:ChipModel={...model(c),id:'sampled',kind:'extracted',calibration:{verified:true,source:{version:'v1'}}};
  const updated=replaceModel(c,'s1/p',source,true);
  expect(updated.design.overrides).toEqual({'s1/p':'sampled','s2/p':'sampled'});
  expect(updated.design.models.at(-1)?.calibration).not.toBe(source.calibration);
  expect(replaceModel(updated,'s1/p',undefined,true).design.models).toEqual(c.design.models);
  expect(()=>replaceModel(c,'s1/p',{...source,samples:{}},false)).toThrow(/采样/);
  expect(()=>replaceModel(c,'s1/p',{...source,ports:source.ports.slice(1)},false)).toThrow(/端口/);
  expect(()=>replaceModel(c,'s1/p',{...source,reference:'other'},false)).toThrow(/参考面/);
});

it('1×1 波导替换保留接线，实例参数和受控移相器阻止静态替换', () => {
  const c = config();
  const source: ChipModel = { ...model(c), id: 'sampled', kind: 'extracted', calibration: { verified: true } };
  expect(replaceModel(c, 's1/p', source, false).design.circuits).toBe(c.design.circuits);
  c.design.circuits[1].instances[0].params = { lengthUm: 10 };
  expect(() => replaceModel(c, 's1/p', source, false)).toThrow(/lengthUm/);
  model(c).kind = 'phase';
  expect(() => replaceModel(c, 's1/p', source, true)).toThrow(/受控移相器/);
});

it('扫频波长包含中心点并去重排序', () => {
  const c = config();
  c.test.mode = 'sweep';
  c.test.centerNm = 1550;
  c.test.wavelengths = [1600, 1310, 1550, 1310];
  expect(testWavelengths(c)).toEqual([1310, 1550, 1600]);
});

it('替换单个实例并保持其他配置不变，恢复时删除覆盖', () => {
  const c = config();
  const before = c.test;
  const source = model(c);
  const replacement = { ...source, id: 'waveguide-new', version: '2', samples: { ...source.samples, '1550': source.samples['1550'] ?? [] } };
  const next = replaceModel(c, 's1/p', replacement, false);
  expect(next.design.overrides['s1/p']).toBe('waveguide-new');
  expect(next.test).toBe(before);
  expect(replaceModel(next, 's1/p', undefined, false).design.overrides['s1/p']).toBeUndefined();
});
