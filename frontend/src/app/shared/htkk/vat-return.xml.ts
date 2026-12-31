import { TaxBucket, VatSummaryView } from '../../core/models/books-vat.models';
import { formatVnd } from '../format.util';
import { HtkkError, HtkkFile, HtkkForm, HtkkPeriod, HtkkTaxpayer, XmlNode, htkkDocument, htkkFileName } from './htkk-xml';

export const VAT_FORM: HtkkForm = {
  code: '2032',
  name: 'TỜ KHAI THUẾ GIÁ TRỊ GIA TĂNG (Mẫu số 01/GTGT)',
  basis: '(Kèm theo Thông tư số 89/2026/TT-BTC ngày 30 tháng 6 năm 2026 của Bộ trưởng Bộ Tài chính)',
  version: '3.0.9',
};
/** HTKK 5.9.0 chỉ mở mẫu 01/GTGT theo Thông tư 89 cho kỳ bắt đầu từ ngày này. */
export const VAT_FORM_FROM = '2026-10-01';

const pick = (bs: TaxBucket[], rate: number) =>
  bs.filter((b) => b.rate === rate).reduce((s, b) => ({ taxable: s.taxable + Math.round(b.taxable), vat: s.vat + Math.round(b.vat) }), { taxable: 0, vat: 0 });

/** Chỉ tiêu kèm hai ô "cơ quan thuế tính" và "giải trình", để như HTKK mặc định: 0 và trống. */
const withOffice = (code: string, value: number): XmlNode[] => [[code, value], [`${code}_Cqt`, 0], [`${code}_Ghichu`, '']];
const pair = (a: string, va: number, b: string, vb: number, note: string): XmlNode[] => [[a, va], [`${a}_Cqt`, 0], [b, vb], [`${b}_Cqt`, 0], [note, '']];

/**
 * File 01/GTGT (Thông tư 89/2026) cho HTKK. Hàng 8% theo cách kê khai của HTKK: giá trị và thuế thực thu cộng vào [32], [33], phần
 * 2% được giảm ghi ở phụ lục PL 204/2025/QH15 (HTKK kiểm tra [33] = [32] × 10% − [08] của phụ lục).
 */
export function vatReturnFile(s: VatSummaryView, period: HtkkPeriod, taxpayer: HtkkTaxpayer, today: string): HtkkFile {
  if (period.from < VAT_FORM_FROM) {
    throw new HtkkError('HTKK chỉ nhận mẫu 01/GTGT theo Thông tư 89/2026 từ kỳ tháng 10 hoặc quý 4/2026. Kỳ trước đó lập trực tiếp trên HTKK.');
  }
  const out = s.output.buckets;
  const odd = out.filter((b) => ![0, 5, 8, 10].includes(b.rate) && (Math.round(b.taxable) !== 0 || Math.round(b.vat) !== 0));
  if (odd.length) {
    throw new HtkkError(`Hoá đơn bán ra có thuế suất ${odd.map((b) => (b.rate < 0 ? 'không rõ' : `${b.rate}%`)).join(', ')}, tờ khai không có ô để ghi. Sửa hoá đơn hoặc lập trên HTKK.`);
  }
  const r0 = pick(out, 0), r5 = pick(out, 5), r8 = pick(out, 8), r10 = pick(out, 10);
  const in8 = pick(s.input.buckets, 8);
  const ct22 = Math.max(0, Math.round(s.carryForward));
  const ct23 = Math.round(s.input.taxable), ct24 = Math.round(s.input.vat), ct25 = ct24;
  const ct29 = r0.taxable, ct30 = r5.taxable, ct31 = r5.vat;
  const ct32 = r10.taxable + r8.taxable, ct33 = r10.vat + r8.vat;
  const ct27 = ct29 + ct30 + ct32, ct28 = ct31 + ct33;
  if (ct27 < 0 || ct28 < 0) throw new HtkkError('Doanh thu hoặc thuế bán ra trong kỳ đang âm, HTKK không nhận số âm ở [27], [28]. Lập trực tiếp trên HTKK.');
  const ct36 = ct28 - ct25;
  const due = ct36 - ct22;
  const ct40a = Math.max(0, due), ct41 = Math.max(0, -due);
  const active = [s.output.invoices, s.input.invoices, ct23, ct24, ct27, ct28].some((v) => v !== 0);

  const main: XmlNode[] = [
    ['ma_NganhNghe', '00'], ['ten_NganhNghe', 'Hoạt động sản xuất kinh doanh thông thường'], ['tieuMucHachToan', '1701'],
    ['Header', [
      ['ct09', ''], ['ct10', ''],
      ['DiaChiHDSXKDKhacTinhNDTSC', [['ct11a_phuongXa_ma', ''], ['ct11a_phuongXa_ten', ''], ['ct11c_tinhTP_ma', ''], ['ct11c_tinhTP_ten', '']]],
    ]],
    ...withOffice('ct21', active ? 0 : 1),
    ...withOffice('ct22', ct22),
    ['GiaTriVaThueGTGTHHDVMuaVao', pair('ct23', ct23, 'ct24', ct24, 'ct23_24_Ghichu')],
    ['HangHoaDichVuNhapKhau', [['ct23a', 0], ['ct24a', 0]]],
    ...withOffice('ct25', ct25),
    ...withOffice('ct26', 0),
    ['HHDVBRaChiuThueGTGT', [['ct27', ct27], ['ct28', ct28]]],
    ...withOffice('ct29', ct29),
    ['HHDVBRaChiuTSuat5', pair('ct30', ct30, 'ct31', ct31, 'ct30_31_Ghichu')],
    ['HHDVBRaChiuTSuat10', pair('ct32', ct32, 'ct33', ct33, 'ct32_33_Ghichu')],
    ...withOffice('ct32a', 0),
    ['ct32b', 0],
    ...withOffice('ct34a', 0),
    ['TongDThuVaThueGTGTHHDVBRa', [['ct34', ct27], ['ct35', ct28]]],
    ['ct36', ct36], ['ct37', 0], ['ct38', 0],
    ...withOffice('ct39a', 0),
    ['ct40a', ct40a],
    ...withOffice('ct40b', 0),
    ['ct40', ct40a], ['ct41', ct41],
    ...withOffice('ct42', 0),
    ['ct43', ct41],
  ];

  const warnings = [
    `[22] đang là ${formatVnd(ct22)}, tính từ sổ cái${period.from.endsWith('-01-01') ? ' (kỳ đầu năm luôn ra 0)' : ''}. Đối chiếu với [43] của tờ khai kỳ trước.`,
    'Hàng nhập khẩu [23a], [24a], hàng không chịu thuế [26], điều chỉnh [37], [38] để 0. Có phát sinh thì điền thêm trong HTKK.',
  ];
  if (r0.taxable) warnings.push('Hàng 0% trong phần mềm được ghi vào [29]. Nếu có hàng không chịu thuế thì chuyển sang [26].');
  const annexes: XmlNode[] = [];
  if (r8.taxable || r8.vat || in8.taxable || in8.vat) {
    annexes.push(reducedRateAnnex(r8, in8));
    warnings.push('Phụ lục giảm thuế 8% (PL 204/2025/QH15) đang gộp thành một dòng. Ghi lại tên từng loại hàng hoá, dịch vụ trong HTKK.');
  }
  if (s.input.uninvoicedCount) warnings.push(`${s.input.uninvoicedCount} khoản mua vào chưa có hoá đơn, chưa tính vào [23], [24], [25].`);
  return {
    xml: htkkDocument({ form: VAT_FORM, period, taxpayer, today, oldHeader: false, main, annexes }),
    fileName: htkkFileName('01GTGT', period, taxpayer.taxCode),
    warnings,
  };
}

function reducedRateAnnex(sold: { taxable: number; vat: number }, bought: { taxable: number; vat: number }): XmlNode {
  const reduced = Math.round(sold.taxable * 0.02);
  const parts: XmlNode[] = [];
  if (bought.taxable || bought.vat) {
    parts.push(['HH_DV_MuaVaoTrongKy', [
      ['BangKeTenHHDV', [['tenHHDVMuaVao', 'Hàng hoá, dịch vụ mua vào thuế suất 8%'], ['giaTriHHDVMuaVao', bought.taxable], ['thueGTGTHHDV', bought.vat]], 'ID="ID_1"'],
      ['tongCongGiaTriHHDVMuaVao', bought.taxable], ['tongCongThueGTGTHHDV', bought.vat],
    ]]);
  }
  if (sold.taxable || sold.vat) {
    parts.push(['HH_DV_BanRaTrongKy', [
      ['BangKeTenHHDV', [['tenHHDV', 'Hàng hoá, dịch vụ bán ra thuế suất 8%'], ['giaTriHHDV', sold.taxable], ['thueSuatTheoQuyDinh', 10], ['thueSuatSauGiam', 8], ['thueGTGTDuocGiam', reduced]], 'ID="ID_1"'],
      ['tongCongGiaTriHHDV', sold.taxable], ['tongCongThueGTGTDuocGiam', reduced],
    ]]);
  }
  return ['PL_NQ142_GTGT', [...parts, ['ChenhLech', [['ct9', reduced - bought.vat]]]]];
}
