import { expect, test } from 'vitest';
import { initial, selectMatrix } from './data';
import { db } from '@/features/chip/routing';

const targets = [[1,2,3,4],[3,1,4,2]];
const matrices = targets.flatMap(target => Array.from({length:21}, (_, i) => ({
  wavelengthNm:1540+i, target, word:'', inputIds:[], outputIds:[], powers:[], normalization:'output/incident' as const,
})));

test('复位定位偏差基线的首路和目标出口', () => {
  expect(initial({matrices})).toEqual({index:31,input:0,output:2});
});

test('切换排列及波长保持所选输入并定位目标输出', () => {
  matrices.forEach(({target,wavelengthNm},index) => target.forEach((port,input) => {
    expect(selectMatrix({matrices},target,wavelengthNm,input)).toEqual({index,input,output:port-1});
  }));
});

test('原版矩阵区分零泄漏和不适用', () => {
  expect(db(null)).toBe('不适用');
  expect(db(null,true)).toBe('−∞');
});
