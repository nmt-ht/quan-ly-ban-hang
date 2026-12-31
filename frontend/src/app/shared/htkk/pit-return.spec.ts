import { describe, expect, it } from 'vitest';
import { PitSide, PitView, PitYearRow, PitYearView } from '../../core/models/payroll.models';
import { HtkkPeriod, HtkkTaxpayer } from './htkk-xml';
import { pitReturnFile, pitYearFile } from './pit-return.xml';

const payer: HtkkTaxpayer = {
  name: 'Công ty X', taxCode: '0100000000', address: 'Số 1', phone: '', email: '', wardCode: '70101001', wardName: 'Phường Một',
  provinceCode: '701', provinceName: 'Thành phố A', officeCode: '70101', officeName: 'Thuế cơ sở 1', signer: 'A',
};
const Q4: HtkkPeriod = { kind: 'Q', n: 4, year: 2026, from: '2026-10-01', to: '2026-12-31' };
const doc = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
const numbers = (d: Document | Element, ...tags: string[]) => tags.map((t) => Number(d.getElementsByTagName(t)[0]?.textContent));

const side = (o: Partial<PitSide>): PitSide => ({ people: 0, income: 0, taxExempt: 0, pit: 0, withheldPeople: 0, withheldIncome: 0, withheldTaxable: 0, ...o });
const quarter = (o: Partial<PitView> = {}): PitView => ({
  from: '2026-10', to: '2026-12', periods: ['2026-10', '2026-11'],
  rows: [{ employeeId: 'a', code: 'NV1', name: 'An', taxMode: 'LUY_TIEN', months: 2, gross: 1, taxExempt: 0, insurance: 0, deduction: 0, taxable: 0, pit: 0 }],
  contract: side({ people: 2 }), casual: side({ people: 1 }),
  total: side({ people: 3, income: 90_000_000, taxExempt: 500_000, pit: 1_300_000, withheldPeople: 2, withheldIncome: 70_000_000, withheldTaxable: 21_000_000 }), ...o,
});

const row = (o: Partial<PitYearRow>): PitYearRow => ({
  employeeId: 'a', code: 'NV1', name: 'An', taxCode: '079090000001', months: 12, income: 360_000_000, taxExempt: 0, insurance: 37_800_000, withheld: 8_000_000,
  authorized: true, missingDependents: false, dependents: [], deduction: 186_000_000, taxable: 136_200_000, due: 7_620_000, overpaid: 380_000, remaining: 0, waived: false, ...o,
});
const yearly = (o: Partial<PitYearView> = {}): PitYearView => ({
  year: 2026, waiver: 50_000, people: 4, missingPeriods: [],
  contract: [
    row({ dependents: [{ name: 'Con An', birthDate: '2015-02-01', taxCode: '079215000001', relation: 'CON', months: 6, from: '2026-03', to: '2026-08' }], taxExempt: 700_000 }),
    row({ employeeId: 'b', name: 'Bình', taxCode: '8000000001', withheld: 7_590_000, overpaid: 0, remaining: 30_000, waived: true }),
    row({ employeeId: 'c', name: 'Chi', taxCode: '8000000002', authorized: false, withheld: 0, due: 0, overpaid: 0 }),
  ],
  casual: [{ employeeId: 'd', code: 'NV4', name: 'Dũng', taxCode: '8000000003', months: 1, income: 3_000_000, taxExempt: 0, withheld: 300_000 }],
  ...o,
});

describe('05/KK-TNCN', () => {
  it('điền đúng chỉ tiêu, các dòng tổng bằng tổng dòng con', () => {
    const f = pitReturnFile(quarter(), Q4, payer, '2027-01-20');
    const d = doc(f.xml);
    expect(d.getElementsByTagName('maTKhai')[0].textContent).toBe('2036');
    expect(numbers(d, 'ct15', 'ct16', 'ct17', 'ct18', 'ct19')).toEqual([3, 2, 2, 2, 0]);
    expect(numbers(d, 'ct20', 'ct21', 'ct24', 'ct28', 'ct29', 'ct30', 'ct32', 'ct33')).toEqual([90e6, 90e6, 500_000, 500_000, 70e6, 70e6, 21e6, 21e6]);
    expect(numbers(d, 'ct35', 'ct36', 'ct42', 'ct43', 'ct44', 'ct45')).toEqual([1_300_000, 0, 1_300_000, 1_300_000, 0, 0]);
    expect(f.fileName).toBe('0100000000-05KK-TNCN-Q4-2026.xml');
    expect(f.warnings[0]).toContain('Chưa chốt bảng lương tháng 12/2026');
  });

  it('từ chối kỳ trước tháng 10/2026, kỳ chưa có lương, số âm', () => {
    expect(() => pitReturnFile(quarter(), { ...Q4, n: 3, from: '2026-07-01', to: '2026-09-30' }, payer, '')).toThrow('từ kỳ tháng 10');
    expect(() => pitReturnFile(quarter({ rows: [] }), Q4, payer, '')).toThrow('Chưa chốt');
    expect(() => pitReturnFile(quarter({ total: side({ income: -1 }) }), Q4, payer, '')).toThrow('âm');
  });
});

describe('05/QTT-TNCN', () => {
  const f = pitYearFile(yearly(), payer, '2027-03-01');
  const d = doc(f.xml);
  const main = d.getElementsByTagName('CTieuTKhaiChinh')[0];

  it('phần I cộng cả ba nhóm, phần II chỉ người uỷ quyền', () => {
    expect(numbers(main, 'ct15', 'ct16', 'ct17', 'ct21')).toEqual([4, 3, 3, 1]);
    expect(numbers(main, 'ct22', 'ct30', 'ct33')).toEqual([1_083_000_000, 723_000_000, 15_890_000]);
    // [40] 15.240.000 − [38] 15.590.000 − [41] 30.000 = −380.000
    expect(numbers(main, 'ct37', 'ct38', 'ct40', 'ct41', 'ct44', 'ct45')).toEqual([2, 15_590_000, 15_240_000, 30_000, 0, 380_000]);
  });

  it('phụ lục: đủ dòng, người phụ thuộc theo tháng, thu nhập miễn thuế, ô trống ghi nil', () => {
    const p1 = d.getElementsByTagName('CNTienCongTienLuong')[0], p2 = d.getElementsByTagName('PLuc_05_2_BK_QTT')[0], p3 = d.getElementsByTagName('PLuc_05_3_BK_QTT')[0];
    expect(p1.getElementsByTagName('BKeCTietCNhan')).toHaveLength(3);
    expect(numbers(p1, 'ct26', 'ct35', 'ct36', 'ct37', 'ct38', 'ct39')).toEqual([1_080_000_000, 15_590_000, 15_240_000, 380_000, 30_000, 1]);
    expect(numbers(p2, 'ct11', 'ct20', 'ct22', 'ct31')).toEqual([3_000_000, 300_000, 3_000_000, 300_000]);
    expect(['ct10', 'ct14_ten', 'ct15', 'ct16'].map((t) => p3.getElementsByTagName(t)[0].textContent)).toEqual(['2015-02-01', 'Con', '03/2026', '08/2026']);
    expect(numbers(d.getElementsByTagName('CNMienThue')[0], 'ct57')).toEqual([700_000]);
    expect(f.xml).toContain('<ct42 xsi:nil="true"/>');
  });

  it('bỏ phụ lục không có dữ liệu', () => {
    const only = doc(pitYearFile(yearly({ contract: [] }), payer, '2027-03-01').xml);
    expect(only.getElementsByTagName('PLuc_05_1_BK_QTT')).toHaveLength(0);
    expect(only.getElementsByTagName('PLuc_05_3_BK_QTT')).toHaveLength(0);
  });

  it('nêu tên người còn thiếu mã số thuế hoặc chưa kê người phụ thuộc', () => {
    expect(() => pitYearFile(yearly({ contract: [row({ taxCode: '8001' })] }), payer, '')).toThrow('An');
    expect(() => pitYearFile(yearly({ contract: [row({ missingDependents: true })] }), payer, '')).toThrow('Phụ lục 05-3');
    expect(() => pitYearFile(yearly({ year: 2025 }), payer, '')).toThrow('từ năm 2026');
    expect(() => pitYearFile(yearly({ contract: [], casual: [] }), payer, '')).toThrow('Chưa chốt');
  });
});
