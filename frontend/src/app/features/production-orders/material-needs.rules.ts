import { MaterialNeed, MaterialPurchase } from '../../core/models/material-needs.models';
import { formatDay } from '../../shared/period';

const n = (x: number) => x.toLocaleString('vi-VN');

export const needStatus = (r: MaterialNeed) => {
  if (r.short > 0) return `Thiếu ${n(r.short)} ${r.unit}`;
  if (r.uses.some((u) => u.undated > 0)) return 'Đang về, chưa rõ ngày';
  const ready = r.uses.reduce((m, u) => (u.ready && u.ready > m ? u.ready : m), '');
  return ready ? `Đủ khi hàng về ${formatDay(ready)}` : 'Đủ';
};

/** Đơn mua đang về nói rõ vì sao chưa trông vào ngày hẹn được. */
export const purchaseNote = (o: MaterialPurchase, today: string) =>
  o.draft ? 'còn nháp, chưa gửi' : !o.expectedDate ? 'chưa hẹn ngày' : o.expectedDate < today ? `quá hẹn ${formatDay(o.expectedDate)}` : `hẹn ${formatDay(o.expectedDate)}`;

export interface BuyChoice { picked: boolean; quantity: number | null; supplierId: string }
export interface BuyGroup { supplierId: string; lines: { productId: string; quantity: number }[] }

/** Các dòng đã chọn, gom theo nhà cung cấp; chưa rõ nhà cung cấp để cuối. */
export function buyGroups(choices: Map<string, BuyChoice>): BuyGroup[] {
  const by = new Map<string, BuyGroup>();
  for (const [productId, c] of choices) {
    if (!c.picked || !(Number(c.quantity) > 0)) continue;
    const g = by.get(c.supplierId) ?? { supplierId: c.supplierId, lines: [] };
    g.lines.push({ productId, quantity: Number(c.quantity) });
    by.set(c.supplierId, g);
  }
  return [...by.values()].sort((a, b) => Number(!a.supplierId) - Number(!b.supplierId));
}
