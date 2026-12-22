import { StockMove, counterAccountOf, stockBook } from './stock-book.rules.js';

const move = (over: Partial<StockMove>): StockMove => ({ date: '2026-01-05', at: 1, code: 'NK1', link: null, description: '', counterAccount: '', quantity: 0, value: 0, ...over });

describe('Sổ chi tiết vật tư', () => {
  it('luỹ kế số lượng và giá trị theo ngày, rồi theo thứ tự ghi', () => {
    const b = stockBook({ quantity: 10, value: 1_000_000 }, [
      move({ date: '2026-01-07', code: 'XK1', quantity: -4, value: -440_000 }),
      move({ at: 2, code: 'HM1', value: 100_000 }), // chi phí mua hàng: chỉ đổi giá trị
      move({ at: 1, quantity: 5, value: 550_000 }),
    ]);
    expect(b.rows.map((r) => [r.code, r.balanceQuantity, r.balanceValue])).toEqual([['NK1', 15, 1_550_000], ['HM1', 15, 1_650_000], ['XK1', 11, 1_210_000]]);
    expect(b.rows.map((r) => r.unitCost)).toEqual([110_000, null, 110_000]);
    expect(b.sum).toEqual({ openingQuantity: 10, openingValue: 1_000_000, inQuantity: 5, inValue: 650_000, outQuantity: 4, outValue: 440_000, closingQuantity: 11, closingValue: 1_210_000 });
  });

  it('không có phát sinh: cuối kỳ bằng đầu kỳ', () => {
    expect(stockBook({ quantity: 3, value: 30 }, []).sum).toMatchObject({ closingQuantity: 3, closingValue: 30, inValue: 0, outValue: 0 });
  });

  it('TK đối ứng theo chứng từ gốc', () => {
    const v = { type: 'XUAT', purchase: false, sale: false, production: false };
    expect([counterAccountOf({ ...v, sale: true }), counterAccountOf({ ...v, purchase: true }), counterAccountOf({ ...v, production: true }), counterAccountOf(v)]).toEqual(['632', '331', '154', '']);
  });
});
