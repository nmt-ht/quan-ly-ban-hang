import { describe, expect, it } from 'vitest';
import { differenceEntry, issueValue, roundFx, settleDocs } from './fx.rules.js';

describe('ngoại tệ', () => {
  it('làm tròn theo loại tiền', () => {
    expect([roundFx(10.005, 'USD'), roundFx(10.4, 'JPY')]).toEqual([10.01, 10]);
  });
  it('xuất quỹ theo tỷ giá bình quân, chi hết thì quỹ về 0', () => {
    expect(issueValue(100, { fx: 300, vnd: 7_600_000 })).toBe(2_533_333);
    expect(issueValue(300, { fx: 300, vnd: 7_600_001 })).toBe(7_600_001);
    expect(issueValue(1, { fx: 0, vnd: 0 })).toBe(0);
  });
  const doc = (ref: string, fxOpen: number, bookRate: number) => ({ ref, fxOpen, bookRate, vndOpen: Math.round(fxOpen * bookRate) });
  it('thanh toán một phần và hết: chênh lệch so với tỷ giá ghi sổ', () => {
    expect(settleDocs(12_750_000, 500, [{ doc: doc('A', 1000, 25_000), fxAmount: 500 }])).toEqual([{ ref: 'A', fxAmount: 500, paid: 12_750_000, booked: 12_500_000, difference: 250_000 }]);
    expect(settleDocs(24_500_000, 1000, [{ doc: doc('A', 1000, 25_000), fxAmount: 1000 }])[0].difference).toBe(-500_000);
  });
  it('nhiều đơn và phần trả trước: tiền chia đủ, phần trả trước không có chênh lệch', () => {
    const r = settleDocs(7_650_000, 300, [{ doc: doc('A', 100, 25_000), fxAmount: 100 }, { doc: doc('B', 100, 25_500), fxAmount: 100 }]);
    expect(r.map((x) => [x.paid, x.difference])).toEqual([[2_550_000, 50_000], [2_550_000, 0]]);
  });
  it('bút toán: tăng phải thu là lãi, tăng phải trả là lỗ', () => {
    expect(differenceEntry('KHACH_HANG', 5, false)).toEqual({ debit: '131', credit: '515', amount: 5 });
    expect(differenceEntry('KHACH_HANG', -5, false)).toEqual({ debit: '635', credit: '131', amount: 5 });
    expect(differenceEntry('NHA_CUNG_CAP', 5, false)).toEqual({ debit: '635', credit: '331', amount: 5 });
    expect(differenceEntry('NHA_CUNG_CAP', -5, true)).toEqual({ debit: '331', credit: '413', amount: 5 });
  });
});
