// Quyết toán thuế TNCN cả năm của người có hợp đồng lao động, theo công thức của mẫu 05/QTT-TNCN trong HTKK 5.9.0.
// Thuần số học, không đụng CSDL (pit-year.rules.spec.ts).
import { TaxBracket, progressiveTax } from './payroll.rules.js';

/** Số thuế còn phải nộp sau quyết toán từ mức này trở xuống thì được miễn. */
export const PIT_WAIVER = 50_000;

/** Số tháng của năm nằm trong khoảng [from, to] ("YYYY-MM", to trống = chưa kết thúc), kèm khoảng đã cắt theo năm. */
export function monthsInYear(from: string, to: string | null, year: number): { months: number; from: string; to: string } {
  const a = from > `${year}-01` ? from : `${year}-01`;
  const b = to && to < `${year}-12` ? to : `${year}-12`;
  return { months: a > b ? 0 : Number(b.slice(5)) - Number(a.slice(5)) + 1, from: a, to: b };
}

export interface PitYearInput {
  /** Thu nhập chịu thuế cả năm (đã bỏ phần miễn thuế). */
  income: number;
  insurance: number;
  withheld: number;
  /** Giảm trừ gia cảnh đã tính ở các bảng lương tháng. */
  monthlyDeduction: number;
  authorized: boolean;
  dependentMonths: number;
}

export interface PitYearResult {
  deduction: number; taxable: number;
  /** Chỉ tính cho người uỷ quyền quyết toán; người tự quyết toán để 0 như mẫu. */
  due: number; overpaid: number; remaining: number; waived: boolean;
}

/**
 * Người uỷ quyền được giảm trừ bản thân đủ 12 tháng và người phụ thuộc theo số tháng đã kê; biểu thuế tháng nhân 12.
 * Người không uỷ quyền chỉ liệt kê số đã khấu trừ, giảm trừ đúng như các bảng lương.
 */
export function settlePit(i: PitYearInput, p: { personalDeduction: number; dependentDeduction: number; brackets: TaxBracket[] }): PitYearResult {
  const deduction = i.authorized ? 12 * p.personalDeduction + i.dependentMonths * p.dependentDeduction : i.monthlyDeduction;
  const taxable = Math.max(0, Math.round(i.income - deduction - i.insurance));
  if (!i.authorized) return { deduction, taxable, due: 0, overpaid: 0, remaining: 0, waived: false };
  const due = progressiveTax(taxable, p.brackets.map((b) => ({ upTo: b.upTo === null ? null : b.upTo * 12, rate: b.rate })));
  const remaining = Math.max(0, due - i.withheld);
  return { deduction, taxable, due, overpaid: Math.max(0, i.withheld - due), remaining, waived: remaining > 0 && remaining <= PIT_WAIVER };
}
