import { describe, expect, it } from 'vitest';
import { CitReturnSource, citReturnLines } from './cit-return.rules';
import { TaxReturnLine } from './tax-return-line';

const by = (lines: TaxReturnLine[], code: string) => lines.find((l) => l.code === code)!.value;

// Lần quyết toán: lãi 1 tỷ, chi không được trừ 50 triệu, thu nhập miễn thuế 30 triệu, lỗ chuyển 120 triệu, thuế suất 17%.
const source = (over: Partial<CitReturnSource> = {}): CitReturnSource => ({
  accountingProfit: 1_000_000_000,
  addbacks: 50_000_000,
  deductions: 30_000_000,
  lossUsed: 120_000_000,
  taxableIncome: 900_000_000,
  rate: 17,
  taxCumulative: 153_000_000,
  taxPrior: 100_000_000,
  ...over,
});

describe('citReturnLines (03/TNDN)', () => {
  it('maps the settlement figures to A, B and C', () => {
    const l = citReturnLines(source());
    expect(by(l, '[A1]')).toBe(1_000_000_000);
    expect(by(l, '[B4]')).toBe(50_000_000);
    expect(by(l, '[B1]')).toBe(50_000_000);
    expect(by(l, '[B12]')).toBe(1_050_000_000);
    expect(by(l, '[C1]')).toBe(1_050_000_000);
    expect(by(l, '[C2]')).toBe(30_000_000);
    expect(by(l, '[C3a]')).toBe(120_000_000);
    expect(by(l, '[C4]')).toBe(by(l, '[C1]')! - by(l, '[C2]')! - by(l, '[C3]')!);
  });

  it('puts a non-20% rate in [C9]/[C9a] and 20% in [C7]', () => {
    const l17 = citReturnLines(source());
    expect(by(l17, '[C7]')).toBe(0);
    expect(by(l17, '[C9]')).toBe(900_000_000);
    expect(by(l17, '[C9a]')).toBe(17);
    expect(by(l17, '[C10]')).toBe(Math.round(by(l17, '[C9]')! * 0.17));

    const l20 = citReturnLines(source({ rate: 20, taxCumulative: 180_000_000 }));
    expect(by(l20, '[C7]')).toBe(900_000_000);
    expect(by(l20, '[C9]')).toBe(0);
    expect(by(l20, '[C9a]')).toBeNull();
    expect(by(l20, '[C10]')).toBe(by(l20, '[C7]')! * 0.2);
  });

  it('derives D, E, G, H and I from the tax and the quarterly provisional amounts', () => {
    const l = citReturnLines(source());
    expect(by(l, '[C16]')).toBe(153_000_000);
    expect(by(l, '[D]')).toBe(by(l, '[D1]'));
    expect(by(l, '[E]')).toBe(100_000_000);
    expect(by(l, '[G]')).toBe(53_000_000);
    expect(by(l, '[H]')).toBe(30_600_000);
    expect(by(l, '[I]')).toBe(by(l, '[G]')! - by(l, '[H]')!);
  });

  it('a loss year has no taxable income and no tax', () => {
    const l = citReturnLines(source({ accountingProfit: -200_000_000, addbacks: 0, deductions: 0, lossUsed: 0, taxableIncome: 0, taxCumulative: 0, taxPrior: 0 }));
    expect(by(l, '[B12]')).toBe(-200_000_000);
    expect(by(l, '[C4]')).toBe(0);
    expect(by(l, '[D]')).toBe(0);
    expect(by(l, '[I]')).toBe(0);
  });

  it('shows overpaid provisional tax as a negative [G]', () => {
    const l = citReturnLines(source({ taxPrior: 200_000_000 }));
    expect(by(l, '[G]')).toBe(-47_000_000);
  });
});
