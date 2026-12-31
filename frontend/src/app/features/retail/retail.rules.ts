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

/** Mặt hàng của mã vừa quét: mã vạch trước, rồi mã hàng, rồi mã đối chiếu; phải khớp cả mã, không tìm gần đúng. */
export function findScanned(products: readonly Product[], scanned: string): Product | undefined {
  const code = scanned.trim().toLowerCase();
  if (!code) return undefined;
  const by = (pick: (p: Product) => string | null | undefined) => products.find((p) => pick(p)?.trim().toLowerCase() === code);
  return by((p) => p.barcode) ?? by((p) => p.code) ?? by((p) => p.crossRefCode);
}

/** Số cần xuất của một mặt hàng trong cả giỏ, quy về ĐVT chính: mỗi dòng theo tỷ lệ của ĐVT ghi trên chính dòng đó. */
export function neededInBase(cart: CartLine[], p: Product): number {
  const ratio = (unit: string) => (unit ? p.unitConversions.find((u) => u.unitName === unit)?.ratioToBaseUnit ?? 1 : 1);
  return cart.filter((l) => l.productId === p.id).reduce((s, l) => s + l.quantity * ratio(l.unitName), 0);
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

export interface Payment {
  accountId: string;
  amount: number;
}

/** Tiền vào từng quỹ: phần trả bằng cách thứ hai vào quỹ thứ hai, phần còn lại vào quỹ chính. */
export function paymentsOf(accountId: string, second: Payment | null, total: number): Payment[] {
  if (!second?.amount) return [{ accountId, amount: total }];
  return [{ accountId, amount: total - second.amount }, second];
}

export interface ReceiptLine {
  name: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  amount: number;
}

/** What the till paper shows: a phiếu tạm tính (no code yet) or the phiếu bán lẻ of a sale just paid. */
export interface RetailReceipt {
  code?: string;
  date: string;
  lines: ReceiptLine[];
  goods: number;
  discount: number;
  vat: number;
  total: number;
  /** Tiền vào từng quỹ, theo tên quỹ. */
  payments: { name: string; amount: number }[];
  /** Tiền mặt: what the customer handed over; null for a transfer or when nobody typed it. */
  tendered: number | null;
  back: number;
  note: string;
  /** Người mua lấy hoá đơn ("Công ty A · MST …"), or ''. */
  buyer: string;
}

export function receiptOf(o: {
  cart: CartLine[];
  orderDiscount: number;
  describe: (l: CartLine) => { name: string; unit: string };
  payments: { name: string; amount: number }[];
  /** Phần phải trả bằng tiền mặt, để tính tiền thừa. */
  cashDue: number;
  tendered: number | null;
  note: string;
  date: string;
  code?: string;
  buyer?: string;
}): RetailReceipt {
  const t = cartTotals(o.cart, o.orderDiscount);
  const lines = o.cart.map((l, i) => ({
    ...o.describe(l), quantity: l.quantity, unitPrice: l.unitPrice, discount: t.lines[i].lineDiscount, amount: t.lines[i].gross - t.lines[i].lineDiscount,
  }));
  return {
    code: o.code, date: o.date, lines, goods: t.goods, discount: t.discount, vat: t.vat, total: t.total,
    payments: o.payments, tendered: o.tendered, back: change(o.tendered, o.cashDue).back, note: o.note.trim(),
    buyer: o.buyer ?? '',
  };
}

/** Nội dung chuyển khoản gợi ý cho mã VietQR ở quầy, khi đơn chưa có số: "BL" + ngày giờ, đủ để đối chiếu sao kê. */
export function retailTransferNote(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `BL ${p(now.getDate())}${p(now.getMonth() + 1)} ${p(now.getHours())}${p(now.getMinutes())}`;
}

/** Điều đầu tiên còn thiếu để thanh toán, hoặc null khi đã đủ. */
export function payIssue(o: {
  cart: CartLine[]; warehouseId: string; accountId: string; second: Payment | null; tendered: number | null; cashDue: number; total: number;
}): string | null {
  if (!o.cart.length) return 'Chọn hàng để bắt đầu bán';
  const bad = o.cart.findIndex((l) => !(l.quantity > 0));
  if (bad >= 0) return `Dòng ${bad + 1}: số lượng phải lớn hơn 0`;
  if (!o.warehouseId) return 'Chọn kho bán';
  if (!o.accountId) return 'Chọn quỹ nhận tiền';
  if (o.second) {
    if (!o.second.accountId) return 'Chọn quỹ cho phần trả thêm';
    if (o.second.accountId === o.accountId) return 'Hai cách trả phải vào hai quỹ khác nhau';
    if (!(o.second.amount > 0)) return 'Nhập số tiền trả bằng cách thứ hai';
    if (o.second.amount >= o.total) return 'Phần trả bằng cách thứ hai phải nhỏ hơn tổng tiền';
  }
  if (change(o.tendered, o.cashDue).short > 0) return 'Khách đưa chưa đủ tiền';
  return null;
}
