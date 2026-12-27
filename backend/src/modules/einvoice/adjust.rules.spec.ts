import { describe, expect, it } from 'vitest';
import { adjustData, needsAdjust, returnTaxable } from './adjust.rules.js';

describe('Hoá đơn điều chỉnh', () => {
  it('trả hàng: số lượng, tiền hàng và thuế âm, tổng bằng số đã giảm công nợ', () => {
    const d = adjustData([
      { name: 'Khung', unit: 'Cái', quantity: 3, taxable: 300_000, vat: 30_000, vatRate: 10 },
      { name: 'Quà tặng', unit: 'Cái', quantity: 1, taxable: 0, vat: 0, vatRate: 0 },
    ]);
    expect(d).toMatchObject({ taxable: -300_000, vat: -30_000, total: -330_000 });
    expect(d.lines).toEqual([{ no: 1, nature: 1, name: 'Khung', unit: 'Cái', quantity: -3, unitPrice: 100_000, amount: -300_000, vat: '10' }]);
  });

  it('giảm giá: chỉ có tiền, không có số lượng và đơn giá', () => {
    expect(adjustData([{ name: 'Giảm giá: Khung', unit: 'Cái', quantity: null, taxable: 50_000, vat: 4_000, vatRate: 8 }]).lines[0])
      .toMatchObject({ unit: '', quantity: null, unitPrice: null, amount: -50_000, vat: '8' });
  });

  it('phần chưa thuế: dùng số đã lưu, phiếu cũ thì tách từ số gồm thuế', () => {
    expect(returnTaxable(110_000, 10, 99_999)).toBe(99_999);
    expect(returnTaxable(110_000, 10, null)).toBe(100_000);
  });

  it('chưa có hoá đơn thì không cần; đơn bán lẻ đã trừ hàng trả trước khi lập hoá đơn thì không điều chỉnh lần nữa', () => {
    const at = (h: number) => new Date(Date.UTC(2026, 0, 1, h));
    expect(needsAdjust({ createdAt: at(5) }, [], false)).toBe(false);
    expect(needsAdjust({ createdAt: at(5) }, [at(9)], false)).toBe(true); // đơn thường: hoá đơn ghi đủ rồi điều chỉnh
    expect(needsAdjust({ createdAt: at(5) }, [at(9)], true)).toBe(false);
    expect(needsAdjust({ createdAt: at(10) }, [at(9)], true)).toBe(true);
  });
});
