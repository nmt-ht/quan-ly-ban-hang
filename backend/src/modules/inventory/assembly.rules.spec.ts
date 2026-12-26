import { describe, expect, it } from 'vitest';
import { assemblyLines, partCost, partShares, splitByShare } from './assembly.rules.js';

const part = (quantity: number, cost: number, percent?: number) => ({ productId: 'x', quantity, cost, percent });

describe('lắp ráp, tháo dỡ', () => {
  it('chia tổng theo tỷ trọng, phần lẻ dồn dòng cuối', () => {
    expect(splitByShare(100, [1, 1, 1])).toEqual([33, 33, 34]);
    expect(splitByShare(100, [0, 0])).toEqual([0, 100]);
  });
  it('tỷ trọng bộ phận: theo % nhập, theo giá trị, theo số lượng', () => {
    expect(partShares([part(1, 0, 70), part(2, 0, 30)])).toEqual([0.7, 0.3]);
    expect(partShares([part(2, 30), part(1, 40)])).toEqual([0.6, 0.4]);
    expect(partShares([part(3, 0), part(1, 0)])).toEqual([0.75, 0.25]);
    expect(partShares([part(1, 0, 70), part(2, 0)])).toContain('mọi dòng');
    expect(partShares([part(1, 0, 70), part(2, 0, 20)])).toContain('100%');
    expect(partCost(1000, 0.3, 2)).toBe(150);
  });
  it('chỉ ghi sổ phần chuyển giữa hai TK kho', () => {
    expect(assemblyLines([{ account: '156', value: 500 }], [{ account: '156', value: 500 }])).toEqual([]);
    expect(assemblyLines([{ account: '155', value: 500 }], [{ account: '156', value: 300 }, { account: '155', value: 200 }])).toEqual([{ accountCode: '155', debit: 300 }, { accountCode: '156', credit: 300 }]);
  });
});
