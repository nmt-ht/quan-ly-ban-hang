// Giá trị của hàng bán trả lại. Phần thuần, không chạm cơ sở dữ liệu (returns.rules.spec.ts).

export interface ReturnValueInput {
  /** Thành tiền chưa thuế và gồm thuế của cả dòng (sau chiết khấu), theo số lượng đặt. */
  taxable: number;
  total: number;
  ordered: number;
  received: number;
  /** Các phiếu trả còn hiệu lực trước đó của dòng: số lượng và số tiền gồm thuế. */
  returned: { quantity: number; amount: number };
  /** Các phiếu giảm giá còn hiệu lực của dòng: chưa thuế và gồm thuế. */
  allowed: { taxable: number; total: number };
  vatRate: number;
  /** Số lượng trả lần này. */
  quantity: number;
}

/**
 * Tiền trả lại của một dòng: theo giá trên đơn. Dòng đã được giảm giá thì theo giá trị CÒN LẠI của hàng khách đang giữ (đã nhận −
 * giảm giá − các lần trả trước), chia theo số lượng, nên trả hết hàng không bao giờ trừ quá số khách còn phải trả cho dòng đó.
 */
export function returnValue(i: ReturnValueInput): { taxable: number; total: number } {
  if (!(i.ordered > 0) || !(i.quantity > 0)) return { taxable: 0, total: 0 };
  if (i.allowed.total <= 0) {
    return { taxable: Math.round((i.taxable * i.quantity) / i.ordered), total: Math.round((i.total * i.quantity) / i.ordered) };
  }
  const held = i.received - i.returned.quantity;
  if (held <= 0) return { taxable: 0, total: 0 };
  const share = Math.min(1, i.quantity / held);
  const left = (line: number, allowed: number, back: number) => Math.max(0, Math.round((line * i.received) / i.ordered) - allowed - back);
  const total = Math.round(left(i.total, i.allowed.total, i.returned.amount) * share);
  const taxable = Math.round(left(i.taxable, i.allowed.taxable, Math.round(i.returned.amount / (1 + i.vatRate / 100))) * share);
  return { taxable: Math.min(taxable, total), total };
}
