import { describe, expect, it } from 'vitest';
import { lessons, readFirstTourStatus, shouldStart, writeFirstTourStatus } from './first-tour';

describe('首次开始教学', () => {
  it.each(['工程中心', '芯片', '器件'] as const)('%s 保留演示和完整操作流程', domain => {
    const steps = lessons(domain);
    expect(steps.length).toBeLessThanOrEqual(10);
    expect(steps.map(s => s.target)).toEqual(expect.arrayContaining(['product', 'editor', '[data-run]', 'results', 'help']));
    expect(steps.some(s => s.demo)).toBe(true);
    expect(steps.every(s => s.title && s.description)).toBe(true);
  });
  it('首次和中断后自动启动，完成或跳过后不打扰', () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); } };
    expect(shouldStart(readFirstTourStatus(storage))).toBe(true);
    for (const status of ['进行中', '已跳过', '已完成'] as const) {
      writeFirstTourStatus(status, storage);
      expect(readFirstTourStatus(storage)).toBe(status);
      expect(shouldStart(readFirstTourStatus(storage))).toBe(status === '进行中');
    }
  });
  it('浏览器禁止存储时保留本次页面的状态', () => {
    const denied = () => { throw new Error('不可访问'); };
    writeFirstTourStatus('已跳过', {setItem: denied});
    expect(readFirstTourStatus({getItem: denied})).toBe('已跳过');
  });
});
