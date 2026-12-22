import { InvoiceOrder } from '../sales/invoice.rules.js';
import { LineCuts, keptSlices, netInvoice } from './net-invoice.js';

const order: InvoiceOrder = {
  lines: [
    { id: 'a', productId: 'A', unit: 'Cái', quantity: 10, unitPrice: 100_000, discountRate: null, discountAmount: 0, vatRate: 10, receivedQuantity: 10, ratioToBase: 1 },
    { id: 'b', productId: 'B', unit: 'Cái', quantity: 2, unitPrice: 50_000, discountRate: null, discountAmount: 0, vatRate: 8, receivedQuantity: 2, ratioToBase: 1 },
  ] as InvoiceOrder['lines'],
  discountAmount: 0, deliveries: [],
};
const slices = [{ index: 0, before: 0, quantity: 10 }, { index: 1, before: 0, quantity: 2 }];
const cuts = (over: Partial<LineCuts> = {}): LineCuts => ({ returned: new Map(), allowed: new Map(), ...over });
const name = (id: string) => id;

describe('Hoá đơn sau trả hàng, giảm giá', () => {
  it('trả một phần: số lượng và tiền còn lại', () => {
    const d = netInvoice(order, slices, name, cuts({ returned: new Map([['a', { quantity: 4, amount: 440_000 }]]) }));
    expect(d.rows.map((r) => [r.name, r.quantity, r.amount])).toEqual([['A', 6, 600_000], ['B', 2, 100_000]]);
    expect([d.taxable, d.vat, d.total]).toEqual([700_000, 68_000, 768_000]);
  });

  it('trả hết một dòng thì bỏ dòng đó; trả hết cả đơn thì không còn dòng nào', () => {
    const one = new Map([['a', { quantity: 10, amount: 1_100_000 }]]);
    expect(netInvoice(order, slices, name, cuts({ returned: one })).total).toBe(108_000);
    expect(keptSlices(order, slices, cuts({ returned: new Map([...one, ['b', { quantity: 2, amount: 108_000 }]]) }))).toEqual([]);
  });

  it('giảm giá thành dòng chiết khấu của đúng thuế suất', () => {
    const d = netInvoice(order, slices, name, cuts({ allowed: new Map([['a', { taxable: 300_000, total: 330_000 }]]) }));
    expect(d.rows.at(-1)).toMatchObject({ kind: 'discount', amount: -300_000, vatRate: 10 });
    expect(d.groups.find((g) => g.vatRate === 10)).toMatchObject({ taxable: 700_000, vat: 70_000 });
    expect(d.total).toBe(1_208_000 - 330_000);
  });

  it('giảm giá rồi trả một phần: tổng bằng đúng số còn trên công nợ', () => {
    // Giảm 330.000 rồi trả 5 cái theo giá đã giảm (770.000 / 2 = 385.000).
    const d = netInvoice(order, slices, name, cuts({ allowed: new Map([['a', { taxable: 300_000, total: 330_000 }]]), returned: new Map([['a', { quantity: 5, amount: 385_000 }]]) }));
    expect(d.total).toBe(1_208_000 - 330_000 - 385_000);
    expect(d.rows.reduce((s, r) => s + r.amount, 0)).toBe(d.taxable);
    expect(d.groups.reduce((s, g) => s + g.taxable + g.vat, 0)).toBe(d.total);
  });
});
