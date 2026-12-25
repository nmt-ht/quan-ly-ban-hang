// Chấm công: ký hiệu từng ngày và tổng hợp công, thuần số học.

/** X đủ công · N nửa công · P nghỉ phép · L nghỉ lễ · O ốm (bảo hiểm trả) · K không lương. */
export const MARKS = ['X', 'N', 'P', 'L', 'O', 'K'] as const;
export type Mark = (typeof MARKS)[number] | '';

const PAID: Record<string, number> = { X: 1, N: 0.5, P: 1, L: 1 };
const UNPAID: Record<string, number> = { N: 0.5, O: 1, K: 1 };

export interface Attendance {
  /** Ngày hưởng lương: đi làm, phép, lễ. */
  paidDays: number;
  /** Riêng phép và lễ. */
  leaveDays: number;
  /** Ngày làm việc không hưởng lương từ doanh nghiệp: ốm, không lương, nửa ngày nghỉ. */
  unpaidDays: number;
}

export function attendance(marks: string[]): Attendance {
  const sum = (of: Record<string, number>) => marks.reduce((s, m) => s + (of[m] ?? 0), 0);
  return { paidDays: sum(PAID), leaveDays: sum({ P: 1, L: 1 }), unpaidDays: sum(UNPAID) };
}

export const daysIn = (period: string) => new Date(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0).getDate();

/** Bảng công gợi ý: thứ Hai đến thứ Bảy đủ công, Chủ nhật nghỉ. */
export const defaultMarks = (period: string): Mark[] =>
  Array.from({ length: daysIn(period) }, (_, i) => (new Date(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1, i + 1).getDay() === 0 ? '' : 'X'));
