// Doanh thu nhận trước (TK 3387) — phần tính không cần cơ sở dữ liệu. Kỳ là chuỗi YYYY-MM.

const index = (period: string): number => { const [y, m] = period.split('-').map(Number); return y * 12 + m - 1; };

/** Kỳ cuối cùng được phân bổ. */
export function lastPeriod(start: string, months: number): string {
  const i = index(start) + months - 1;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

/**
 * Số phải ghi nhận khi chạy kỳ `period`: phần của mọi tháng từ kỳ đầu đến kỳ đó trừ số đã ghi nhận. Tháng bị bỏ sót được ghi bù ở lần chạy sau,
 * và tháng cuối luôn hết đúng số tiền dù chia không chẵn.
 */
export function dueRevenue(item: { amount: number; months: number; startPeriod: string; recognized: number }, period: string): number {
  const passed = Math.min(item.months, Math.max(0, index(period) - index(item.startPeriod) + 1));
  return Math.max(0, Math.round((item.amount * passed) / item.months) - item.recognized);
}
