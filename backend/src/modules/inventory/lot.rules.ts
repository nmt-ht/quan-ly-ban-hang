// Lô, hạn dùng, serial: phần tính thuần (lot.rules.spec.ts).

export interface LotStock { lotNo: string; expiryDate: string | null; quantity: number }
export interface LotPick { lotNo: string; quantity: number; expiryDate?: string | null }

/** Lô còn hạn trong chừng này ngày thì báo sắp hết hạn. */
export const EXPIRY_SOON_DAYS = 30;
const EPS = 0.00005;
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** Hết hạn trước ra trước; lô không ghi hạn dùng ra sau cùng, lô đã quá hạn vào ngày xuất thì không tự lấy. `stock` theo thứ tự nhập. */
export function pickByExpiry(stock: LotStock[], quantity: number, day: string): LotPick[] {
  const usable = stock.filter((l) => l.quantity > EPS && (!l.expiryDate || l.expiryDate >= day));
  usable.sort((a, b) => (a.expiryDate ?? '9999').localeCompare(b.expiryDate ?? '9999'));
  const out: LotPick[] = [];
  let left = quantity;
  for (const l of usable) {
    if (left <= EPS) break;
    const q = r4(Math.min(l.quantity, left));
    out.push({ lotNo: l.lotNo, quantity: q });
    left -= q;
  }
  return out;
}

/** Lô của hàng khách trả về: lấy lại lô đã xuất cho chứng từ đó. Serial thì chỉ khi trả đủ mọi chiếc đã xuất, trả một phần phải ghi tay. */
export function pickReturned(issued: LotStock[], quantity: number, serial: boolean): LotPick[] {
  const out = issued.filter((l) => l.quantity > EPS);
  if (serial) return Math.abs(out.reduce((s, l) => s + l.quantity, 0) - quantity) < EPS ? out.map((l) => ({ lotNo: l.lotNo, quantity: 1 })) : [];
  const picks: LotPick[] = [];
  let left = quantity;
  for (const l of out) {
    const q = r4(Math.min(l.quantity, left));
    if (q > EPS) picks.push({ lotNo: l.lotNo, quantity: q });
    left -= q;
  }
  return picks;
}

/** Kiểm tra danh sách lô nhập tay của một dòng hàng; trả về lời báo lỗi hoặc danh sách đã gọn. */
export function cleanPicks(picks: LotPick[], quantity: number, serial: boolean): string | LotPick[] {
  const out = picks.map((p) => ({ ...p, lotNo: p.lotNo.trim(), quantity: r4(p.quantity) }));
  const what = serial ? 'Serial' : 'Lô';
  if (out.some((p) => !p.lotNo)) return serial ? 'Nhập số serial.' : 'Nhập số lô.';
  const seen = new Set<string>();
  for (const p of out) {
    if (seen.has(p.lotNo.toLowerCase())) return `${what} ${p.lotNo} ghi hai lần.`;
    seen.add(p.lotNo.toLowerCase());
    if (p.quantity <= 0) return `${what} ${p.lotNo}: số lượng phải lớn hơn 0.`;
    if (serial && p.quantity !== 1) return `Serial ${p.lotNo}: mỗi serial là một chiếc.`;
  }
  const total = r4(out.reduce((s, p) => s + p.quantity, 0));
  if (total > quantity + EPS) return `Đã ghi ${total.toLocaleString('vi-VN')}, nhiều hơn số lượng ${quantity.toLocaleString('vi-VN')}.`;
  return out;
}
