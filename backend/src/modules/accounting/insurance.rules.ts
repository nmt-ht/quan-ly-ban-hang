// Báo tăng, giảm, điều chỉnh bảo hiểm (D02-LT): so mức đóng theo bảng lương với những gì đã báo. Thuần, không đụng CSDL.
import type { InsuranceChange } from '@prisma/client';

/** YYYY-MM lùi hoặc tới `n` tháng. */
export function shiftMonth(period: string, n: number): string {
  const at = Number(period.slice(0, 4)) * 12 + Number(period.slice(5, 7)) - 1 + n;
  return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, '0')}`;
}

/** Còn hợp đồng, chỉ tạm dừng đóng: khi đóng lại là "đi làm lại", không phải tăng mới. */
const PAUSED: readonly InsuranceChange[] = ['GIAM_OM_DAU', 'GIAM_THAI_SAN', 'GIAM_KHONG_LUONG', 'GIAM_TAM_HOAN'];
export const isIncrease = (k: InsuranceChange) => k === 'TANG_MOI' || k === 'TANG_LAI';
export const isDecrease = (k: InsuranceChange) => k.startsWith('GIAM_');

export interface DeclaredLine { kind: InsuranceChange; salary: number; jobTitle: string | null; fromMonth: string }
export interface DeclaredState { insured: boolean; salary: number; jobTitle: string | null; since: string; last: InsuranceChange }

/** Tình trạng đã báo của một người tại một tháng. `lines` xếp theo tháng áp dụng rồi thứ tự lập; chưa báo lần nào = null. */
export function stateAt(lines: DeclaredLine[], period: string): DeclaredState | null {
  let s: DeclaredState | null = null;
  for (const l of lines) {
    if (l.fromMonth > period) break;
    s = { insured: !isDecrease(l.kind), salary: l.salary, jobTitle: l.jobTitle, since: l.fromMonth, last: l.kind };
  }
  return s;
}

export interface Absence { sickDays: number; unpaidDays: number; isActive: boolean }

/** Lý do giảm gợi ý. Thai sản và ốm cùng ký hiệu O trên bảng công nên người lập phải xem lại. */
export function decreaseKind(a: Absence): InsuranceChange {
  if (!a.isActive) return 'GIAM_NGHI_VIEC';
  if (a.sickDays + a.unpaidDays === 0) return 'GIAM_KHAC';
  return a.sickDays > a.unpaidDays ? 'GIAM_OM_DAU' : 'GIAM_KHONG_LUONG';
}

export interface Suggestion { kind: InsuranceChange; salary: number; previousSalary: number | null; fromMonth: string }

/**
 * Việc cần báo cho tháng `period`; null khi đã khớp, hoặc khi đã báo cho một tháng sau đó.
 * `base` = mức lương đóng tháng này (0 = không đóng), `earlier` = mức đóng các tháng trước, mới nhất trước: tháng trước đã
 * lệch y như vậy mà chưa báo thì tháng áp dụng lùi về tháng đó (truy thu, hoặc thoái thu).
 */
export function suggestChange(lines: DeclaredLine[], period: string, base: number, jobTitle: string | null, absence: Absence, earlier: { period: string; base: number }[]): Suggestion | null {
  if (lines.some((l) => l.fromMonth > period)) return null;
  const now = stateAt(lines, period);
  const insured = !!now?.insured;
  let kind: InsuranceChange;
  if (!insured && base > 0) kind = now && PAUSED.includes(now.last) ? 'TANG_LAI' : 'TANG_MOI';
  else if (insured && base === 0) kind = decreaseKind(absence);
  else if (insured && base !== now!.salary) kind = 'DIEU_CHINH_LUONG';
  else if (insured && now!.jobTitle && jobTitle && now!.jobTitle !== jobTitle) return { kind: 'DIEU_CHINH_CHUC_DANH', salary: base, previousSalary: now!.salary, fromMonth: period };
  else return null;

  let fromMonth = period;
  for (const e of earlier) {
    if (e.period !== shiftMonth(fromMonth, -1) || e.base !== base) break;
    const then = stateAt(lines, e.period);
    if (base === 0 ? !then?.insured : then?.insured && then.salary === base) break;
    // Vẫn cùng một loại việc: đang tăng thì tháng đó cũng phải chưa tham gia, đang điều chỉnh thì tháng đó đã tham gia.
    if (base > 0 && !!then?.insured !== insured) break;
    fromMonth = e.period;
  }
  return { kind, salary: base || now!.salary, previousSalary: insured ? now!.salary : null, fromMonth };
}

/** Lỗi khi ghi thêm một dòng vào những gì đã báo; null = hợp lệ. */
export function lineProblem(lines: DeclaredLine[], next: { kind: InsuranceChange; fromMonth: string; toMonth?: string | null }): string | null {
  if (next.toMonth && next.toMonth < next.fromMonth) return 'tháng kết thúc trước tháng bắt đầu';
  const later = lines.find((l) => l.fromMonth > next.fromMonth);
  if (later) return `đã báo một thay đổi áp dụng từ tháng ${later.fromMonth.split('-').reverse().join('/')}, sau tháng này`;
  const insured = !!stateAt(lines, next.fromMonth)?.insured;
  if (isIncrease(next.kind)) return insured ? 'đang tham gia, không báo tăng được' : null;
  return insured ? null : 'chưa tham gia, chỉ báo tăng được';
}
