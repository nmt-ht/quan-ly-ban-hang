import { DEFAULT_BRACKETS } from './payroll.rules.js';
import { monthsInYear, settlePit } from './pit-year.rules.js';

const p = { personalDeduction: 15_500_000, dependentDeduction: 6_200_000, brackets: DEFAULT_BRACKETS };
const base = { income: 0, insurance: 0, withheld: 0, monthlyDeduction: 0, authorized: true, dependentMonths: 0 };

describe('monthsInYear', () => {
  it('cắt theo năm, tính cả hai đầu', () => {
    expect(monthsInYear('2024-05', null, 2026)).toEqual({ months: 12, from: '2026-01', to: '2026-12' });
    expect(monthsInYear('2026-03', '2026-08', 2026)).toEqual({ months: 6, from: '2026-03', to: '2026-08' });
    expect(monthsInYear('2026-12', '2027-02', 2026).months).toBe(1);
    expect(monthsInYear('2025-01', '2025-12', 2026).months).toBe(0);
    expect(monthsInYear('2027-01', null, 2026).months).toBe(0);
  });
});

describe('settlePit', () => {
  it('uỷ quyền: đủ 12 tháng bản thân, biểu thuế năm = biểu tháng × 12', () => {
    // 360tr − 186tr − 37,8tr = 136,2tr: 120tr × 5% + 16,2tr × 10%
    expect(settlePit({ ...base, income: 360_000_000, insurance: 37_800_000, withheld: 8_000_000 }, p))
      .toEqual({ deduction: 186_000_000, taxable: 136_200_000, due: 7_620_000, overpaid: 380_000, remaining: 0, waived: false });
  });
  it('làm nửa năm vẫn được giảm trừ cả năm nên thừa thuế', () => {
    const r = settlePit({ ...base, income: 180_000_000, withheld: 1_000_000, monthlyDeduction: 93_000_000 }, p);
    expect(r).toMatchObject({ taxable: 0, due: 0, overpaid: 1_000_000 });
  });
  it('người phụ thuộc theo số tháng', () => {
    expect(settlePit({ ...base, income: 300_000_000, dependentMonths: 5 }, p)).toMatchObject({ deduction: 217_000_000, taxable: 83_000_000, due: 4_150_000 });
  });
  it('còn thiếu từ 50.000 đồng trở xuống thì miễn, hơn thì không', () => {
    const at = (withheld: number) => settlePit({ ...base, income: 206_000_000, withheld }, p); // thuế 1.000.000
    expect(at(950_000)).toMatchObject({ remaining: 50_000, waived: true });
    expect(at(949_999)).toMatchObject({ remaining: 50_001, waived: false });
    expect(at(1_000_000)).toMatchObject({ remaining: 0, overpaid: 0, waived: false });
  });
  it('không uỷ quyền: chỉ liệt kê, không tính thuế phải nộp', () => {
    expect(settlePit({ ...base, income: 100_000_000, authorized: false, monthlyDeduction: 62_000_000, withheld: 5 }, p))
      .toEqual({ deduction: 62_000_000, taxable: 38_000_000, due: 0, overpaid: 0, remaining: 0, waived: false });
  });
});
