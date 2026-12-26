// Hoá đơn mua trả bằng tiền mặt vượt mức được khấu trừ thuế GTGT. Phần tính thuần, không chạm cơ sở dữ liệu.
//
// Mức theo Điều 26 Nghị định 181/2025/NĐ-CP: từ 5 triệu đồng (gồm thuế) phải trả không dùng tiền mặt, áp dụng từ 01/07/2025; trước đó là 20 triệu.
// Mua nhiều lần của cùng một người bán trong một ngày thì cộng lại để so với mức này.

export const cashLimit = (day: string): number => (day >= '2025-07-01' ? 5_000_000 : 20_000_000);

export interface PaidInvoice {
  supplierId: string;
  date: string;
  /** Tổng tiền thanh toán, gồm thuế. */
  total: number;
  /** Phần đã trả bằng tiền mặt. */
  cash: number;
}

/** Hoá đơn nào có trả tiền mặt trong khi giá trị của nó, hoặc tổng mua trong ngày của người bán đó, từ mức quy định trở lên. */
export function overCashLimit(rows: PaidInvoice[]): boolean[] {
  const key = (r: PaidInvoice) => `${r.supplierId}|${r.date}`;
  const day = new Map<string, number>();
  for (const r of rows) day.set(key(r), (day.get(key(r)) ?? 0) + r.total);
  return rows.map((r) => r.cash > 0 && day.get(key(r))! >= cashLimit(r.date));
}
