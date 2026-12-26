// Ghi lô, serial cho một dòng hàng: phần tính thuần của hộp thoại (lot-draft.rules.spec.ts). Máy chủ kiểm tra lại toàn bộ.
import { LotInput, LotQuantity, PendingLotLine, UnassignedStock } from '../../core/models/stock-lot.models';

export interface LotDraft { lotNo: string; expiryDate: string; quantity: number | null; available?: number }

export const EXPIRY_SOON_DAYS = 30;
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
const qty = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 4 });

/** Danh sách serial dán vào: mỗi dòng một số, hoặc cách nhau bằng dấu phẩy, chấm phẩy, tab; bỏ số lặp. */
export function parseSerials(text: string): string[] {
  return [...new Map(text.split(/[\n\r,;\t]+/).map((s) => s.trim()).filter(Boolean).map((s) => [s.toLowerCase(), s])).values()];
}

/** Hàng ra: mọi lô đang có ở kho, hết hạn trước đứng trước, lô đã ghi thì điền sẵn số. Hàng vào: các lô đã ghi, chưa có thì một dòng trống với đủ số lượng. */
export function lotDrafts(incoming: boolean, lots: LotQuantity[], available: LotQuantity[], quantity: number): LotDraft[] {
  const row = (l: LotQuantity, q: number | null): LotDraft => ({ lotNo: l.lotNo, expiryDate: l.expiryDate ?? '', quantity: q });
  if (incoming) return lots.length ? lots.map((l) => row(l, l.quantity)) : [{ lotNo: '', expiryDate: '', quantity }];
  const mine = new Map(lots.map((l) => [l.lotNo, l.quantity]));
  const here = [...available].sort((a, b) => (a.expiryDate ?? '9999').localeCompare(b.expiryDate ?? '9999')).map((l) => ({ ...row(l, mine.get(l.lotNo) ?? null), available: l.quantity }));
  return [...here, ...lots.filter((l) => !available.some((a) => a.lotNo === l.lotNo)).map((l) => ({ ...row(l, l.quantity), available: 0 }))];
}

export const lotTotal = (rows: LotDraft[]) => r4(rows.reduce((s, r) => s + (Number(r.quantity) || 0), 0));

export function lotInputs(rows: LotDraft[]): LotInput[] {
  return rows.filter((r) => (Number(r.quantity) || 0) > 0).map((r) => ({ lotNo: r.lotNo.trim(), quantity: Number(r.quantity), ...(r.expiryDate && { expiryDate: r.expiryDate }) }));
}

/** Lời nhắc đầu tiên cần sửa trước khi lưu; rỗng là lưu được. */
export function lotIssue(rows: LotDraft[], quantity: number): string {
  const used = rows.filter((r) => (Number(r.quantity) || 0) !== 0);
  const names = used.map((r) => r.lotNo.trim().toLowerCase());
  if (used.some((r) => Number(r.quantity) < 0)) return 'Số lượng của lô phải lớn hơn 0.';
  if (names.some((n) => !n)) return 'Nhập số lô.';
  const twice = used.find((r, i) => names.indexOf(names[i]) !== i);
  if (twice) return `Lô ${twice.lotNo.trim()} ghi hai lần.`;
  const over = used.find((r) => r.available !== undefined && Number(r.quantity) > r.available + 0.00005);
  if (over) return `Lô ${over.lotNo} chỉ còn ${qty(over.available!)}.`;
  const total = lotTotal(rows);
  return total > quantity + 0.00005 ? `Đã ghi ${qty(total)}, nhiều hơn số lượng ${qty(quantity)}.` : '';
}

/** Hàng tồn sẵn từ trước khi theo dõi: phần tồn chưa ghi lô, trừ đi phần đang nằm ở các phiếu chờ ghi lô. */
export function openingRest(unassigned: UnassignedStock[], pending: PendingLotLine[]): UnassignedStock[] {
  return unassigned
    .map((u) => {
      const waiting = pending.filter((p) => p.productId === u.productId && p.warehouseId === u.warehouseId).reduce((s, p) => s + Math.sign(p.quantity) * (Math.abs(p.quantity) - p.assigned), 0);
      return { ...u, quantity: r4(u.quantity - waiting) };
    })
    .filter((u) => u.quantity !== 0);
}

/** Hạn dùng so với hôm nay (hai ngày YYYY-MM-DD). */
export function expiryState(expiryDate: string | null | undefined, today: string): { days: number; label: string; badge: string } | null {
  if (!expiryDate) return null;
  const days = Math.round((Date.parse(expiryDate) - Date.parse(today)) / 86_400_000);
  if (days < 0) return { days, label: `Quá hạn ${-days} ngày`, badge: 'badge-danger' };
  if (days <= EXPIRY_SOON_DAYS) return { days, label: days === 0 ? 'Hết hạn hôm nay' : `Còn ${days} ngày`, badge: 'badge-warning' };
  return null;
}
