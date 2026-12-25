import { expect, it } from 'vitest';
import f from '../../../schema/fixtures/chip.json';
import { templateConfig } from '../device-templates';
import { chipConfig, chipSnapshot, chipMatrix, chipMetric } from './chip';

it('工程单位、轴、复数与零泄漏符合后端契约', () => {
  expect(chipSnapshot.parse(f.snapshot)).toEqual(f.snapshot);
  expect(chipMatrix.parse(f.matrix)).toEqual(f.matrix);
  expect(chipMetric.parse(f.metric)).toEqual(f.metric);
  expect(chipMatrix.safeParse({...f.matrix,powers:[[1]]}).success).toBe(false);
  expect(chipMetric.safeParse({...f.metric,xtDb:0}).success).toBe(false);
  expect(chipConfig.safeParse(templateConfig('router')).success).toBe(false);
  for (const patch of f.invalid) {
    const c = f.snapshot.config;
    expect(chipConfig.safeParse({...c,test:{...c.test,...patch}}).success).toBe(false);
  }
});
