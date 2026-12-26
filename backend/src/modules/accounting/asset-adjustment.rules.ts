// Nâng cấp, đánh giá lại tài sản cố định: phần tính không cần cơ sở dữ liệu.

export interface AssetValue {
  cost: number;
  accumulated: number;
  usefulLifeMonths: number;
  /** Sau lần điều chỉnh gần nhất: giá trị còn lại lúc đó và số tháng trích tiếp. Chưa điều chỉnh thì null, trích theo nguyên giá. */
  depreciationBase: number | null;
  depreciationMonths: number | null;
}

/** Khấu hao một tháng. */
export const monthlyOf = (a: AssetValue) => Math.round((a.depreciationBase ?? a.cost) / (a.depreciationMonths ?? a.usefulLifeMonths));

/** Số tháng còn phải trích. */
export function monthsLeft(a: AssetValue): number {
  const monthly = monthlyOf(a), remaining = a.cost - a.accumulated;
  // Mức tháng làm tròn nên có thể còn lại vài đồng sau tháng cuối: không tính là thêm một tháng.
  return remaining <= 0 || monthly <= 0 ? 0 : Math.max(1, Math.ceil(remaining / monthly - 0.01));
}

/**
 * Bút toán điều chỉnh: nguyên giá đổi (211), hao mòn đổi (214), phần chênh vào TK đối ứng. Giá trị còn lại tăng thì Có TK đối ứng, giảm thì Nợ.
 */
export function adjustmentLines(costChange: number, accumulatedChange: number, counter: string): { accountCode: string; debit?: number; credit?: number }[] {
  const line = (accountCode: string, net: number) => (net > 0 ? { accountCode, debit: net } : { accountCode, credit: -net });
  return [line('211', costChange), line('214', -accumulatedChange), line(counter, accumulatedChange - costChange)].filter((l) => (('debit' in l ? l.debit : l.credit) ?? 0) !== 0);
}
