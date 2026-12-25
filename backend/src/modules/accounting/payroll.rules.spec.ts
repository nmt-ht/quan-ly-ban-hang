import { describe, expect, it } from 'vitest';
import { DEFAULT_BRACKETS, PayrollParams, computePayroll, progressiveTax } from './payroll.rules.js';

const params: PayrollParams = {
  bhxhEmployee: 8, bhytEmployee: 1.5, bhtnEmployee: 1,
  bhxhEmployer: 17.5, bhytEmployer: 3, bhtnEmployer: 1, kpcd: 2,
  socialCap: 50_600_000, unemploymentCap: 106_200_000,
  personalDeduction: 15_500_000, dependentDeduction: 6_200_000,
  hoursPerDay: 8, prorateAllowance: true, overtimeTax: 'MIEN_TOAN_BO', flatTaxRate: 10, flatTaxThreshold: 2_000_000,
  brackets: DEFAULT_BRACKETS,
};

describe('progressiveTax', () => {
  it('không đóng thuế khi thu nhập tính thuế bằng 0 hoặc âm', () => {
    expect(progressiveTax(0, DEFAULT_BRACKETS)).toBe(0);
    expect(progressiveTax(-5_000_000, DEFAULT_BRACKETS)).toBe(0);
  });
  it('chỉ chạm bậc 1: 8 triệu × 5%', () => {
    expect(progressiveTax(8_000_000, DEFAULT_BRACKETS)).toBe(400_000);
  });
  it('đúng biên bậc: 10 triệu × 5%', () => {
    expect(progressiveTax(10_000_000, DEFAULT_BRACKETS)).toBe(500_000);
  });
  it('luỹ tiến từng phần qua hai bậc: 10tr×5% + 1,35tr×10%', () => {
    expect(progressiveTax(11_350_000, DEFAULT_BRACKETS)).toBe(635_000);
  });
  it('qua cả 5 bậc: 120 triệu', () => {
    // 10tr×5% + 20tr×10% + 30tr×20% + 40tr×30% + 20tr×35%
    expect(progressiveTax(120_000_000, DEFAULT_BRACKETS)).toBe(500_000 + 2_000_000 + 6_000_000 + 12_000_000 + 7_000_000);
  });
});

describe('computePayroll', () => {
  it('lương 30 triệu, không người phụ thuộc', () => {
    const r = computePayroll({ baseSalary: 30_000_000, allowance: 0, dependents: 0 }, params);
    expect(r.bhxhEe).toBe(2_400_000);
    expect(r.bhytEe).toBe(450_000);
    expect(r.bhtnEe).toBe(300_000);
    expect(r.taxable).toBe(30_000_000 - 3_150_000 - 15_500_000); // 11.350.000
    expect(r.pit).toBe(635_000);
    expect(r.net).toBe(30_000_000 - 3_150_000 - 635_000);
    expect(r.bhxhEr).toBe(5_250_000);
    expect(r.bhytEr).toBe(900_000);
    expect(r.bhtnEr).toBe(300_000);
    expect(r.kpcd).toBe(600_000);
  });

  it('thu nhập dưới ngưỡng giảm trừ thì không đóng thuế', () => {
    const r = computePayroll({ baseSalary: 12_000_000, allowance: 0, dependents: 0 }, params);
    expect(r.taxable).toBe(0);
    expect(r.pit).toBe(0);
    expect(r.net).toBe(12_000_000 - 1_260_000);
  });

  it('một người phụ thuộc giảm đúng 6,2 triệu thu nhập tính thuế', () => {
    const none = computePayroll({ baseSalary: 30_000_000, allowance: 0, dependents: 0 }, params);
    const one = computePayroll({ baseSalary: 30_000_000, allowance: 0, dependents: 1 }, params);
    expect(none.taxable - one.taxable).toBe(6_200_000);
    expect(one.pit).toBe(257_500); // 5,15tr × 5%
  });

  it('giảm trừ vượt thu nhập thì thu nhập tính thuế dừng ở 0, không âm', () => {
    // 30tr − 3,15tr bảo hiểm − 15,5tr − 2×6,2tr = −1,05tr
    const two = computePayroll({ baseSalary: 30_000_000, allowance: 0, dependents: 2 }, params);
    expect(two.taxable).toBe(0);
    expect(two.pit).toBe(0);
  });

  it('lương vượt trần: BHXH, BHYT tính trên trần; BHTN tính trên lương khi dưới trần BHTN', () => {
    const r = computePayroll({ baseSalary: 80_000_000, allowance: 0, dependents: 0 }, params);
    expect(r.bhxhEe).toBe(4_048_000); // 50,6tr × 8%
    expect(r.bhytEe).toBe(759_000); // 50,6tr × 1,5%
    expect(r.bhtnEe).toBe(800_000); // 80tr × 1%, dưới trần BHTN 106,2tr
  });

  it('lương vượt cả trần BHTN thì BHTN dừng ở trần', () => {
    const r = computePayroll({ baseSalary: 150_000_000, allowance: 0, dependents: 0 }, params);
    expect(r.bhtnEe).toBe(1_062_000); // 106,2tr × 1%
  });

  it('phụ cấp và điều chỉnh tính thuế nhưng không tính bảo hiểm', () => {
    const base = computePayroll({ baseSalary: 20_000_000, allowance: 0, dependents: 0 }, params);
    const plus = computePayroll({ baseSalary: 20_000_000, allowance: 2_000_000, dependents: 0, adjustment: 3_000_000 }, params);
    expect(plus.gross).toBe(25_000_000);
    expect(plus.bhxhEe).toBe(base.bhxhEe);
    expect(plus.bhtnEe).toBe(base.bhtnEe);
    expect(plus.taxable - base.taxable).toBe(5_000_000);
  });

  it('lương đóng bảo hiểm riêng thay cho lương cơ bản', () => {
    const r = computePayroll({ baseSalary: 30_000_000, allowance: 0, insuranceSalary: 10_000_000, dependents: 0 }, params);
    expect(r.bhxhEe).toBe(800_000);
    expect(r.bhxhEr).toBe(1_750_000);
  });

  it('thực lĩnh + khấu trừ luôn bằng tổng thu nhập', () => {
    const r = computePayroll({ baseSalary: 47_300_000, allowance: 1_234_567, dependents: 1, adjustment: 999_999 }, params);
    expect(r.net + r.bhxhEe + r.bhytEe + r.bhtnEe + r.pit).toBe(r.gross);
  });
});

describe('chấm công, làm thêm giờ, lương khoán', () => {
  // Lương ngày 26.000.000 / 26 = 1.000.000; lương giờ 125.000.
  const base = { baseSalary: 26_000_000, allowance: 2_600_000, dependents: 0 };
  const attended = { standardDays: 26, paidDays: 24, leaveDays: 1, unpaidDays: 2, otWeekday: 4, otWeekend: 0, otHoliday: 0 };

  it('lương và phụ cấp theo ngày công; làm thêm 150% được miễn thuế toàn bộ', () => {
    const r = computePayroll({ ...base, attended }, params);
    expect(r).toMatchObject({ timePay: 24_000_000, allowance: 2_400_000, overtime: 750_000, taxExempt: 750_000, gross: 27_150_000, taxable: 8_170_000, pit: 408_500, net: 24_011_500 });
  });
  it('cách miễn thuế làm thêm và phụ cấp cố định theo thiết lập', () => {
    expect(computePayroll({ ...base, attended }, { ...params, overtimeTax: 'MIEN_PHAN_VUOT' }).taxExempt).toBe(250_000); // 4 giờ × 50% × 125.000
    expect(computePayroll({ ...base, attended }, { ...params, overtimeTax: 'TINH_THUE' }).taxExempt).toBe(0);
    expect(computePayroll({ ...base, attended }, { ...params, prorateAllowance: false }).allowance).toBe(2_600_000);
  });
  it('làm quá công chuẩn không vượt lương tháng; ngày nghỉ 200%, ngày lễ 300%', () => {
    const r = computePayroll({ ...base, attended: { ...attended, paidDays: 27, otWeekday: 0, otWeekend: 2, otHoliday: 1 } }, params);
    expect([r.timePay, r.overtime]).toEqual([26_000_000, 875_000]);
  });
  it('không hưởng lương từ 14 ngày thì tháng đó không đóng bảo hiểm', () => {
    expect(computePayroll({ ...base, attended: { ...attended, paidDays: 12, unpaidDays: 14 } }, params)).toMatchObject({ bhxhEe: 0, bhxhEr: 0, kpcd: 0 });
    expect(computePayroll({ ...base, attended: { ...attended, paidDays: 12.5, unpaidDays: 13.5 } }, params).bhxhEe).toBe(2_080_000);
  });
  it('lương khoán: hưởng theo sản lượng, ngày phép và lễ trả theo lương cơ bản', () => {
    expect(computePayroll({ ...base, allowance: 0, payType: 'KHOAN', piecework: 5_000_000 }, params)).toMatchObject({ timePay: 0, piecework: 5_000_000, gross: 5_000_000 });
    expect(computePayroll({ ...base, allowance: 0, payType: 'KHOAN', piecework: 5_000_000, attended: { ...attended, otWeekday: 0 } }, params).timePay).toBe(1_000_000);
  });
  it('lao động vãng lai: khấu trừ 10% từ 2 triệu, không bảo hiểm, không giảm trừ', () => {
    const casual = { baseSalary: 3_000_000, allowance: 0, dependents: 2, taxMode: 'KHAU_TRU' as const };
    expect(computePayroll(casual, params)).toMatchObject({ pit: 300_000, net: 2_700_000, bhxhEe: 0, bhxhEr: 0, deduction: 0 });
    expect(computePayroll({ ...casual, baseSalary: 1_999_999 }, params).pit).toBe(0);
  });
});
