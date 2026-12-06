import { PriceListItem, Product, SalesOrderLine } from '../../core/models/domain.models';
import { orderTotals, priceFor } from '../sales-orders/sales-order.rules';

/** Một dòng trong giỏ quầy: ĐVT chính khi unitName = ''. */
export interface CartLine {
  key: string;
  productId: string;
  unitName: string;
  quantity: number;
  unitPrice: number;
  discountAmount: number;
  vatRate: number;
}

/** Dòng mới cho mặt hàng vừa chọn: giá lẻ (hoặc bảng giá của khách lẻ) theo ĐVT chính, thuế suất của mặt hàng. */
export function cartLine(p: Product, list: PriceListItem[], key: string): CartLine {
  return { key, productId: p.id, unitName: '', quantity: 1, unitPrice: priceFor(p, 'LE', '', list), discountAmount: 0, vatRate: p.vatRate ?? 0 };
}

/** Chọn lại một mặt hàng đã có trong giỏ (cùng ĐVT chính) thì cộng số lượng, không thêm dòng. */
export function addToCart(cart: CartLine[], p: Product, list: PriceListItem[], key: string): CartLine[] {
  const i = cart.findIndex((l) => l.productId === p.id && l.unitName === '');
  if (i < 0) return [...cart, cartLine(p, list, key)];
  return cart.map((l, k) => (k === i ? { ...l, quantity: l.quantity + 1 } : l));
}

const asOrderLine = (l: CartLine): SalesOrderLine =>
  ({ id: l.key, productId: l.productId, unit: '', quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: 0, discountAmount: l.discountAmount, vatRate: l.vatRate });

/** Tiền hàng, chiết khấu, thuế và tổng phải thu — cùng cách tính với đơn bán (và máy chủ). */
export function cartTotals(cart: CartLine[], orderDiscount: number) {
  const t = orderTotals(cart.map(asOrderLine), orderDiscount);
  const discount = t.lines.reduce((s, c) => s + c.lineDiscount + c.orderDiscount, 0);
  return { goods: t.goods, discount, vat: t.vat, total: t.total, lines: t.lines };
}

/** Khách đưa so với phải thu: tiền thừa trả lại (≥ 0) hoặc còn thiếu (> 0). Chưa nhập khách đưa thì coi như đưa vừa đủ. */
export function change(tendered: number | null, total: number): { back: number; short: number } {
  if (tendered == null) return { back: 0, short: 0 };
  return { back: Math.max(0, tendered - total), short: Math.max(0, total - tendered) };
}

/** Điều đầu tiên còn thiếu để thanh toán, hoặc null khi đã đủ. */
export function payIssue(o: { cart: CartLine[]; warehouseId: string; accountId: string; tendered: number | null; total: number }): string | null {
  if (!o.cart.length) return 'Chọn hàng để bắt đầu bán';
  const bad = o.cart.findIndex((l) => !(l.quantity > 0));
  if (bad >= 0) return `Dòng ${bad + 1}: số lượng phải lớn hơn 0`;
  if (!o.warehouseId) return 'Chọn kho bán';
  if (!o.accountId) return 'Chọn quỹ nhận tiền';
  if (change(o.tendered, o.total).short > 0) return 'Khách đưa chưa đủ tiền';
  return null;
}
