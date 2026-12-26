// Phân tích tài chính — chỉ số tính từ B01b-DNN và B02-DNN. Phần tính thuần, không chạm cơ sở dữ liệu.

/** Số liệu của một kỳ: mã số chỉ tiêu → số tiền. `opening` là số đầu năm, `days` là số ngày từ đầu năm đến ngày báo cáo. */
export interface RatioInput { closing: Record<string, number>; opening: Record<string, number>; income: Record<string, number>; days: number }

export type RatioUnit = 'lần' | '%' | 'ngày';
export interface Ratio { key: string; group: string; label: string; formula: string; unit: RatioUnit; value: number | null; prior: number | null }

/** Tử chia mẫu; mẫu bằng 0 hoặc âm thì chỉ số không có nghĩa. */
const per = (a: number, b: number): number | null => (b > 0 ? a / b : null);
const pct = (a: number, b: number): number | null => { const v = per(a, b); return v === null ? null : v * 100; };
const avg = (i: RatioInput, code: string): number => ((i.opening[code] ?? 0) + (i.closing[code] ?? 0)) / 2;
/** Số ngày: số dư bình quân chia phát sinh một ngày. */
const inDays = (balance: number, flow: number, days: number): number | null => { const v = per(balance, flow); return v === null ? null : v * days; };

interface Def { key: string; group: string; label: string; formula: string; unit: RatioUnit; of: (i: RatioInput) => number | null }
const c = (i: RatioInput, code: string) => i.closing[code] ?? 0;
const k = (i: RatioInput, code: string) => i.income[code] ?? 0;
const stockDays = (i: RatioInput) => inDays(avg(i, '140'), k(i, '11'), i.days);
const collectDays = (i: RatioInput) => inDays(avg(i, '131'), k(i, '10'), i.days);
const payDays = (i: RatioInput) => inDays(avg(i, '411'), k(i, '11'), i.days);

const PAY = 'Khả năng thanh toán', DEBT = 'Cơ cấu vốn', PROFIT = 'Khả năng sinh lời', SPEED = 'Hiệu quả hoạt động';
const DEFS: Def[] = [
  { key: 'current', group: PAY, label: 'Thanh toán hiện hành', formula: 'Tài sản ngắn hạn / Nợ ngắn hạn', unit: 'lần', of: (i) => per(c(i, '100'), c(i, '410')) },
  { key: 'quick', group: PAY, label: 'Thanh toán nhanh', formula: '(Tài sản ngắn hạn − Hàng tồn kho) / Nợ ngắn hạn', unit: 'lần', of: (i) => per(c(i, '100') - c(i, '140'), c(i, '410')) },
  { key: 'cash', group: PAY, label: 'Thanh toán tức thời', formula: 'Tiền / Nợ ngắn hạn', unit: 'lần', of: (i) => per(c(i, '110'), c(i, '410')) },
  { key: 'interest', group: PAY, label: 'Khả năng trả lãi vay', formula: '(Lợi nhuận trước thuế + Lãi vay) / Lãi vay', unit: 'lần', of: (i) => per(k(i, '50') + k(i, '23'), k(i, '23')) },
  { key: 'debt', group: DEBT, label: 'Nợ trên tổng tài sản', formula: 'Nợ phải trả / Tổng tài sản', unit: '%', of: (i) => pct(c(i, '400'), c(i, '300')) },
  { key: 'leverage', group: DEBT, label: 'Nợ trên vốn chủ sở hữu', formula: 'Nợ phải trả / Vốn chủ sở hữu', unit: 'lần', of: (i) => per(c(i, '400'), c(i, '500')) },
  { key: 'gross', group: PROFIT, label: 'Biên lợi nhuận gộp', formula: 'Lợi nhuận gộp / Doanh thu thuần', unit: '%', of: (i) => pct(k(i, '20'), k(i, '10')) },
  { key: 'net', group: PROFIT, label: 'Biên lợi nhuận sau thuế', formula: 'Lợi nhuận sau thuế / Doanh thu thuần', unit: '%', of: (i) => pct(k(i, '60'), k(i, '10')) },
  { key: 'roa', group: PROFIT, label: 'Lợi nhuận trên tài sản (ROA)', formula: 'Lợi nhuận sau thuế từ đầu năm / Tổng tài sản bình quân', unit: '%', of: (i) => pct(k(i, '60'), avg(i, '300')) },
  { key: 'roe', group: PROFIT, label: 'Lợi nhuận trên vốn chủ (ROE)', formula: 'Lợi nhuận sau thuế từ đầu năm / Vốn chủ sở hữu bình quân', unit: '%', of: (i) => pct(k(i, '60'), avg(i, '500')) },
  { key: 'turns', group: SPEED, label: 'Vòng quay hàng tồn kho', formula: 'Giá vốn từ đầu năm / Hàng tồn kho bình quân', unit: 'lần', of: (i) => per(k(i, '11'), avg(i, '140')) },
  { key: 'stockDays', group: SPEED, label: 'Số ngày tồn kho', formula: 'Hàng tồn kho bình quân / Giá vốn một ngày', unit: 'ngày', of: stockDays },
  { key: 'collectDays', group: SPEED, label: 'Số ngày thu tiền', formula: 'Phải thu khách hàng bình quân / Doanh thu thuần một ngày', unit: 'ngày', of: collectDays },
  { key: 'payDays', group: SPEED, label: 'Số ngày trả tiền', formula: 'Phải trả người bán bình quân / Giá vốn một ngày', unit: 'ngày', of: payDays },
  {
    key: 'cycle', group: SPEED, label: 'Chu kỳ tiền mặt', formula: 'Số ngày tồn kho + Số ngày thu tiền − Số ngày trả tiền', unit: 'ngày',
    of: (i) => { const s = stockDays(i), r = collectDays(i), p = payDays(i); return s === null || r === null || p === null ? null : s + r - p; },
  },
];

const r2 = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);

/** Mọi chỉ số của kỳ này và cùng kỳ năm trước. */
export const buildRatios = (now: RatioInput, before: RatioInput): Ratio[] => DEFS.map(({ of, ...d }) => ({ ...d, value: r2(of(now)), prior: r2(of(before)) }));
