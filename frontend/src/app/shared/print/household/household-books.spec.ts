import { HouseholdIncomeView, HouseholdMoneyView, HouseholdRevenueView, HouseholdSetup } from '../../../core/models/household.models';
import { bookHeader } from '../tt133/book-print.component';
import { HouseholdSpec, householdIncomeSpec, householdMoneySpec, householdRevenueSpec, householdSheet, householdStockSpec } from './household-books';

const covered = (s: HouseholdSpec) => s.rows.map((r) => r.cells.reduce<number>((n, c) => n + (typeof c === 'object' && c !== null ? c.span : 1), 0));
const expectAligned = (s: HouseholdSpec) => expect(covered(s).every((n) => n === s.columns.length)).toBe(true);
const words = (s: HouseholdSpec) => s.rows.map((r) => r.cells.map((c) => (typeof c === 'object' && c !== null ? c.text : c)));

const setup = (over: Partial<HouseholdSetup> = {}): HouseholdSetup => ({
  band: 'DEN_3_TY', method: 'DOANH_THU', exemptRevenue: 1e9, exemptGroup: null, mainGroup: 'PHAN_PHOI', groups: [], incomeRate: 15, pitReduction: 0, expenseMap: {}, place: '5 Lê Lợi', ownerName: 'Nguyễn Văn Hộ', ...over,
});
const base = { from: '2026-04-01', to: '2026-06-30', saved: true, truncated: false, warnings: [] };
const revenue = (form: string, over: Partial<HouseholdSetup> = {}): HouseholdRevenueView => ({
  ...base, form, setup: setup(over), yearToDate: 1500,
  groups: [
    { key: 'PHAN_PHOI', label: 'Phân phối', revenue: 900, vatRate: 1, vat: 9, pitRate: 0.5, pitBase: 400, pit: 2 },
    { key: 'DICH_VU', label: 'Dịch vụ', revenue: 100, vatRate: 5, vat: 5, pitRate: 2, pitBase: 100, pit: 2 },
  ],
  rows: [
    { date: '2026-05-01', code: 'DH1', link: 'o1', description: 'Bán hàng cho A', group: 'PHAN_PHOI', amount: 900, vat: 0 },
    { date: '2026-05-02', code: 'BT9', link: null, description: 'Thu dịch vụ', group: 'DICH_VU', amount: 100, vat: 0 },
  ],
  totals: { revenue: 1000, vat: 14, pitBase: 500, pit: 4, pitPayable: over.pitReduction ? 3 : 4 },
});

describe('Sổ hộ kinh doanh theo mẫu Thông tư 152/2025', () => {
  it('S1a: ngày, diễn giải, số tiền, không có thuế', () => {
    const s = householdRevenueSpec(revenue('S1a-HKD'));
    expectAligned(s);
    expect(words(s)).toEqual([['01/05/2026', 'DH1: Bán hàng cho A', 900], ['02/05/2026', 'BT9: Thu dịch vụ', 100], ['Tổng cộng', 1000]]);
  });

  it('S2a: mỗi ngành nghề có tổng cộng, thuế GTGT, thuế TNCN; cuối sổ là tổng thuế phải nộp', () => {
    const s = householdRevenueSpec(revenue('S2a-HKD'));
    expectAligned(s);
    expect(words(s).map((r) => r[0])).toEqual([
      '1. Phân phối', 'DH1', 'Tổng cộng (1)', 'Thuế GTGT (1%)', 'Thuế TNCN (0,5% trên 400 đ sau khi trừ mức miễn thuế)',
      '2. Dịch vụ', 'BT9', 'Tổng cộng (2)', 'Thuế GTGT (5%)', 'Thuế TNCN (2% trên 100 đ sau khi trừ mức miễn thuế)', 'Tổng số thuế GTGT phải nộp', 'Tổng số thuế TNCN phải nộp',
    ]);
    expect(s.rows[1].link).toEqual(['/don-hang', 'o1']);
    expect(s.rows[6].link).toBeUndefined();
    const less = words(householdRevenueSpec(revenue('S2a-HKD', { pitReduction: 30 }))).slice(-2);
    expect(less).toEqual([['Thuế TNCN được giảm (30%)', -1], ['Tổng số thuế TNCN phải nộp', 3]]);
  });

  it('S2b: chỉ có thuế GTGT', () => {
    const s = householdRevenueSpec(revenue('S2b-HKD'));
    expectAligned(s);
    expect(words(s).flat().some((x) => String(x).includes('TNCN'))).toBe(false);
  });

  it('S2c: đủ sáu khoản chi phí theo thứ tự của mẫu; khoản không được tính không nằm trong sổ', () => {
    const d: HouseholdIncomeView = {
      ...base, form: 'S2c-HKD', setup: setup({ method: 'THU_NHAP' }), taxed: true, ledgerStartDate: '2026-01-01', revenue: 1000, expense: 700, income: 300, tax: 45, payable: 45,
      yearToDate: { revenue: 1000, expense: 700, income: 300, tax: 45, payable: 45 },
      expenses: (['a', 'b', 'c', 'd', 'dd', 'e', 'KHONG_TRU'] as const).map((key) => ({ key, label: key, amount: key === 'a' ? 700 : key === 'KHONG_TRU' ? 50 : 0 })),
      rows: [{ date: '2026-05-01', code: 'BT1', description: 'Giá vốn', accountCode: '632', key: 'a', amount: 700 }, { date: '2026-05-01', code: 'BT2', description: 'Phạt', accountCode: '811', key: 'KHONG_TRU', amount: 50 }],
    };
    const short = householdIncomeSpec(d, false), long = householdIncomeSpec(d, true);
    [short, long].forEach(expectAligned);
    expect(words(short).map((r) => r[0])).toEqual(['1. Doanh thu bán hàng hóa, dịch vụ', '2. Chi phí hợp lý', 'a', 'b', 'c', 'd', 'dd', 'e', '3. Chênh lệch (3) = (1) − (2)', '4. Tổng số thuế TNCN phải nộp (4) = (3) × 15%']);
    expect(words(long)).toContainEqual(['BT1', '01/05/2026', 'Giá vốn', 700]);
    expect(words(long).flat()).not.toContain('BT2');
  });

  it('S2d, S2e: đủ cột; mỗi quỹ có đầu kỳ, tổng thu, tổng chi, cuối kỳ', () => {
    const sum = { openingQuantity: 10, openingValue: 1000, inQuantity: 0, inValue: 0, outQuantity: 2.5, outValue: 250, closingQuantity: 7.5, closingValue: 750 };
    expectAligned(householdStockSpec({
      product: { id: 'p', code: 'VT1', name: 'Dây', unit: 'm', account: '156' }, from: base.from, to: base.to, uncosted: 0, sum,
      rows: [{ date: '2026-05-01', code: 'XK1', link: 'v', description: 'Giao', counterAccount: '632', unitCost: 100, inQuantity: 0, inValue: 0, outQuantity: 2.5, outValue: 250, balanceQuantity: 7.5, balanceValue: 750 }],
    }));
    const d: HouseholdMoneyView = {
      ...base, form: 'S2e-HKD', setup: setup(),
      accounts: [
        { id: 'b', type: 'NGAN_HANG', name: 'TK chính', bankName: 'VCB', accountNumber: '0123', opening: 5, received: 0, paid: 0, closing: 5, rows: [] },
        { id: 't', type: 'TIEN_MAT', name: 'Quỹ', bankName: null, accountNumber: null, opening: 10, received: 7, paid: 2, closing: 15, rows: [{ date: '2026-05-01', id: 'x', code: 'PT1', description: 'Thu', received: 7, paid: 0 }] },
      ],
    };
    const s = householdMoneySpec(d);
    expectAligned(s);
    expect(words(s)).toEqual([
      ['Tiền mặt'], ['Quỹ'], ['Tiền mặt đầu kỳ', 10, null], ['PT1', '01/05/2026', 'Thu', 7, null], ['Tổng tiền thu vào trong kỳ', 7, null], ['Tổng tiền chi ra trong kỳ', null, 2], ['Tiền mặt tồn cuối kỳ', 15, null],
      ['Tiền gửi không kỳ hạn'], ['Ngân hàng VCB · 0123'], ['Tiền gửi đầu kỳ', 5, null], ['Tổng gửi vào trong kỳ', 0, null], ['Tổng tiền rút ra trong kỳ', null, 0], ['Tiền gửi cuối kỳ', 5, null],
    ]);
  });

  it('file Excel: nhãn gộp nằm ở cột diễn giải, số tiền đúng cột', () => {
    const sheet = householdSheet(householdRevenueSpec(revenue('S2b-HKD')));
    expect(sheet.columns.map((c) => c.header)).toEqual(['Chứng từ: Số hiệu', 'Chứng từ: Ngày, tháng', 'Diễn giải', 'Số tiền']);
    expect(sheet.rows[1]).toEqual(['DH1', '01/05/2026', 'Bán hàng cho A', 900]);
    expect(sheet.rows[2]).toEqual([null, null, 'Tổng cộng (1)', 900]);
    expect(sheet.rows.every((r) => r.length === 4)).toBe(true);
  });

  it('tiêu đề cột hai tầng', () => {
    const h = bookHeader(householdRevenueSpec(revenue('S2b-HKD')).columns);
    expect(h.top).toEqual([{ text: 'Chứng từ', colspan: 2, rowspan: 1 }, { text: 'Diễn giải', colspan: 1, rowspan: 2 }, { text: 'Số tiền', colspan: 1, rowspan: 2 }]);
    expect(h.bottom.map((c) => c.text)).toEqual(['Số hiệu', 'Ngày, tháng']);
  });
});
