import { returnValue } from './returns.rules.js';

const line = { taxable: 10_000_000, total: 11_000_000, ordered: 10, received: 10, returned: { quantity: 0, amount: 0 }, allowed: { taxable: 0, total: 0 }, vatRate: 10, quantity: 10 };

describe('returnValue', () => {
  it('không có giảm giá: theo giá trên đơn', () => {
    expect(returnValue(line)).toEqual({ taxable: 10_000_000, total: 11_000_000 });
    expect(returnValue({ ...line, quantity: 3 })).toEqual({ taxable: 3_000_000, total: 3_300_000 });
  });

  it('đã giảm giá rồi trả hết: chỉ trừ phần còn lại của dòng', () => {
    expect(returnValue({ ...line, allowed: { taxable: 3_000_000, total: 3_300_000 } })).toEqual({ taxable: 7_000_000, total: 7_700_000 });
  });

  it('trả nhiều lần sau giảm giá: tổng các lần đúng bằng phần còn lại', () => {
    const allowed = { taxable: 3_000_000, total: 3_300_000 };
    const first = returnValue({ ...line, allowed, quantity: 3 });
    const rest = returnValue({ ...line, allowed, returned: { quantity: 3, amount: first.total }, quantity: 7 });
    expect(first.total + rest.total).toBe(7_700_000);
    expect(first.taxable + rest.taxable).toBe(7_000_000);
  });

  it('giảm giá sau khi đã trả một phần; giảm hết 100% thì trả hàng không còn tiền', () => {
    expect(returnValue({ ...line, returned: { quantity: 5, amount: 5_500_000 }, allowed: { taxable: 1_000_000, total: 1_100_000 }, quantity: 5 })).toEqual({ taxable: 4_000_000, total: 4_400_000 });
    expect(returnValue({ ...line, allowed: { taxable: 10_000_000, total: 11_000_000 } })).toEqual({ taxable: 0, total: 0 });
  });

  it('không hàng, không tiền', () => {
    expect(returnValue({ ...line, ordered: 0 })).toEqual({ taxable: 0, total: 0 });
    expect(returnValue({ ...line, quantity: 0 })).toEqual({ taxable: 0, total: 0 });
  });
});
