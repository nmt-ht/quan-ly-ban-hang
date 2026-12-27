import { describe, expect, it } from 'vitest';
import { DEFAULT_EXEMPT, DEFAULT_GROUPS, TaxSetup, expenseKeyOf, incomeTax, methodOf, overBand, pitBases, reduced, revenueTaxes, splitDelivery, suggestedBand, taxGroupOf } from './household.rules.js';

const TY = 1_000_000_000;
const setup = (over: Partial<TaxSetup> = {}): TaxSetup => ({ band: 'DEN_3_TY', method: 'DOANH_THU', exemptRevenue: DEFAULT_EXEMPT, exemptGroup: null, groups: DEFAULT_GROUPS, incomeRate: 15, pitReduction: 0, ...over });

describe('sổ hộ kinh doanh', () => {
  it('mức doanh thu: đúng mốc thì còn ở mức dưới, vượt mốc sang mức trên', () => {
    expect([TY, TY + 1, 3 * TY, 3 * TY + 1, 50 * TY, 50 * TY + 1].map((r) => suggestedBand(r, TY))).toEqual(['MIEN', 'DEN_3_TY', 'DEN_3_TY', 'DEN_50_TY', 'DEN_50_TY', 'TREN_50_TY']);
    expect([overBand('MIEN', TY, TY), overBand('MIEN', TY + 1, TY), overBand('DEN_50_TY', 2 * TY, TY)]).toEqual([null, 'DEN_3_TY', null]);
  });

  it('trên 3 tỷ luôn tính theo thu nhập, mức miễn thuế không có cách tính', () => {
    expect([methodOf('MIEN', 'DOANH_THU'), methodOf('DEN_3_TY', null), methodOf('DEN_3_TY', 'THU_NHAP'), methodOf('DEN_50_TY', 'DOANH_THU')]).toEqual([null, 'DOANH_THU', 'THU_NHAP', 'THU_NHAP']);
  });

  it('mức miễn thuế trừ một lần: ngành tỷ lệ cao trước, hoặc ngành đã chọn', () => {
    const rev = { PHAN_PHOI: 1.2 * TY, SAN_XUAT: 0.6 * TY };
    expect(pitBases(setup(), rev)).toMatchObject({ SAN_XUAT: 0, PHAN_PHOI: 0.8 * TY });
    expect(pitBases(setup({ exemptGroup: 'PHAN_PHOI' }), rev)).toMatchObject({ PHAN_PHOI: 0.2 * TY, SAN_XUAT: 0.6 * TY });
  });

  it('thuế theo doanh thu: GTGT trên toàn bộ, TNCN trên phần vượt; các quý cộng lại bằng cả năm', () => {
    // Quý I 800 triệu, quý II 700 triệu: năm 1,5 tỷ. GTGT 1% = 15 triệu; TNCN 0,5% × 500 triệu = 2,5 triệu.
    const q1 = revenueTaxes(setup(), {}, { PHAN_PHOI: 800_000_000 });
    const q2 = revenueTaxes(setup(), { PHAN_PHOI: 800_000_000 }, { PHAN_PHOI: 1_500_000_000 });
    expect(q1).toEqual([{ key: 'PHAN_PHOI', revenue: 800_000_000, vatRate: 1, vat: 8_000_000, pitRate: 0.5, pitBase: 0, pit: 0 }]);
    expect(q2).toEqual([{ key: 'PHAN_PHOI', revenue: 700_000_000, vatRate: 1, vat: 7_000_000, pitRate: 0.5, pitBase: 500_000_000, pit: 2_500_000 }]);
    const year = revenueTaxes(setup(), {}, { PHAN_PHOI: 1_500_000_000 })[0];
    expect([year.vat, year.pit]).toEqual([15_000_000, 2_500_000]);
  });

  it('miễn thuế thì không có thuế; theo thu nhập thì sổ doanh thu chỉ có GTGT', () => {
    expect(revenueTaxes(setup({ band: 'MIEN', method: null }), {}, { DICH_VU: 100 })).toEqual([{ key: 'DICH_VU', revenue: 100, vatRate: 0, vat: 0, pitRate: 0, pitBase: 0, pit: 0 }]);
    expect(revenueTaxes(setup({ band: 'DEN_50_TY' }), {}, { SAN_XUAT: 4 * TY })[0]).toMatchObject({ vat: 120_000_000, pit: 0, pitBase: 0 });
  });

  it('kỳ có trả hàng nhiều hơn bán thì thuế âm, cộng cả năm vẫn đúng', () => {
    expect(revenueTaxes(setup(), { PHAN_PHOI: 2 * TY }, { PHAN_PHOI: 1.9 * TY })[0]).toMatchObject({ revenue: -100_000_000, vat: -1_000_000, pitBase: -100_000_000, pit: -500_000 });
  });

  it('thuế theo thu nhập: lỗ không có thuế; phần được giảm', () => {
    expect([incomeTax(200_000_000, 17), incomeTax(-5, 17), reduced(34_000_000, 30), reduced(34_000_000, 0)]).toEqual([34_000_000, 0, 23_800_000, 34_000_000]);
  });

  it('xếp chi phí vào các dòng của mẫu S2c', () => {
    const key = (accountCode: string, refType: string | null) => expenseKeyOf({ accountCode, refType });
    expect([key('632', 'SalesOrderDelivery'), key('642', 'PayrollRun'), key('642', 'Depreciation'), key('641', 'PurchaseBill'), key('635', 'LoanEntry'), key('635', 'PaymentDiscount'), key('642', 'PrepaidAllocation'), key('642', null), key('811', null)])
      .toEqual(['a', 'b', 'c', 'd', 'dd', 'e', 'e', 'e', 'KHONG_TRU']);
    // Chọn riêng cho tài khoản mẹ thì áp cho tài khoản con, tài khoản con chọn riêng thì theo nó.
    const chosen = { 642: 'KHONG_TRU', 6421: 'd' } as const;
    expect([expenseKeyOf({ accountCode: '6422', refType: 'PayrollRun' }, chosen), expenseKeyOf({ accountCode: '64211', refType: null }, chosen)]).toEqual(['KHONG_TRU', 'd']);
  });

  it('ngành nghề của mặt hàng: chọn riêng trước, không thì theo loại hàng', () => {
    expect([['VAT_TU', null], ['THANH_PHAM', null], ['DICH_VU', null], ['DICH_VU', 'SAN_XUAT'], ['VAT_TU', 'LA_HOAC']].map(([type, taxGroup]) => taxGroupOf({ type: type!, taxGroup })))
      .toEqual(['PHAN_PHOI', 'SAN_XUAT', 'DICH_VU', 'SAN_XUAT', 'PHAN_PHOI']);
  });

  it('chia đợt giao theo ngành: tổng luôn bằng số ghi công nợ', () => {
    expect(splitDelivery(1001, [{ group: 'PHAN_PHOI', total: 600 }, { group: 'DICH_VU', total: 400 }], 'KHAC')).toEqual([{ group: 'PHAN_PHOI', amount: 601 }, { group: 'DICH_VU', amount: 400 }]);
    expect(splitDelivery(500, [], 'KHAC')).toEqual([{ group: 'KHAC', amount: 500 }]);
    expect(splitDelivery(0, [{ group: 'DICH_VU', total: 0 }], 'KHAC')).toEqual([]);
  });
});
