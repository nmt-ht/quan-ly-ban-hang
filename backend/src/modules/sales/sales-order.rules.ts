// Business rules for Đơn hàng bán — the same as the frontend's features/sales-orders/sales-order.rules.ts.
// Chiết khấu & thuế (MISA): thành tiền = SL × đơn giá; trừ chiết khấu dòng; chiết khấu cả đơn chia
// theo tỷ lệ giá trị từng dòng sau CK; thuế GTGT tính trên phần còn lại của từng dòng. VND, whole đồng.
import { CustomerType, ProductType, SaleType, SalesOrderStatus } from '@prisma/client';

export const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export interface SaleLine {
  productId: string;
  quantity: number;
  unitPrice: number;
  discountRate?: number | null;
  discountAmount?: number | null; // when absent, taken from discountRate
  vatRate: number;
  receivedQuantity: number;
  ratioToBase: number;
}

const gross = (l: SaleLine) => Math.round(l.quantity * l.unitPrice);
export const lineDiscount = (l: SaleLine) =>
  Math.min(gross(l), Math.max(0, l.discountAmount ?? Math.round((gross(l) * (l.discountRate ?? 0)) / 100)));
export const lineGross = gross;
export const lineRemaining = (l: SaleLine) => Math.max(0, round4(l.quantity - l.receivedQuantity));

export function orderTotals(lines: SaleLine[], orderDiscount: number) {
  const nets = lines.map((l) => gross(l) - lineDiscount(l));
  const netSum = nets.reduce((s, n) => s + n, 0);
  const disc = Math.min(Math.max(0, orderDiscount || 0), netSum);
  let given = 0;
  const calc = lines.map((l, i) => {
    // Last line with value takes the rounding remainder so shares add up exactly.
    const isLast = nets.slice(i + 1).every((n) => n === 0);
    const share = netSum === 0 ? 0 : isLast ? disc - given : Math.round((disc * nets[i]) / netSum);
    given += share;
    const taxable = nets[i] - share;
    const vat = Math.round((taxable * l.vatRate) / 100);
    return { gross: gross(l), lineDiscount: lineDiscount(l), orderDiscount: share, taxable, vat, total: taxable + vat };
  });
  return {
    goods: calc.reduce((s, c) => s + c.gross, 0),
    vat: calc.reduce((s, c) => s + c.vat, 0),
    total: calc.reduce((s, c) => s + c.total, 0),
    lines: calc,
  };
}

/** Giá trị khách thực nhận (= công nợ phải thu): phần phải thu của mỗi dòng theo tỷ lệ đã giao. */
export function receivedValueOf(lines: SaleLine[], orderDiscount: number): number {
  const t = orderTotals(lines, orderDiscount);
  return lines.reduce((s, l, i) => (l.quantity > 0 ? s + Math.round((t.lines[i].total * l.receivedQuantity) / l.quantity) : s), 0);
}

/**
 * Giá bán tối thiểu (giá sàn, as MISA): the đơn giá thực thu of a dòng — after its chiết khấu and its share of the chiết
 * khấu cả đơn, before thuế — may not be below the mặt hàng's giá tối thiểu (ĐVT chính × tỷ lệ quy đổi). Hàng tặng are
 * left out. Answers each dòng below it, with its giá sàn and its đơn giá thực thu.
 */
export function belowMinPrice(
  lines: (SaleLine & { isGift?: boolean })[], orderDiscount: number, minPriceOf: (productId: string) => number,
): { index: number; floor: number; net: number }[] {
  const t = orderTotals(lines, orderDiscount);
  return lines.flatMap((l, index) => {
    const min = minPriceOf(l.productId);
    if (!(min > 0) || l.isGift || !(l.quantity > 0)) return [];
    const floor = Math.round(min * l.ratioToBase);
    const net = Math.round(t.lines[index].taxable / l.quantity);
    return net < floor ? [{ index, floor, net }] : [];
  });
}

export interface PriceSource {
  type: ProductType;
  retailPrice: number;
  wholesalePrice: number;
  dropshipPrice: number;
  unitConversions: { unitName: string; ratioToBaseUnit: number; price: number; wholesalePrice: number | null; dropshipPrice: number | null }[];
}

/** A price from the customer's bảng giá (Pha 1.6); unitName "" = ĐVT chính. */
export interface ListPrice {
  productId: string;
  unitName: string;
  price: number;
}

/**
 * Đơn giá theo ĐVT của dòng. Bảng giá riêng của khách đi trước: giá đúng ĐVT, rồi giá ĐVT chính × tỷ lệ quy đổi.
 * Không có trong bảng: giá theo loại khách (đơn vị quy đổi có giá riêng thì dùng giá đó).
 */
export function priceFor(
  p: PriceSource & { id?: string }, type: CustomerType, unitName: string | null | undefined, list: ListPrice[] = [],
): number {
  const uc = unitName ? p.unitConversions.find((u) => u.unitName === unitName) : undefined;
  if (p.id && list.length) {
    const own = list.find((x) => x.productId === p.id && x.unitName === (unitName ?? ''));
    if (own) return own.price;
    const base = list.find((x) => x.productId === p.id && x.unitName === '');
    if (base) return uc ? Math.round(base.price * uc.ratioToBaseUnit) : base.price;
  }
  const base = type === 'SI' ? p.wholesalePrice : type === 'DROPSHIP' ? p.dropshipPrice : p.retailPrice;
  if (!uc) return base;
  const listed = type === 'SI' ? uc.wholesalePrice : type === 'DROPSHIP' ? uc.dropshipPrice : uc.price;
  return listed || Math.round(base * uc.ratioToBaseUnit);
}

export interface LsxState {
  productId: string;
  status: 'NHAP' | 'DANG_SAN_XUAT' | 'HOAN_TAT' | 'HUY';
}

interface OrderState {
  status: SalesOrderStatus;
  lines: SaleLine[];
  receivedValue: number;
  closedDate?: Date | string | null;
}

const activeLsx = (lsx: LsxState[]) => lsx.filter((x) => x.status !== 'HUY');

/**
 * Status from what has happened: giao hàng first, then sản xuất.
 * Chờ sản xuất → Đang sản xuất → Chờ giao hàng → Giao một phần / Hoàn thành; Huỷ is terminal.
 * Đang giao / Trả toàn bộ come from Chuyến giao hàng and are kept until a delivery changes them.
 */
export function deriveStatus(o: OrderState, lsx: LsxState[], isTp: (productId: string) => boolean): SalesOrderStatus {
  if (o.status === 'HUY') return 'HUY';
  const delivered = o.lines.some((l) => l.receivedQuantity > 0);
  if (delivered) return o.lines.every((l) => lineRemaining(l) === 0) ? 'HOAN_THANH' : 'GIAO_MOT_PHAN';
  if (o.status === 'DANG_GIAO' || o.status === 'TRA_TOAN_BO') return o.status;
  const tpLines = o.lines.filter((l) => isTp(l.productId));
  if (!tpLines.length) return 'CHO_GIAO_HANG';
  const active = activeLsx(lsx);
  const covered = tpLines.every((l) => active.some((x) => x.productId === l.productId));
  if (covered && active.every((x) => x.status === 'HOAN_TAT')) return 'CHO_GIAO_HANG';
  if (active.some((x) => x.status === 'DANG_SAN_XUAT' || x.status === 'HOAN_TAT')) return 'DANG_SAN_XUAT';
  return 'CHO_SAN_XUAT';
}

interface Delivered { receivedValue: number; lines: Pick<SaleLine, 'receivedQuantity'>[] }
const isDelivered = (o: Delivered) => o.lines.some((l) => l.receivedQuantity > 0) || o.receivedValue > 0;

export const canEdit = (o: OrderState, lsx: LsxState[]) =>
  (o.status === 'CHO_SAN_XUAT' || o.status === 'CHO_GIAO_HANG') && !isDelivered(o) &&
  !lsx.some((x) => x.status === 'DANG_SAN_XUAT' || x.status === 'HOAN_TAT');

export const canCancel = (o: OrderState) => o.status !== 'HUY' && !isDelivered(o) && o.status !== 'DANG_GIAO';

export const canDeliver = (o: OrderState) =>
  // Đang giao: hàng đang trên xe — giao qua chốt giao của chuyến.
  (o.status === 'CHO_GIAO_HANG' || o.status === 'GIAO_MOT_PHAN') &&
  !o.closedDate && o.lines.some((l) => lineRemaining(l) > 0);

export const canClose = (o: OrderState) => o.status === 'GIAO_MOT_PHAN' && !o.closedDate;

/** Indexes of thành phẩm lines that have no (non-cancelled) lệnh sản xuất yet. */
export function linesNeedingLsx(o: { status: SalesOrderStatus; receivedValue: number; lines: Pick<SaleLine, 'productId' | 'receivedQuantity'>[] }, lsx: LsxState[], isTp: (productId: string) => boolean): number[] {
  if (o.status === 'HUY' || isDelivered(o)) return [];
  const active = activeLsx(lsx);
  return o.lines.flatMap((l, i) => (isTp(l.productId) && !active.some((x) => x.productId === l.productId) ? [i] : []));
}

export const SALE_TYPE_LABEL: Record<SaleType, string> = { TRONG_NUOC: 'Bán trong nước', XUAT_KHAU: 'Xuất khẩu' };

export interface SaleTypeInput {
  saleType?: SaleType | null;
  currency?: string | null;
  exchangeRate?: number | null;
  lines: { vatRate?: number | null }[];
}

/** Loại tiền as stored: null = VND (đồng tiền hạch toán). */
export const foreignCurrency = (c: string | null | undefined): string | null => {
  const code = (c ?? '').trim().toUpperCase();
  return code && code !== 'VND' ? code : null;
};

/**
 * Loại chứng từ bán hàng (MISA "Bán hàng hoá, dịch vụ trong nước" / "Bán hàng xuất khẩu"):
 * - xuất khẩu: thuế GTGT 0% trên mọi dòng; được thu bằng ngoại tệ, khi đó phải có tỷ giá quy đổi ra VND;
 * - trong nước: thu bằng VND, không ghi ngoại tệ.
 * Answers the first problem, or null.
 */
export function saleTypeIssue(o: SaleTypeInput): string | null {
  const exportSale = o.saleType === 'XUAT_KHAU';
  const currency = foreignCurrency(o.currency);
  if (exportSale) {
    const i = o.lines.findIndex((l) => (l.vatRate ?? 0) !== 0);
    if (i >= 0) return `Dòng ${i + 1}: hàng xuất khẩu chịu thuế GTGT 0%.`;
    if (currency && !((o.exchangeRate ?? 0) > 0)) return `Nhập tỷ giá quy đổi ${currency} ra VND.`;
    if (!currency && o.exchangeRate) return 'Chọn loại tiền cho tỷ giá, hoặc bỏ tỷ giá khi thu bằng VND.';
    return null;
  }
  if (currency || o.exchangeRate) return 'Đơn bán trong nước thu bằng VND — bỏ loại tiền và tỷ giá, hoặc chọn loại Xuất khẩu.';
  return null;
}

export const STATUS_LABEL: Record<SalesOrderStatus, string> = {
  CHO_SAN_XUAT: 'Chờ sản xuất', DANG_SAN_XUAT: 'Đang sản xuất', CHO_GIAO_HANG: 'Chờ giao hàng', DANG_GIAO: 'Đang giao',
  HOAN_THANH: 'Hoàn thành', GIAO_MOT_PHAN: 'Giao một phần', TRA_TOAN_BO: 'Trả toàn bộ', HUY: 'Đã huỷ',
};
