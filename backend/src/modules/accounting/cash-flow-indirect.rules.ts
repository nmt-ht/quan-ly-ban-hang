// Lưu chuyển tiền tệ từ hoạt động kinh doanh theo phương pháp gián tiếp (mẫu B03-DNN, TT133). Phần tính thuần, không chạm cơ sở dữ liệu.
//
// Tổng (Có − Nợ) của mọi TK không phải tiền đúng bằng biến động tiền trong kỳ. Lấy tổng đó, bỏ phần đã nằm ở hoạt động đầu tư, tài chính và ảnh hưởng
// tỷ giá của phương pháp trực tiếp, còn lại chia vào các dòng 01–17: vì vậy mã 20 luôn bằng mã 20 của phương pháp trực tiếp.
import { FlowItem, FlowLine, FlowResult, indicatorOf, isCash } from './cash-flow.rules.js';

/** Phát sinh của các bút toán KHÔNG có dòng tiền, cộng theo loại chứng từ và tài khoản. Bút toán kết chuyển (có TK 911) bỏ ra trước. */
export interface OtherMove {
  refType: string | null;
  accountCode: string;
  /** Có − Nợ. */
  amount: number;
}

export const INDIRECT_LABELS: Record<string, string> = {
  '01': 'Lợi nhuận trước thuế',
  '02': 'Khấu hao TSCĐ và BĐSĐT',
  '03': 'Các khoản dự phòng',
  '04': 'Lãi, lỗ chênh lệch tỷ giá hối đoái do đánh giá lại các khoản mục tiền tệ có gốc ngoại tệ',
  '05': 'Lãi, lỗ từ hoạt động đầu tư',
  '06': 'Chi phí lãi vay',
  '07': 'Các khoản điều chỉnh khác',
  '08': 'Lợi nhuận từ hoạt động kinh doanh trước thay đổi vốn lưu động',
  '09': 'Tăng, giảm các khoản phải thu',
  '10': 'Tăng, giảm hàng tồn kho',
  '11': 'Tăng, giảm các khoản phải trả (không kể lãi vay phải trả, thuế TNDN phải nộp)',
  '12': 'Tăng, giảm chi phí trả trước',
  '13': 'Tăng, giảm chứng khoán kinh doanh',
  '14': 'Tiền lãi vay đã trả',
  '15': 'Thuế thu nhập doanh nghiệp đã nộp',
  '16': 'Tiền thu khác từ hoạt động kinh doanh',
  '17': 'Tiền chi khác cho hoạt động kinh doanh',
  '20': 'Lưu chuyển tiền thuần từ hoạt động kinh doanh',
};
const ADJUSTMENTS = ['02', '03', '04', '05', '06', '07'];
const WORKING_CAPITAL = ['09', '10', '11', '12', '13', '14', '15', '16', '17'];

/** Dòng của phương pháp trực tiếp không thuộc hoạt động kinh doanh. */
const NOT_OPERATING = new Set(['21', '22', '23', '24', '25', '31', '32', '33', '34', '35', '61']);
const LOAN = new Set(['LoanEntry', 'LoanAccrual']);
/** Doanh thu, chi phí tạo nên lợi nhuận trước thuế (thuế TNDN 821 tính riêng). */
const isProfit = (code: string) => /^[5678]/.test(code) && !code.startsWith('821');

/** Dòng của một TK không phải tiền, không phải doanh thu chi phí. */
function lineOf(account: string, refType: string | null, amount: number): string {
  const is = (...prefixes: string[]) => prefixes.some((p) => account.startsWith(p));
  if (refType === 'AssetDisposal' || refType === 'AssetAdjustment') return '05';
  if (refType === 'FxRevaluation' || is('413')) return '04';
  if (is('214')) return '02';
  if (is('229', '352')) return '03';
  if (is('335') && LOAN.has(refType ?? '')) return '14';
  if (is('3334', '821')) return '15';
  if (is('121')) return '13';
  if (is('131', '133', '136', '138', '141')) return '09';
  if (is('15')) return '10';
  if (is('242')) return '12';
  if (is('353', '421')) return amount > 0 ? '16' : '17';
  // Tài sản cố định mua chịu: tăng tài sản đi cùng tăng phải trả người bán, chưa có tiền nào trả ra.
  if (is('33', '21', '24')) return '11';
  return '07';
}

/** Chia dòng tiền hoạt động kinh doanh vào các dòng của phương pháp gián tiếp. */
export function indirectOperating(cashEntries: FlowLine[][], other: OtherMove[]): FlowResult {
  const sums: Record<string, number> = {};
  const detail: Record<string, Record<string, number>> = {};
  const add = (code: string, account: string, amount: number) => {
    if (!amount) return;
    sums[code] = (sums[code] ?? 0) + amount;
    detail[code] ??= {};
    detail[code][account] = (detail[code][account] ?? 0) + amount;
  };
  let interest = 0;
  for (const lines of cashEntries) {
    if (!lines.some((l) => isCash(l.accountCode))) continue;
    for (const l of lines) {
      if (isCash(l.accountCode)) continue;
      const amount = l.credit - l.debit;
      if (!amount) continue;
      const elsewhere = NOT_OPERATING.has(l.indicator ?? indicatorOf(l.accountCode, amount));
      if (isProfit(l.accountCode)) {
        add('01', l.accountCode, amount);
        if (elsewhere) add('05', l.accountCode, -amount); // lãi tiền gửi, tiền thanh lý tài sản: đã nằm ở hoạt động đầu tư
        else if (l.accountCode.startsWith('635')) interest -= amount;
      } else if (!elsewhere) add(lineOf(l.accountCode, null, amount), l.accountCode, amount);
    }
  }
  for (const m of other) {
    if (isProfit(m.accountCode)) {
      add('01', m.accountCode, m.amount);
      if (m.accountCode.startsWith('635') && LOAN.has(m.refType ?? '')) interest -= m.amount;
    } else add(lineOf(m.accountCode, m.refType, m.amount), m.accountCode, m.amount);
  }
  // Lãi vay cộng lại vào lợi nhuận, rồi trừ đúng số đã trả bằng tiền.
  add('06', '635', interest);
  add('14', '635', -interest);
  return { sums, detail };
}

/** Các dòng 01–20 của phương pháp gián tiếp. */
export function indirectItems(r: FlowResult): FlowItem[] {
  const get = (c: string) => r.sums[c] ?? 0;
  const line = (code: string, amount: number, total = false): FlowItem => ({
    code, label: INDIRECT_LABELS[code], amount, total,
    detail: Object.entries(r.detail[code] ?? {}).filter(([, a]) => a !== 0).map(([account, a]) => ({ account, amount: a })).sort((a, b) => a.account.localeCompare(b.account)),
  });
  const before = ['01', ...ADJUSTMENTS].reduce((s, c) => s + get(c), 0);
  return [
    line('01', get('01')), ...ADJUSTMENTS.map((c) => line(c, get(c))), line('08', before, true),
    ...WORKING_CAPITAL.map((c) => line(c, get(c))), line('20', WORKING_CAPITAL.reduce((s, c) => s + get(c), before), true),
  ];
}
