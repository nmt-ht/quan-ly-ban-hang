// Giá xuất kho bình quân cuối kỳ (bình quân gia quyền cả tháng): phần tính thuần, không đụng database (costing.rules.spec.ts).
//
// Mỗi mặt hàng: giá bình quân = (giá trị tồn đầu tháng + giá trị nhập trong tháng) / (số lượng tồn đầu + số lượng nhập). Mọi phiếu xuất của
// tháng lấy giá đó. Thành phẩm nhập từ lệnh sản xuất có giá = (vật tư đã xuất + chi phí khác) / số làm được, mà giá vật tư lại là giá bình
// quân đang tính, nên tính lặp đến khi không còn giá nào đổi (lệnh dùng bán thành phẩm của lệnh khác cũng ra đúng).

const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
export const MAX_PASSES = 100;

/**
 * FIXED: có giá riêng (nhập mua, trả hàng mua, nhập tay có đơn giá, khách trả hàng của tháng trước) — tạo nên giá bình quân.
 * PRODUCED: thành phẩm nhập từ lệnh sản xuất, hàng nhập từ lắp ráp, tháo dỡ: giá suy từ các dòng xuất tương ứng. FLOAT: đi theo giá bình quân (xuất, kiểm kê, khách trả hàng trong tháng).
 */
export type CostMode = 'FIXED' | 'PRODUCED' | 'FLOAT';

export interface CostLine {
  id: string;
  productId: string;
  /** Số lượng theo ĐVT chính: + nhập, − xuất. */
  quantity: number;
  /** Giá trước khi tính: giá bình quân tức thời lúc lưu phiếu. */
  cost: number;
  mode: CostMode;
  /** FIXED: giá phải dùng, khi khác `cost`. */
  fixedCost?: number;
  /** PRODUCED: lệnh sản xuất, hoặc phiếu lắp ráp, tháo dỡ. */
  orderId?: string;
  /** Ngày của phiếu, đơn mua của hàng nhập hoặc trả NCC, các dòng xuất mà hàng khách trả về đã đi: chỉ nhập trước xuất trước cần. */
  day?: string;
  purchaseId?: string;
  issueIds?: string[];
  /** Tháo dỡ: phần (0–1) giá trị của hàng bị tháo mà dòng này nhận; không có = nhận hết. */
  share?: number;
}

export interface CostOrder {
  /** Chi phí của lệnh không nằm trong các phiếu xuất của tháng: nhân công, sản xuất chung, vật tư xuất từ tháng trước. */
  otherCost: number;
  /** Id các dòng xuất vật tư trong tháng. */
  materialIds: string[];
}

export interface CostInput {
  openings: Map<string, { quantity: number; value: number }>;
  lines: CostLine[];
  /** Giá trị cộng thêm vào hàng nhập trong tháng (chi phí mua hàng). */
  extras: { productId: string; value: number }[];
  orders: Map<string, CostOrder>;
  /** Mặt hàng không tính được, kèm lý do; các dòng FLOAT của nó giữ giá cũ. */
  blocked: Map<string, string>;
}

export interface CostResult {
  /** Giá bình quân của các mặt hàng tính được. */
  averages: Map<string, number>;
  /** Giá mới của từng dòng. */
  costs: Map<string, number>;
  skipped: Map<string, string>;
}

export const NO_STOCK = 'Tồn đầu tháng cộng nhập trong tháng không lớn hơn 0';
export const NEGATIVE_VALUE = 'Giá trị tồn đầu tháng cộng nhập trong tháng bị âm';

/** Giá thành phẩm và hàng lắp ráp, tháo dỡ suy từ giá hiện tại của các dòng xuất tương ứng. */
export function producedCosts(input: Pick<CostInput, 'lines' | 'orders'>, lineOf: Map<string, CostLine>, costs: Map<string, number>, set: (id: string, cost: number) => void): void {
  for (const l of input.lines) {
    const o = l.mode === 'PRODUCED' ? input.orders.get(l.orderId ?? '') : undefined;
    if (!o || l.quantity <= 0) continue;
    const material = o.materialIds.reduce((s, id) => s + Math.abs(lineOf.get(id)?.quantity ?? 0) * (costs.get(id) ?? 0), 0);
    set(l.id, r4(((material + o.otherCost) * (l.share ?? 1)) / l.quantity));
  }
}

/** Tính giá bình quân tháng. Ném lỗi khi các lệnh sản xuất dùng lẫn nhau thành vòng không hội tụ. */
export function periodCosts(input: CostInput): CostResult {
  const byProduct = new Map<string, CostLine[]>();
  for (const l of input.lines) byProduct.set(l.productId, [...(byProduct.get(l.productId) ?? []), l]);
  const extra = new Map<string, number>();
  for (const e of input.extras) extra.set(e.productId, (extra.get(e.productId) ?? 0) + e.value);
  const products = new Set([...byProduct.keys(), ...extra.keys()]);
  const lineOf = new Map(input.lines.map((l) => [l.id, l]));
  const costs = new Map(input.lines.map((l) => [l.id, l.mode === 'FIXED' ? r4(l.fixedCost ?? l.cost) : l.cost]));

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let changed = false;
    const set = (id: string, cost: number) => { if (costs.get(id) !== cost) { costs.set(id, cost); changed = true; } };

    producedCosts(input, lineOf, costs, set);

    const averages = new Map<string, number>();
    const skipped = new Map<string, string>();
    for (const productId of products) {
      const lines = byProduct.get(productId) ?? [];
      const priced = lines.filter((l) => l.mode !== 'FLOAT');
      const open = input.openings.get(productId) ?? { quantity: 0, value: 0 };
      const quantity = r4(open.quantity + priced.reduce((s, l) => s + l.quantity, 0));
      const value = open.value + priced.reduce((s, l) => s + l.quantity * costs.get(l.id)!, 0) + (extra.get(productId) ?? 0);
      const reason = input.blocked.get(productId) ?? (quantity <= 0 ? NO_STOCK : value < -0.5 ? NEGATIVE_VALUE : null);
      const average = reason ? null : r4(Math.max(0, value) / quantity);
      if (average === null) { if (input.blocked.has(productId) || lines.some((l) => l.mode === 'FLOAT')) skipped.set(productId, reason!); } else averages.set(productId, average);
      for (const l of lines) if (l.mode === 'FLOAT') set(l.id, average ?? l.cost);
    }
    if (!changed) return { averages, costs, skipped };
  }
  throw new Error('Các lệnh sản xuất hoặc phiếu lắp ráp, tháo dỡ dùng hàng của nhau thành vòng lặp, không tính được giá bình quân.');
}

/** Phần chênh lệch ghi sổ: cộng dồn theo tài khoản, + là Nợ, − là Có. Mỗi lần cộng ghi cả hai vế nên luôn cân. */
export class CostingEntry {
  private readonly net = new Map<string, number>();

  /** Nợ `debit` / Có `credit` số `amount`; số âm thì ngược lại. */
  add(debit: string, credit: string, amount: number): void {
    if (!amount) return;
    this.net.set(debit, (this.net.get(debit) ?? 0) + amount);
    this.net.set(credit, (this.net.get(credit) ?? 0) - amount);
  }

  lines(): { accountCode: string; debit: number; credit: number }[] {
    return [...this.net].filter(([, v]) => v !== 0).sort(([a], [b]) => a.localeCompare(b))
      .map(([accountCode, v]) => ({ accountCode, debit: v > 0 ? v : 0, credit: v < 0 ? -v : 0 }));
  }

  of(account: string): number {
    return this.net.get(account) ?? 0;
  }
}

/** Phần chi phí mua hàng nằm trong giá trị kho: hàng nhận trong tháng nhận đủ `amount`, hàng nhận từ trước chỉ giữ phần đã ghi vào kho. */
export function costedAllocation(a: { amount: number; stocked: number; receivedBefore: number; receivedTotal: number; cancelled: boolean }): number {
  const before = a.receivedTotal > 0 ? Math.min(1, Math.max(0, a.receivedBefore / a.receivedTotal)) : 0;
  return Math.round((a.cancelled ? 0 : a.amount) * (1 - before) + a.stocked * before);
}

/** Ngày đầu tháng, ngày cuối tháng và ngày đầu tháng sau của "YYYY-MM". */
export function monthRange(month: string): { from: string; to: string; next: string } {
  const [y, m] = month.split('-').map(Number);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  return { from: `${month}-01`, to: day(new Date(Date.UTC(y, m, 0))), next: day(new Date(Date.UTC(y, m, 1))) };
}
