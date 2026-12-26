import { cashLimit, overCashLimit } from './vat-cash.rules.js';

const row = (total: number, cash: number, date = '2026-03-05', supplierId = 'A') => ({ supplierId, date, total, cash });

describe('Hoá đơn mua trả tiền mặt', () => {
  it('mức 5 triệu từ 01/07/2025, trước đó 20 triệu', () => {
    expect([cashLimit('2025-06-30'), cashLimit('2025-07-01')]).toEqual([20_000_000, 5_000_000]);
  });

  it('chỉ báo khi vừa có trả tiền mặt vừa từ mức quy định trở lên', () => {
    expect(overCashLimit([row(5_000_000, 1)])).toEqual([true]);
    expect(overCashLimit([row(4_999_999, 4_999_999)])).toEqual([false]);
    expect(overCashLimit([row(9_000_000, 0)])).toEqual([false]);
    expect(overCashLimit([row(9_000_000, 9_000_000, '2025-06-30')])).toEqual([false]);
  });

  it('cộng các hoá đơn cùng người bán, cùng ngày', () => {
    const rows = [row(3_000_000, 3_000_000), row(2_000_000, 0), row(3_000_000, 3_000_000, '2026-03-06'), row(3_000_000, 3_000_000, '2026-03-05', 'B')];
    expect(overCashLimit(rows)).toEqual([true, false, false, false]);
  });
});
