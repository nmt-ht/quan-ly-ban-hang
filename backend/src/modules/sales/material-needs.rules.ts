/** Chia tồn kho và hàng đang về cho các lệnh theo thứ tự ưu tiên, để biết lệnh nào đủ vật tư, lệnh nào chờ hàng, lệnh nào thiếu. */

export type MaterialStatus = 'DU' | 'CHO_HANG' | 'CHUA_HEN' | 'THIEU';
export interface MaterialDemand { id: string; needs: Map<string, number> }
/** `date` null = chưa có ngày hẹn tin được: đơn còn nháp, chưa ghi ngày, hoặc đã quá ngày hẹn. */
export interface Incoming { productId: string; date: string | null; quantity: number }
export interface MaterialLine { productId: string; need: number; fromStock: number; dated: number; undated: number; short: number; ready: string | null }
export interface MaterialResult { id: string; status: MaterialStatus; ready: string | null; lines: MaterialLine[] }

const EPS = 1e-6;
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

export function allocate(demands: MaterialDemand[], stock: Map<string, number>, incoming: Incoming[]): MaterialResult[] {
  // Tồn âm là phiếu ghi trước hàng, không phải nợ của lệnh nào: coi như hết hàng.
  const left = new Map([...stock].map(([id, n]) => [id, Math.max(0, n)]));
  const coming = new Map<string, { date: string | null; quantity: number }[]>();
  for (const i of [...incoming].sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'))) coming.set(i.productId, [...(coming.get(i.productId) ?? []), { date: i.date, quantity: i.quantity }]);

  return demands.map(({ id, needs }) => {
    const lines = [...needs].map(([productId, need]): MaterialLine => {
      const fromStock = Math.min(need, left.get(productId) ?? 0);
      left.set(productId, (left.get(productId) ?? 0) - fromStock);
      let rest = need - fromStock, dated = 0, undated = 0, ready: string | null = null;
      for (const c of coming.get(productId) ?? []) {
        if (rest <= EPS) break;
        const take = Math.min(rest, c.quantity);
        if (take <= EPS) continue;
        c.quantity -= take;
        rest -= take;
        if (c.date) { dated += take; ready = c.date; } else undated += take;
      }
      return { productId, need: r4(need), fromStock: r4(fromStock), dated: r4(dated), undated: r4(undated), short: r4(Math.max(0, rest)), ready };
    });
    const ready = lines.reduce<string | null>((m, l) => (l.ready && (!m || l.ready > m) ? l.ready : m), null);
    const status = lines.some((l) => l.short > 0) ? 'THIEU' : lines.some((l) => l.undated > 0) ? 'CHUA_HEN' : ready ? 'CHO_HANG' : 'DU';
    return { id, status, ready, lines };
  });
}

/** Lùi `days` ngày lịch. */
export const daysBefore = (day: string, days: number) => new Date(Date.parse(day) - days * 86_400_000).toISOString().slice(0, 10);

/** Số nên mua: đủ cho sản xuất và còn lại mức tối thiểu, làm tròn lên. Chỉ đề xuất khi sản xuất thiếu; tồn dưới tối thiểu đã có gợi ý riêng ở màn Tồn kho. */
export const buyQuantity = (x: { need: number; stock: number; incoming: number; min: number; short: number }) =>
  x.short > EPS ? Math.ceil(r4(Math.max(x.short, x.need + x.min - Math.max(0, x.stock) - x.incoming))) : 0;
