import { IncomeStatementTt133View } from '../../core/models/statements.models';
import { formatVnd } from '../format.util';
import { CitReturnSource } from '../print/tax/cit-return.rules';
import { HtkkError, HtkkFile, HtkkForm, HtkkTaxpayer, XmlNode, htkkDocument, htkkFileName } from './htkk-xml';

/** HTKK 5.9.0 chưa có 03/TNDN theo Thông tư 89/2026: tờ quyết toán năm vẫn là mẫu Thông tư 80/2021. */
export const CIT_FORM: HtkkForm = {
  code: '892',
  name: 'TỜ KHAI QUYẾT TOÁN THUẾ THU NHẬP DOANH NGHIỆP (Mẫu số 03/TNDN)',
  basis: '(Ban hành kèm theo Thông tư số 80/2021/TT-BTC ngày 29 tháng 9 năm 2021 của Bộ trưởng Bộ Tài chính)',
  version: '2.9.4',
};

const zeros = (...codes: string[]): XmlNode[] => codes.map((c) => [c, 0]);

/**
 * File 03/TNDN cho HTKK từ lần quyết toán năm, kèm phụ lục 03-1A (HTKK bắt buộc khi [A1] khác 0) từ báo cáo kết quả kinh doanh.
 * Mã chỉ tiêu theo mẫu Thông tư 80, khác bản in 03/TNDN của phần mềm (bản in theo Thông tư 89).
 */
export function citReturnFile(year: number, a: CitReturnSource, income: IncomeStatementTt133View, taxpayer: HtkkTaxpayer, today: string): HtkkFile {
  const r = Math.round;
  const a1 = r(a.accountingProfit), b4 = r(a.addbacks), c2 = r(a.deductions), c3a = r(a.lossUsed);
  const b13 = a1 + b4;
  const c4 = b13 - c2 - c3a;
  const c6 = Math.max(0, c4);
  const listed = [15, 17, 20].includes(a.rate); // mức thuế suất [C7] chọn được; mức khác ghi [C8], [C8a]
  const tax = r(a.taxCumulative), paid = r(a.taxPrior);
  if ([b4, c2, c3a, tax, paid].some((v) => v < 0)) throw new HtkkError('Lần quyết toán có số âm ở ô HTKK không nhận số âm. Lập trực tiếp trên HTKK.');
  const obligation = (code: string, value: number): XmlNode => [code, [['soKK', value], ['tieuMuc1052', value], ...zeros('tieuMuc1056', 'tieuMuc1057', 'tieuMuc1099')]];

  const main: XmlNode[] = [
    ['Header', [
      ['kyTaiChinh_Tu', `01/01/${year}`], ['kyTaiChinh_Den', `31/12/${year}`], ['ma_THQuyetToan', '01'], ['ten_THQuyetToan', 'QT định kỳ'],
      ['ct04_ma', ''], ['ct04_ten', ''], ['ct05', 0],
    ]],
    ['ctA1', a1],
    ['ctB1', b4], ...zeros('ctB2', 'ctB3'), ['ctB4', b4], ...zeros('ctB5', 'ctB6', 'ctB7', 'ctB8', 'ctB9', 'ctB10', 'ctB11', 'ctB12'),
    ['ctB13', b13], ['ctB14', b13], ['ctB15', 0],
    ['ctC1', b13], ['ctC2', c2],
    ['dsThMienThue', [['thMienThue', [['ma_loaiMien', ''], ['ten_loaiMien', ''], ['ctC2_soThuNhap', c2]], 'id="ID_1"']]],
    ['ctC3', c3a], ['ctC3a', c3a], ['ctC3b', 0], ['ctC4', c4], ['ctC5', 0], ['ctC6', c6],
    ['ctC7_thuNhap', listed ? c6 : 0], ['ctC7_tenThueSuat', `+ Thu nhập tính thuế áp dụng thuế suất ${listed ? a.rate : 20}%`], ['ctC7_thueSuat', String(listed ? a.rate : 20)],
    ['ctC8', listed ? 0 : c6], ['ctC8a', listed ? 0 : a.rate],
    ['ctC9', tax], ...zeros('ctC10', 'ctC11', 'ctC12', 'ctC13', 'ctC14', 'ctC15', 'ctC16'), ['ctC17', tax],
    ...zeros('ctD1', 'ctD2', 'ctD3', 'ctD4', 'ctD5', 'ctD6', 'ctD7', 'ctD8'),
    ['ctE', tax], ['ctE1', tax], ...zeros('ctE2', 'ctE3', 'ctE4', 'ctE5', 'ctE6'),
    ['ctG', paid], ['thueTNDN_tamnop_sxkd', paid], ['ctG1', 0], ['ctG2', paid], ...zeros('thueTNDN_tamnop_cnbds', 'ctG3', 'ctG4', 'ctG5'),
    ['ctH1', tax - paid], ...zeros('ctH2', 'ctH3'),
    ['ctI', tax - paid], ['ctI1', tax - paid], ['ctI2', 0],
    ['NghiaVuThue', [
      obligation('CtE1', tax), ['CtE2', zeros('soKK', 'tieuMuc1053')], obligation('CtE5', 0),
      ['tong1052', tax], ...zeros('tong1056', 'tong1057', 'tong1053'),
    ]],
  ];

  const annex = businessResult(income);
  const warnings = [
    `[G2] đang là ${formatVnd(paid)}, bằng thuế đã tạm tính các quý. Sửa thành số thực nộp; nộp thừa năm trước ghi ở [G1].`,
    'Chọn ngành nghề có tỷ lệ doanh thu cao nhất ([04], [05]) trong HTKK.',
    'Phụ lục 03-1A: chi phí bán hàng gộp vào chi phí quản lý [15], giảm trừ doanh thu gộp vào [09], doanh thu xuất khẩu [05] và lãi tiền gửi [11] để 0. Tách lại nếu có.',
  ];
  if (c2) warnings.push(`Chọn loại thu nhập miễn thuế cho ${formatVnd(c2)} ở [C2]. Nếu là khoản giảm khác thì chuyển sang [B9] đến [B12].`);
  if (c3a) warnings.push('Có chuyển lỗ: lập thêm phụ lục 03-2 trong HTKK.');
  if (annex.profit !== a1) {
    warnings.push(`Lợi nhuận trên báo cáo kết quả kinh doanh (${formatVnd(annex.profit)}) khác số đã quyết toán (${formatVnd(a1)}). Sổ đã đổi sau khi quyết toán: huỷ và quyết toán lại trước khi nộp.`);
  }
  const period = { kind: 'Y', n: 1, year, from: `${year}-01-01`, to: `${year}-12-31` } as const;
  return {
    xml: htkkDocument({ form: CIT_FORM, period, taxpayer, today, oldHeader: true, main, annexes: [annex.node] }),
    fileName: htkkFileName('03TNDN', period, taxpayer.taxCode),
    warnings,
  };
}

/** Phụ lục 03-1A/TNDN từ B02-DNN. TT133 không tách chi phí bán hàng khỏi chi phí quản lý (mã 24). */
function businessResult(income: IncomeStatementTt133View): { node: XmlNode; profit: number } {
  const of = (code: string) => Math.round(income.lines.find((l) => l.code === code)?.amount ?? 0);
  const revenue = of('01'), deductions = of('02'), finance = of('21'), cogs = of('11'), management = of('24'), financeCost = of('22');
  const interest = of('23'), otherIncome = of('31'), otherCost = of('32');
  if ([revenue, deductions, finance, interest, otherIncome, otherCost].some((v) => v < 0)) {
    throw new HtkkError('Báo cáo kết quả kinh doanh có doanh thu hoặc chi phí khác đang âm, phụ lục 03-1A không nhận số âm. Kiểm tra lại sổ.');
  }
  const cost = cogs + management;
  const operating = revenue - deductions + finance - cost - financeCost;
  const profit = operating + otherIncome - otherCost;
  return {
    profit,
    node: ['PLuc_03_1A_TNDN', [
      ['ct04', revenue], ['ct05', 0], ['ct06', deductions], ['ct07', 0], ['ct08', 0], ['ct09', deductions], ['ct10', finance], ['ct11', 0],
      ['ct12', cost], ['ct13', cogs], ['ct14', 0], ['ct15', management], ['ct16', financeCost], ['ct17', interest], ['ct18', operating],
      ['ct19', otherIncome], ['ct20', otherCost], ['ct21', otherIncome - otherCost], ['ct22', profit],
    ]],
  };
}
