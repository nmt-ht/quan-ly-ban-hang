// Hoá đơn lập SAU khi khách đã trả hàng hoặc được giảm giá (hoá đơn gộp bán lẻ cuối ngày): chỉ ghi phần khách thực mua. Phần thuần,
// không chạm cơ sở dữ liệu (net-invoice.spec.ts).
import { InvoiceData, InvoiceOrder, LineSlice, invoiceData, sliceCalc } from '../sales/invoice.rules.js';

/** Phần đã trả (số lượng, tiền gồm thuế) và phần đã giảm giá (chưa thuế, gồm thuế) của từng dòng đơn, theo id dòng. */
export interface LineCuts {
  returned: Map<string, { quantity: number; amount: number }>;
  allowed: Map<string, { taxable: number; total: number }>;
}

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** Các dòng còn lại sau khi trừ hàng trả. Rỗng = khách đã trả hết, không còn gì để lập hoá đơn. */
export function keptSlices(o: InvoiceOrder, slices: LineSlice[], cuts: LineCuts): LineSlice[] {
  return slices.flatMap((s) => {
    const quantity = round4(s.quantity - (cuts.returned.get(o.lines[s.index].id ?? '')?.quantity ?? 0));
    return quantity > 0 ? [{ ...s, quantity }] : [];
  });
}

/**
 * Hoá đơn của phần khách giữ lại: số lượng trừ hàng trả, giảm giá cộng vào dòng chiết khấu của đúng thuế suất. Dòng có giảm giá thì
 * tiền bằng đúng số còn trên công nợ (đã giao − đã trả − giảm giá).
 */
export function netInvoice(o: InvoiceOrder, slices: LineSlice[], productName: (id: string) => string, cuts: LineCuts): InvoiceData {
  const kept = keptSlices(o, slices, cuts);
  const data = invoiceData(o, kept, productName);
  for (const s of kept) {
    const line = o.lines[s.index];
    const cut = cuts.allowed.get(line.id ?? '');
    if (!cut || cut.total <= 0) continue;
    const rate = line.vatRate ?? 0;
    const back = cuts.returned.get(line.id ?? '')?.amount ?? 0;
    const [gave] = sliceCalc(o, [slices.find((x) => x.index === s.index)!]);
    const [now] = sliceCalc(o, [s]);
    const total = Math.max(0, gave.total - cut.total - back);
    const taxable = Math.min(total, Math.max(0, gave.taxable - cut.taxable - Math.round(back / (1 + rate / 100))));
    const less = now.taxable - taxable;
    const lessVat = now.vat - (total - taxable);
    const group = data.groups.find((g) => g.vatRate === rate)!;
    group.taxable -= less;
    group.vat -= lessVat;
    data.taxable -= less;
    data.vat -= lessVat;
    data.total -= less + lessVat;
    const row = data.rows.find((x) => x.kind === 'discount' && x.vatRate === rate);
    if (row) row.amount -= less;
    else if (less) data.rows.push({ no: 0, lineId: null, name: data.groups.length > 1 ? `Chiết khấu thương mại (hàng thuế suất ${rate}%)` : 'Chiết khấu thương mại', unit: '', quantity: null, unitPrice: null, amount: -less, vatRate: rate, kind: 'discount' });
  }
  data.rows.forEach((x, i) => (x.no = i + 1));
  return data;
}
