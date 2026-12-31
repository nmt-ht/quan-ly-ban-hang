import { PitView, PitYearView } from '../../core/models/payroll.models';
import { formatVnd } from '../format.util';
import { HtkkError, HtkkFile, HtkkForm, HtkkPeriod, HtkkTaxpayer, XmlNode, htkkDocument, htkkFileName } from './htkk-xml';

const BASIS = '(Kèm theo Thông tư số 89/2026/TT-BTC ngày 30 tháng 6 năm 2026 của Bộ trưởng Bộ Tài chính)';
export const PIT_FORM: HtkkForm = { code: '2036', name: 'TK khấu trừ thuế thu nhập cá nhân Mẫu 05/KK-TNCN (TT89/2026)', basis: BASIS, version: '3.0.9' };
export const PIT_YEAR_FORM: HtkkForm = { code: '2075', name: 'TỜ KHAI QUYẾT TOÁN THUẾ THU NHẬP CÁ NHÂN (Mẫu số 05/QTT-TNCN)', basis: BASIS, version: '3.0.9' };
/** HTKK 5.9.0 mở 05/KK-TNCN theo Thông tư 89 từ kỳ này, 05/QTT-TNCN từ năm 2026. */
export const PIT_FORM_FROM = '2026-10-01';
export const PIT_YEAR_FROM = 2026;

const TAX_CODE = /^(\d{10}|\d{12})$/;
const my = (period: string) => period.split('-').reverse().join('/');
const zeros = (from: number, to: number): XmlNode[] => Array.from({ length: to - from + 1 }, (_, i) => [`ct${from + i}`, 0]);
/** Ô để trống của kiểu số hoặc mã số thuế: XSD không nhận thẻ rỗng, phải ghi xsi:nil. */
const nil = (name: string): XmlNode => [name, '', 'xsi:nil="true"'];
const sum = <T>(rows: readonly T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);
/** "An, Bình và 3 người khác". */
const names = (list: string[]) => (list.length > 5 ? `${list.slice(0, 5).join(', ')} và ${list.length - 5} người khác` : list.join(', '));

/** File 05/KK-TNCN (tháng hoặc quý) từ các bảng lương đã chốt trong kỳ. Mọi nhân viên coi là cá nhân cư trú. */
export function pitReturnFile(d: PitView, period: HtkkPeriod, taxpayer: HtkkTaxpayer, today: string): HtkkFile {
  if (period.from < PIT_FORM_FROM) throw new HtkkError('HTKK chỉ nhận mẫu 05/KK-TNCN theo Thông tư 89/2026 từ kỳ tháng 10 hoặc quý 4/2026. Kỳ trước đó lập trực tiếp trên HTKK.');
  if (!d.rows.length) throw new HtkkError('Chưa chốt bảng lương nào trong kỳ này nên chưa có số để kê khai.');
  const t = d.total;
  const r = Math.round;
  const values: Record<string, number> = {
    ct15: t.people, ct16: d.contract.people,
    ct17: t.withheldPeople, ct18: t.withheldPeople,
    ct20: r(t.income), ct21: r(t.income),
    ct24: r(t.taxExempt), ct28: r(t.taxExempt),
    ct29: r(t.withheldIncome), ct30: r(t.withheldIncome),
    ct32: r(t.withheldTaxable), ct33: r(t.withheldTaxable),
    ct35: r(t.pit),
    ct42: r(t.pit), ct43: r(t.pit),
  };
  if (Object.values(values).some((v) => v < 0)) throw new HtkkError('Bảng lương trong kỳ có tổng thu nhập âm, HTKK không nhận số âm. Kiểm tra lại các khoản giảm trong bảng lương.');
  const main: XmlNode[] = [['mst_cu', taxpayer.taxCode], ['ct14', 'false'], ...zeros(15, 45).map(([code]): XmlNode => [code, values[code] ?? 0])];

  const first = Number(period.from.slice(5, 7)), last = Number(period.to.slice(5, 7));
  const missing = Array.from({ length: last - first + 1 }, (_, i) => `${period.year}-${String(first + i).padStart(2, '0')}`).filter((p) => !d.periods.includes(p));
  const warnings: string[] = [];
  if (missing.length) warnings.push(`Chưa chốt bảng lương tháng ${missing.map(my).join(', ')} nên số chưa đủ kỳ. Chốt lương rồi xuất lại nếu các tháng đó có trả lương.`);
  warnings.push('Số lấy theo kỳ lương đã chốt. Thuế TNCN kê khai theo tháng trả lương: nếu lương tháng cuối trả sang kỳ sau thì kế toán xem lại.');
  if (t.taxExempt) warnings.push(`Tiền làm thêm giờ được miễn thuế ${formatVnd(t.taxExempt)} ghi ở [28], không nằm trong [20].`);
  warnings.push('Mọi người đang được kê là cá nhân cư trú; [14] phân bổ cho tỉnh khác để trống. Sửa trong HTKK nếu khác.');
  return { xml: htkkDocument({ form: PIT_FORM, period, taxpayer, today, oldHeader: false, main, annexes: [] }), fileName: htkkFileName('05KK-TNCN', period, taxpayer.taxCode), warnings };
}

const RELATION: Record<string, [code: string, name: string]> = { CON: ['01', 'Con'], VO_CHONG: ['02', 'Vợ/chồng'], CHA_ME: ['03', 'Cha/mẹ'], KHAC: ['04', 'Khác'] };

/** File 05/QTT-TNCN cả năm kèm phụ lục 05-1 (luỹ tiến), 05-2 (khấu trừ toàn phần) và 05-3 (người phụ thuộc). */
export function pitYearFile(d: PitYearView, taxpayer: HtkkTaxpayer, today: string): HtkkFile {
  const { year, contract, casual } = d;
  if (year < PIT_YEAR_FROM) throw new HtkkError('HTKK chỉ nhận mẫu 05/QTT-TNCN theo Thông tư 89/2026 từ năm 2026. Năm trước đó lập trực tiếp trên HTKK.');
  if (!contract.length && !casual.length) throw new HtkkError(`Chưa chốt bảng lương nào của năm ${year}.`);
  const noTax = [...new Set([...contract, ...casual].filter((r) => !TAX_CODE.test(r.taxCode ?? '')).map((r) => r.name))];
  if (noTax.length) throw new HtkkError(`Mã số thuế cá nhân (10 hoặc 12 số) còn thiếu hoặc sai: ${names(noTax)}. Nhập ở Kế toán › Nhân viên.`);
  const noList = contract.filter((r) => r.missingDependents).map((r) => r.name);
  if (noList.length) throw new HtkkError(`Phụ lục 05-3 cần tên từng người phụ thuộc. Kê ở Kế toán › Nhân viên cho: ${names(noList)}.`);
  if ([...contract, ...casual].some((r) => r.income < 0)) throw new HtkkError('Có nhân viên tổng thu nhập cả năm bị âm. Kiểm tra lại các khoản giảm trong bảng lương.');

  const r = Math.round;
  const signed = contract.filter((c) => c.authorized);
  const withheldC = contract.filter((c) => c.withheld > 0), withheldK = casual.filter((c) => c.withheld > 0);
  const income = r(sum(contract, (c) => c.income) + sum(casual, (c) => c.income));
  const withheld = r(sum(contract, (c) => c.withheld) + sum(casual, (c) => c.withheld));
  const incomeWithheld = r(sum(withheldC, (c) => c.income) + sum(withheldK, (c) => c.income));
  const signedWithheld = r(sum(signed, (c) => c.withheld));
  const due = r(sum(signed, (c) => c.due));
  const waived = r(sum(signed.filter((c) => c.waived), (c) => c.remaining));
  const left = due - signedWithheld - waived;
  const dependents = contract.flatMap((c) => c.dependents.map((x) => ({ ...x, payer: c })));

  const main: XmlNode[] = [
    ['mst_cu', taxpayer.taxCode],
    ['Header', [['toChucCoQTTTheoUyQuyen', 'false'], ['ma_THQuyetToan', '01'], ['ten_THQuyetToan', 'QT định kỳ'], ['hanNop', '']]],
    ['NVuKhauTruThue', [
      ['ct15', d.people], ['ct16', contract.length], ['ct17', withheldC.length + withheldK.length], ['ct18', withheldC.length + withheldK.length], ['ct19', 0], ['ct20', 0],
      ['ct21', dependents.length], ['ct22', income], ['ct23', income], ...zeros(24, 29),
      ['ct30', incomeWithheld], ['ct31', incomeWithheld], ['ct32', 0], ['ct33', withheld], ['ct34', withheld], ['ct35', 0], ['ct36', 0],
    ]],
    ['NVuQToanThay', [
      ['ct37', signed.length], ['ct38', signedWithheld], ['ct39', 0], ['ct40', due], ['ct41', waived], ['ct42', 0], ['ct43', 0],
      ['ct44', Math.max(0, left)], ['ct45', Math.max(0, -left)],
    ]],
  ];

  const annexes: XmlNode[] = [];
  if (contract.length) annexes.push(contractAnnex(contract));
  if (casual.length) annexes.push(casualAnnex(casual));
  if (dependents.length) {
    annexes.push(['PLuc_05_3_BK_QTT', dependents.map((x, i): XmlNode => ['BKeTTinNPT', [
      ['ct07', x.payer.name], ['ct08', x.payer.taxCode!], ['ct8a', 'false'], ['ct09', x.name], ['ct10', x.birthDate], ['ct11', x.taxCode],
      ['ct12_ma', ''], ['ct12_ten', ''], ['ct13', ''], ['ct14_ma', RELATION[x.relation][0]], ['ct14_ten', RELATION[x.relation][1]], ['ct15', my(x.from)], ['ct16', my(x.to)],
    ], `id="ID_${i + 1}"`])]);
  }

  const warnings: string[] = [];
  if (d.missingPeriods.length) warnings.push(`Chưa chốt bảng lương tháng ${d.missingPeriods.map(my).join(', ')}. Các tháng đó có trả lương thì chốt rồi xuất lại.`);
  warnings.push(signed.length
    ? `${signed.length} người uỷ quyền quyết toán. Chỉ nhận uỷ quyền của người đủ điều kiện và có giấy uỷ quyền.`
    : 'Chưa đánh dấu ai uỷ quyền quyết toán nên phần II của tờ khai bằng 0.');
  warnings.push('Khoản đóng góp từ thiện, quỹ hưu trí tự nguyện và thuế khấu trừ ở nơi khác không có trong bảng lương. Có thì điền thêm trong HTKK.');
  if (contract.some((c) => c.taxExempt)) warnings.push('Tiền làm thêm giờ được miễn thuế ghi ở [57] của phụ lục 05-1.');
  if (casual.some((c) => c.taxExempt)) warnings.push('Người thời vụ có tiền làm thêm giờ được miễn thuế: phụ lục 05-2 không có ô riêng, phần này không nằm trong thu nhập chịu thuế.');
  const period = { kind: 'Y', n: 1, year, from: `${year}-01-01`, to: `${year}-12-31` } as const;
  return { xml: htkkDocument({ form: PIT_YEAR_FORM, period, taxpayer, today, oldHeader: false, main, annexes }), fileName: htkkFileName('05QTT-TNCN', period, taxpayer.taxCode), warnings };
}

function contractAnnex(rows: PitYearView['contract']): XmlNode {
  const r = Math.round;
  const total = (f: (c: PitYearView['contract'][number]) => number) => r(sum(rows, f));
  const exempt = rows.filter((c) => c.taxExempt > 0);
  return ['PLuc_05_1_BK_QTT', [
    ['CNTienCongTienLuong', [
      ...rows.map((c, i): XmlNode => ['BKeCTietCNhan', [
        ['ct07', c.name], ['ct08', c.taxCode!], ['ct08a', 'false'], ['ct09a_ma', ''], ['ct09a_ten', ''], ['ct09', ''], ['ct10', String(c.authorized)], ['ct11', 'false'],
        ['ct12', r(c.income)], ['ct13', 0], ['ct14', 0], ['ct15', c.dependents.length], ['ct16', r(c.deduction)], ['ct17', 0], ['ct18', r(c.insurance)], ['ct19', 0],
        ['ct20', r(c.taxable)], ['ct21', r(c.withheld)], ['ct22', r(c.due)], ['ct23', r(c.overpaid)], ['ct24', r(c.remaining)], ['ct25', String(c.waived)],
      ], `id="ID_${i + 1}"`]),
      ['ct26', total((c) => c.income)], ['ct27', 0], ['ct28', 0], ['ct29', total((c) => c.dependents.length)], ['ct30', total((c) => c.deduction)], ['ct31', 0],
      ['ct32', total((c) => c.insurance)], ['ct33', 0], ['ct34', total((c) => c.taxable)], ['ct35', total((c) => c.withheld)], ['ct36', total((c) => c.due)],
      ['ct37', total((c) => c.overpaid)], ['ct38', total((c) => c.remaining)], ['ct39', rows.filter((c) => c.waived).length],
    ]],
    // Bảng không có ai vẫn phải có một dòng trống, như file HTKK tự lập.
    ['CNThuocDienDC', [['BKeCTietCNhan', [['ct41', ''], nil('ct42'), ['ct42a', 'false'], ['ct43', ''], ...zeros(44, 50)], 'id="ID_1"']]],
    ['CNMienThue', exempt.length
      ? exempt.map((c, i): XmlNode => ['BKeCTietCNhan', [['ct52', c.name], ['ct53', c.taxCode!], ['ct54', ''], ['ct55', 0], ['ct56', 0], ['ct57', r(c.taxExempt)], ...zeros(58, 61)], `id="ID_${i + 1}"`])
      : [['BKeCTietCNhan', [['ct52', ''], nil('ct53'), ['ct54', ''], ...zeros(55, 61)], 'id="ID_1"']]],
  ]];
}

function casualAnnex(rows: PitYearView['casual']): XmlNode {
  const income = Math.round(sum(rows, (c) => c.income)), withheld = Math.round(sum(rows, (c) => c.withheld));
  return ['PLuc_05_2_BK_QTT', [
    ...rows.map((c, i): XmlNode => ['BKeCTietCNhan', [
      ['ct07', c.name], ['ct08', c.taxCode!], ['ct08a', 'false'], ['ct09a_ma', ''], ['ct09a_ten', ''], ['ct09', ''], ['ct10', 'false'],
      ['ct11', Math.round(c.income)], ['ct12', 0], ['ct12a', 0], ['ct12b', 0], ...zeros(13, 19), ['ct20', Math.round(c.withheld)], ['ct21', 0],
    ], `id="ID_${i + 1}"`]),
    ['ct22', income], ['ct23', 0], ['ct23a', 0], ['ct23b', 0], ...zeros(24, 30), ['ct31', withheld], ['ct32', 0],
  ]];
}
