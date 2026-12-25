import { expect, it } from 'vitest';
import { readPoint, workspaceUrl } from './workspace';

it('芯片修订、选中层级和器件返回点可由地址恢复', () => {
  const origin = {kind: 'chip' as const, id: 'abc', revision: 7, baselineId: 'base-42', selection: 's2/c1'};
  const url = new URL(workspaceUrl({kind: 'device', id: 'xyz', revision: 2, selection: '', origin}), 'http://localhost');
  expect(readPoint('device', 'xyz', url.searchParams)).toEqual({kind: 'device', id: 'xyz', revision: 2, selection: '', origin});
});

it('忽略站外返回点和无效修订', () => {
  const point = readPoint('device', 'xyz', new URLSearchParams({from: 'https://example.org', revision: '-1'}));
  expect(workspaceUrl(point)).toBe('/device/xyz');
});
