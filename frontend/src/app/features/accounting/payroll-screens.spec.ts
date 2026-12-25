import { describe, expect, it } from 'vitest';
import { pitRange } from './payroll-pit.component';
import { paidDays } from './timesheets.component';

describe('bảng công và kỳ thuế', () => {
  it('kỳ thuế theo tháng, quý, năm', () => {
    expect(pitRange(2026, 'M3')).toEqual({ from: '2026-03', to: '2026-03' });
    expect(pitRange(2026, 'Q4')).toEqual({ from: '2026-10', to: '2026-12' });
    expect(pitRange(2026, 'Y')).toEqual({ from: '2026-01', to: '2026-12' });
  });

  it('ngày phép, lễ hưởng lương; nửa ngày tính 0,5; ốm và không lương không tính', () => {
    expect(paidDays(['X', 'X', 'N', 'P', 'L', 'O', 'K', ''])).toBe(4.5);
    expect(paidDays([])).toBe(0);
  });
});
