// Quy tắc tính lương, thuần số học, không đụng CSDL — để kiểm thử độc lập (payroll.rules.spec.ts).
// Mọi tỷ lệ, trần và biểu thuế đến từ PayrollSettings nên sửa được khi quy định đổi.

export interface TaxBracket {
  /** Cận trên của bậc theo thu nhập tính thuế tháng; null = bậc cuối, không giới hạn. */
  upTo: number | null;
  /** Thuế suất, đơn vị %. */
  rate: number;
}

export interface PayrollParams {
  bhxhEmployee: number; bhytEmployee: number; bhtnEmployee: number;
  bhxhEmployer: number; bhytEmployer: number; bhtnEmployer: number;
  kpcd: number;
  socialCap: number; unemploymentCap: number;
  personalDeduction: number; dependentDeduction: number;
  hoursPerDay: number;
  prorateAllowance: boolean;
  overtimeTax: 'MIEN_TOAN_BO' | 'MIEN_PHAN_VUOT' | 'TINH_THUE';
  flatTaxRate: number; flatTaxThreshold: number;
  brackets: TaxBracket[];
}

export interface Attended {
  standardDays: number;
  paidDays: number; leaveDays: number; unpaidDays: number;
  otWeekday: number; otWeekend: number; otHoliday: number;
}

export interface PayrollInput {
  payType?: 'THANG' | 'KHOAN';
  taxMode?: 'LUY_TIEN' | 'KHAU_TRU';
  /** Không có = kỳ này không chấm công: hưởng đủ lương tháng. */
  attended?: Attended | null;
  /** Tiền lương khoán theo sản lượng trong kỳ. */
  piecework?: number;
  baseSalary: number;
  allowance: number;
  /** Lương đóng bảo hiểm; không có thì lấy baseSalary. */
  insuranceSalary?: number | null;
  dependents: number;
  /** Thưởng / phụ cấp phát sinh trong tháng, cộng vào thu nhập tính thuế, không tính bảo hiểm. */
  adjustment?: number;
}

export interface PayrollResult {
  timePay: number; allowance: number; piecework: number; overtime: number;
  gross: number;
  taxExempt: number; deduction: number;
  bhxhEe: number; bhytEe: number; bhtnEe: number;
  taxable: number; pit: number; net: number;
  bhxhEr: number; bhytEr: number; bhtnEr: number; kpcd: number;
  /** Lương đóng bảo hiểm trước khi áp trần; 0 = tháng này không đóng. */
  insuranceBase: number;
}

const r0 = (n: number) => Math.round(n);

/** Thuế luỹ tiến từng phần: mỗi bậc chỉ tính phần thu nhập rơi vào bậc đó. */
export function progressiveTax(taxable: number, brackets: TaxBracket[]): number {
  if (taxable <= 0) return 0;
  let tax = 0;
  let lower = 0;
  for (const b of brackets) {
    const upper = b.upTo ?? Infinity;
    if (taxable > lower) tax += (Math.min(taxable, upper) - lower) * (b.rate / 100);
    if (taxable <= upper) break;
    lower = upper;
  }
  return r0(tax);
}

/** Hệ số trả lương làm thêm: ngày thường, ngày nghỉ hằng tuần, ngày lễ. */
export const OT_RATES = { otWeekday: 1.5, otWeekend: 2, otHoliday: 3 } as const;
/** Không làm và không hưởng lương từ 14 ngày làm việc trong tháng thì tháng đó không đóng bảo hiểm. */
export const NO_INSURANCE_DAYS = 14;

/** Các khoản bảo hiểm của một mức lương đóng: căn cứ bị chặn trên bởi trần; BHXH và BHYT chung trần, BHTN trần riêng. */
export function premiums(insurance: number, p: PayrollParams) {
  const social = Math.min(insurance, p.socialCap);
  const unemployment = Math.min(insurance, p.unemploymentCap);
  return {
    bhxhEe: r0((social * p.bhxhEmployee) / 100), bhytEe: r0((social * p.bhytEmployee) / 100), bhtnEe: r0((unemployment * p.bhtnEmployee) / 100),
    bhxhEr: r0((social * p.bhxhEmployer) / 100), bhytEr: r0((social * p.bhytEmployer) / 100), bhtnEr: r0((unemployment * p.bhtnEmployer) / 100),
    kpcd: r0((social * p.kpcd) / 100),
  };
}

export function computePayroll(e: PayrollInput, p: PayrollParams): PayrollResult {
  const a = e.attended;
  const share = (days: number) => (a ? Math.min(1, days / a.standardDays) : 1);
  const timePay = r0(e.payType === 'KHOAN' ? (a ? e.baseSalary * share(a.leaveDays) : 0) : e.baseSalary * share(a?.paidDays ?? 0));
  const allowance = r0(e.allowance * (p.prorateAllowance ? share(a?.paidDays ?? 0) : 1));
  const hourly = a ? e.baseSalary / a.standardDays / p.hoursPerDay : 0;
  const hours = (Object.keys(OT_RATES) as (keyof typeof OT_RATES)[]).map((k) => [a?.[k] ?? 0, OT_RATES[k]] as const);
  const overtime = r0(hours.reduce((s, [h, rate]) => s + h * rate, 0) * hourly);
  const taxExempt = p.overtimeTax === 'MIEN_TOAN_BO' ? overtime : p.overtimeTax === 'MIEN_PHAN_VUOT' ? r0(hours.reduce((s, [h, rate]) => s + h * (rate - 1), 0) * hourly) : 0;
  const piecework = r0(e.piecework ?? 0);
  const gross = timePay + allowance + piecework + overtime + r0(e.adjustment ?? 0);
  const parts = { timePay, allowance, piecework, overtime, gross, taxExempt };

  if (e.taxMode === 'KHAU_TRU') {
    const taxable = Math.max(0, gross - taxExempt);
    const pit = taxable >= p.flatTaxThreshold ? r0((taxable * p.flatTaxRate) / 100) : 0;
    return { ...parts, deduction: 0, bhxhEe: 0, bhytEe: 0, bhtnEe: 0, taxable, pit, net: gross - pit, bhxhEr: 0, bhytEr: 0, bhtnEr: 0, kpcd: 0, insuranceBase: 0 };
  }

  const insurance = (a?.unpaidDays ?? 0) >= NO_INSURANCE_DAYS ? 0 : (e.insuranceSalary ?? e.baseSalary);
  const cover = premiums(insurance, p);
  const { bhxhEe, bhytEe, bhtnEe } = cover;
  const eeTotal = bhxhEe + bhytEe + bhtnEe;

  const deduction = p.personalDeduction + e.dependents * p.dependentDeduction;
  const taxable = Math.max(0, gross - taxExempt - eeTotal - deduction);
  const pit = progressiveTax(taxable, p.brackets);

  return {
    ...parts, ...cover, deduction, taxable, pit, net: gross - eeTotal - pit, insuranceBase: insurance,
  };
}

/** Mặc định theo quy định áp dụng cho nửa cuối 2026; doanh nghiệp tự đối chiếu và sửa ở Thiết lập lương. */
export const DEFAULT_BRACKETS: TaxBracket[] = [
  { upTo: 10_000_000, rate: 5 },
  { upTo: 30_000_000, rate: 10 },
  { upTo: 60_000_000, rate: 20 },
  { upTo: 100_000_000, rate: 30 },
  { upTo: null, rate: 35 },
];

/** TK chi phí theo bộ phận: quản lý 642, bán hàng 641, sản xuất trực tiếp 154. */
export const CENTER_ACCOUNT: Record<string, string> = { QUAN_LY: '642', BAN_HANG: '641', SAN_XUAT: '154' };
