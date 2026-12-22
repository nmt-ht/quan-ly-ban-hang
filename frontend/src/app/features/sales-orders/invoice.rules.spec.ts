import { SalesOrder } from '../../core/models/domain.models';
import { invoiceSources, sourceInvoice } from './invoice.rules';

const order = (amount: number, quantity = 1): SalesOrder => ({
  id: 'o1', code: 'DH1', orderDate: '2026-12-01', discountAmount: 0, deliveries: [],
  lines: [{ id: 'l1', productId: 'p1', unit: 'Cái', quantity: 2, unitPrice: 500_000, lineTotal: 1_000_000, vatRate: 10, receivedQuantity: 2 }],
  returns: [{ id: 'r1', code: 'TH1', date: '2026-12-02', reason: 'Lỗi', amount, isCancelled: false, lines: [{ orderLineId: 'l1', quantity, amount }] }],
}) as unknown as SalesOrder;
const adjusting = (o: SalesOrder, rate?: number) => sourceInvoice(o, invoiceSources(o).find((s) => s.adjust)!, () => 'Hàng', rate);

describe('hoá đơn điều chỉnh giảm cho hàng trả', () => {
  it('dòng không giảm giá: theo giá trên đơn, không có dòng chiết khấu', () => {
    const d = adjusting(order(550_000));
    expect(d).toMatchObject({ taxable: -500_000, vat: -50_000, total: -550_000 });
    expect(d.rows.map((r) => [r.kind, r.amount])).toEqual([['goods', -500_000]]);
  });

  it('dòng đã giảm giá: tổng bằng số tiền phiếu trả, phần chênh ở dòng chiết khấu', () => {
    const d = adjusting(order(550_000, 2));
    expect(d).toMatchObject({ taxable: -500_000, vat: -50_000, total: -550_000, groups: [{ vatRate: 10, taxable: -500_000, vat: -50_000 }] });
    expect(d.rows.map((r) => [r.kind, r.amount])).toEqual([['goods', -1_000_000], ['discount', 500_000]]);
  });

  it('đơn ngoại tệ: quy đổi VND vẫn bằng số tiền phiếu trả', () => {
    expect(adjusting(order(550_000, 2), 25_000)).toMatchObject({ taxable: -20, vat: -2, total: -22, vndTotal: -550_000 });
  });
});
