import { describe, expect, it } from 'vitest';
import { VatSummaryView } from '../../core/models/books-vat.models';
import { IncomeStatementTt133View } from '../../core/models/statements.models';
import { CitReturnSource } from '../print/tax/cit-return.rules';
import { citReturnFile } from './cit-return.xml';
import { HtkkAreas, HtkkPeriod, officesFor, taxpayerOf } from './htkk-xml';
import { vatReturnFile } from './vat-return.xml';

const areas: HtkkAreas = {
  source: 'test',
  offices: [['82500', 'Chi cục Thuế doanh nghiệp lớn'], ['70100', 'Thuế Thành phố A'], ['70101', 'Thuế cơ sở 1 Thành phố A']],
  national: ['82500'],
  provinces: [['701', 'Thành phố A', '70100']],
  wards: [['70101001', 'Phường Một', '701', '70101']],
};
const company = { name: 'Công ty "X" & <Y>', taxCode: '0100000000', address: 'Số 1\n  Đường A' };
const payer = taxpayerOf(company, { wardCode: '70101001', officeCode: '70101', signer: 'Nguyễn Văn A' }, areas);
const Q4: HtkkPeriod = { kind: 'Q', n: 4, year: 2026, from: '2026-10-01', to: '2026-12-31' };
const TODAY = '2027-01-20';

const summary = (over: Partial<VatSummaryView> = {}): VatSummaryView => ({
  from: Q4.from, to: Q4.to,
  output: {
    buckets: [{ rate: 0, taxable: 1000, vat: 0 }, { rate: 5, taxable: 2000, vat: 100 }, { rate: 8, taxable: 50_000, vat: 4000 }, { rate: 10, taxable: 3000, vat: 300 }],
    taxable: 56_000, vat: 4400, invoices: 4,
  },
  input: { buckets: [{ rate: 8, taxable: 10_000, vat: 800 }, { rate: 10, taxable: 4000, vat: 400 }], taxable: 14_000, vat: 1200, invoices: 3, uninvoicedVat: 0, uninvoicedCount: 0 },
  carryForward: 200, payable: 3000, carryOver: 0,
  reconciliation: { outputVatLedger: 0, outputVatInvoiced: 0, outputDifference: 0, inputVatLedger: 0, inputVatListed: 0, inputDifference: 0 },
  ...over,
});

const doc = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
const text = (d: Document, tag: string) => d.getElementsByTagName(tag)[0]?.textContent;
const num = (d: Document, tag: string) => Number(text(d, tag));

describe('taxpayerOf / officesFor', () => {
  it('gợi ý thuế cơ sở trước, rồi thuế tỉnh, rồi chi cục toàn quốc', () => {
    expect(officesFor('70101001', areas).map((o) => o[0])).toEqual(['70101', '70100', '82500']);
    expect(officesFor('', areas)).toEqual([]);
  });

  it('từ chối khi thiếu hoặc sai mã số thuế, phường/xã, cơ quan thuế', () => {
    const f = { wardCode: '70101001', officeCode: '70101' };
    expect(() => taxpayerOf({ ...company, taxCode: '' }, f, areas)).toThrow('Thiếu tên công ty');
    expect(() => taxpayerOf({ ...company, taxCode: '0100000000001' }, f, areas)).toThrow('không đúng dạng');
    expect(() => taxpayerOf(company, { ...f, wardCode: '1' }, areas)).toThrow('phường/xã');
    expect(() => taxpayerOf(company, { ...f, officeCode: '1' }, areas)).toThrow('cơ quan thuế');
  });
});

describe('vatReturnFile', () => {
  const file = vatReturnFile(summary(), Q4, payer, TODAY);
  const d = doc(file.xml);

  it('đầu file: mã tờ khai, phiên bản, kỳ, người nộp thuế', () => {
    expect(d.documentElement.namespaceURI).toBe('http://kekhaithue.gdt.gov.vn/TKhaiThue');
    expect([text(d, 'maTKhai'), text(d, 'pbanTKhaiXML'), text(d, 'kieuKy'), text(d, 'kyKKhai')]).toEqual(['2032', '3.0.9', 'Q', '4/2026']);
    expect([text(d, 'kyKKhaiTuNgay'), text(d, 'kyKKhaiDenNgay')]).toEqual(['01/10/2026', '31/12/2026']);
    expect(text(d, 'tenNNT')).toBe('Công ty "X" & <Y>');
    expect(text(d, 'dchiNNT')).toBe('Số 1 Đường A');
    expect([text(d, 'maXaNNT'), text(d, 'maTinhNNT'), text(d, 'maCQTNoiNop')]).toEqual(['70101001', '701', '70101']);
    expect(file.fileName).toBe('0100000000-01GTGT-Q4-2026.xml');
  });

  it('8% cộng vào [32], [33]; phụ lục giảm thuế khớp phép kiểm tra của HTKK', () => {
    expect([num(d, 'ct32'), num(d, 'ct33')]).toEqual([53_000, 4300]);
    expect(num(d, 'tongCongThueGTGTDuocGiam')).toBe(1000);
    expect(num(d, 'ct33')).toBe(num(d, 'ct32') * 0.1 - num(d, 'tongCongThueGTGTDuocGiam'));
    expect(num(d, 'ct9')).toBe(1000 - 800);
    // Cấu trúc của HTKK ghi thuộc tính này là ID viết hoa ở phụ lục, khác các phần khác.
    expect(d.getElementsByTagName('BangKeTenHHDV')[0].getAttribute('ID')).toBe('ID_1');
  });

  it('các công thức của mẫu', () => {
    expect(num(d, 'ct27')).toBe(num(d, 'ct29') + num(d, 'ct30') + num(d, 'ct32'));
    expect(num(d, 'ct28')).toBe(num(d, 'ct31') + num(d, 'ct33'));
    expect(num(d, 'ct36')).toBe(4400 - 1200);
    expect([num(d, 'ct40a'), num(d, 'ct40'), num(d, 'ct41'), num(d, 'ct43')]).toEqual([3000, 3000, 0, 0]);
    expect(num(d, 'ct21')).toBe(0);
  });

  it('còn được khấu trừ thì vào [41], [43]; không có 8% thì không có phụ lục', () => {
    const s = summary({ output: { buckets: [{ rate: 10, taxable: 1000, vat: 100 }], taxable: 1000, vat: 100, invoices: 1 } });
    s.input.buckets = [{ rate: 10, taxable: 4000, vat: 400 }];
    s.input.taxable = 4000;
    s.input.vat = 400;
    const x = doc(vatReturnFile(s, Q4, payer, TODAY).xml);
    expect([num(x, 'ct40a'), num(x, 'ct41'), num(x, 'ct43')]).toEqual([0, 500, 500]);
    expect(x.getElementsByTagName('PLuc')).toHaveLength(0);
  });

  it('kỳ không phát sinh thì đánh dấu [21]', () => {
    const s = summary({ carryForward: 0 });
    s.output = { buckets: [], taxable: 0, vat: 0, invoices: 0 };
    s.input = { ...s.input, buckets: [], taxable: 0, vat: 0, invoices: 0 };
    expect(num(doc(vatReturnFile(s, Q4, payer, TODAY).xml), 'ct21')).toBe(1);
  });

  it('từ chối kỳ trước 10/2026 và thuế suất không có ô trên mẫu', () => {
    expect(() => vatReturnFile(summary(), { kind: 'Q', n: 3, year: 2026, from: '2026-07-01', to: '2026-09-30' }, payer, TODAY)).toThrow('quý 4/2026');
    const s = summary();
    s.output.buckets.push({ rate: -1, taxable: 10, vat: 1 });
    expect(() => vatReturnFile(s, Q4, payer, TODAY)).toThrow('không rõ');
  });
});

describe('citReturnFile', () => {
  const amounts: Record<string, number> = { '01': 10_000, '02': 500, '11': 6000, '21': 200, '22': 300, '23': 250, '24': 1000, '31': 50, '32': 150 };
  const income = (over: Record<string, number> = {}) => ({
    from: '', to: '', priorFrom: '', priorTo: '', unmapped: [],
    lines: Object.entries({ ...amounts, ...over }).map(([code, amount]) => ({ code, label: '', level: 0, amount })),
  }) satisfies IncomeStatementTt133View;
  // Lợi nhuận: 10.000 − 500 + 200 − 7.000 − 300 + 50 − 150 = 2.300
  const cit = (over: Partial<CitReturnSource> = {}): CitReturnSource =>
    ({ accountingProfit: 2300, addbacks: 400, deductions: 100, lossUsed: 600, taxableIncome: 2000, rate: 17, taxCumulative: 340, taxPrior: 300, ...over });

  it('mẫu Thông tư 80, các chỉ tiêu và phụ lục 03-1A', () => {
    const f = citReturnFile(2026, cit(), income(), payer, TODAY);
    const d = doc(f.xml);
    expect([text(d, 'maTKhai'), text(d, 'pbanTKhaiXML'), text(d, 'kieuKy'), text(d, 'kyKKhai')]).toEqual(['892', '2.9.4', 'Y', '2026']);
    expect(text(d, 'phuongXa')).toBe('Phường Một');
    expect([num(d, 'ctA1'), num(d, 'ctB13'), num(d, 'ctC4'), num(d, 'ctC6')]).toEqual([2300, 2700, 2000, 2000]);
    expect([num(d, 'ctC7_thuNhap'), text(d, 'ctC7_thueSuat'), num(d, 'ctC8')]).toEqual([2000, '17', 0]);
    expect([num(d, 'ctE'), num(d, 'ctG'), num(d, 'ctH1'), num(d, 'ctI1'), num(d, 'tong1052')]).toEqual([340, 300, 40, 40, 340]);
    expect([num(d, 'ct18'), num(d, 'ct22')]).toEqual([2400, 2300]);
    expect(f.warnings.some((w) => w.includes('khác số đã quyết toán'))).toBe(false);
  });

  it('thuế suất khác 15, 17, 20 vào [C8], [C8a]; năm lỗ thì [C4] âm, [C6] = 0', () => {
    const d = doc(citReturnFile(2026, cit({ rate: 32 }), income(), payer, TODAY).xml);
    expect([num(d, 'ctC7_thuNhap'), num(d, 'ctC8'), num(d, 'ctC8a')]).toEqual([0, 2000, 32]);
    const loss = doc(citReturnFile(2026, cit({ accountingProfit: -2300, addbacks: 0, deductions: 0, lossUsed: 0, taxCumulative: 0 }), income(), payer, TODAY).xml);
    expect([num(loss, 'ctC4'), num(loss, 'ctC6'), num(loss, 'ctI')]).toEqual([-2300, 0, -300]);
  });

  it('báo khi sổ đã đổi sau lần quyết toán', () => {
    expect(citReturnFile(2026, cit(), income({ '24': 1100 }), payer, TODAY).warnings.some((w) => w.includes('khác số đã quyết toán'))).toBe(true);
  });
});
