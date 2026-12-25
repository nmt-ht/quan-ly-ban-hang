import { describe, expect, it } from 'vitest';
import { spread, weightOf } from './cost-allocation.rules.js';

describe('phân bổ chi phí sản xuất chung', () => {
  it('chia theo trọng số, tổng luôn bằng số phân bổ', () => {
    expect(spread(1_000_000, [3, 1])).toEqual([750_000, 250_000]);
    expect(spread(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(spread(1_000_001, [7, 11, 13]).reduce((a, b) => a + b, 0)).toBe(1_000_001);
  });
  it('không có trọng số hoặc không có tiền thì không chia', () => {
    expect(spread(100, [0, 0])).toEqual([0, 0]);
    expect(spread(0, [1, 2])).toEqual([0, 0]);
  });
  it('trọng số theo từng tiêu thức', () => {
    const o = { id: 'a', material: 500, directLabor: 40, quantity: 10, coefficient: 1.5 };
    expect((['VAT_TU', 'NHAN_CONG', 'SAN_LUONG', 'HE_SO'] as const).map((c) => weightOf(c, o))).toEqual([500, 40, 10, 15]);
  });
});
