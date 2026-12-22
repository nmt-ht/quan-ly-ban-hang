import { describe, expect, it } from 'vitest';
import { outstanding, settle } from './advance.rules.js';

describe('Tạm ứng: số còn phải quyết toán', () => {
  it('chi ít hơn: hoàn lại phần thừa, một phần hoặc tất cả', () => {
    expect(settle(1_000_000, 700_000, 300_000)).toEqual({ spent: 700_000, refund: 300_000, topUp: 0 });
    expect(settle(1_000_000, 700_000, 0)).toEqual({ spent: 700_000, refund: 0, topUp: 0 });
    expect(settle(1_000_000, 0, 1_000_000)).toEqual({ spent: 0, refund: 1_000_000, topUp: 0 });
    expect(settle(1_000_000, 700_000, 300_001)).toContain('vượt');
  });
  it('chi nhiều hơn: chi thêm đúng phần vượt, không nhận tiền hoàn', () => {
    expect(settle(1_000_000, 1_250_000, 0)).toEqual({ spent: 1_250_000, refund: 0, topUp: 250_000 });
    expect(settle(1_000_000, 1_250_000, 1)).toContain('không còn tiền');
    expect(settle(0, 0, 0)).toContain('Nhập');
  });
  it('nhiều lần quyết toán', () => {
    expect(outstanding(1_000_000, [{ spent: 400_000, refund: 0, topUp: 0 }, { spent: 800_000, refund: 0, topUp: 200_000 }])).toBe(0);
    expect(outstanding(1_000_000, [{ spent: 400_000, refund: 100_000, topUp: 0 }])).toBe(500_000);
  });
});
