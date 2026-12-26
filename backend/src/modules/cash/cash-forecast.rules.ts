// Dự báo dòng tiền — phần tính không cần cơ sở dữ liệu. Ngày là chuỗi YYYY-MM-DD.
import { addDays } from '../../common/settle.js';
import { LoanShape, interestDue, interestFrom, principalMoves } from '../accounting/loan.rules.js';

export type ForecastStep = 'day' | 'week' | 'month';
export type ForecastGroup = 'PHAI_THU' | 'PHAI_TRA' | 'KHAC';
/** Vì sao khoản rơi vào ngày đó: đến hạn, khách hẹn, kế hoạch thu nợ, quá hạn phải trả ngay, khoản tự nhập, đơn hàng chưa giao nhận. */
export type ForecastBasis = 'HAN' | 'HEN' | 'KE_HOACH' | 'QUA_HAN' | 'TU_NHAP' | 'DON_HANG';

export interface ForecastItem {
  date: string;
  group: ForecastGroup;
  amount: number; // > 0 thu, < 0 chi
  basis: ForecastBasis;
  ref: string;
  name: string;
}

export interface ForecastBucket { from: string; to: string; receivable: number; payable: number; otherIn: number; otherOut: number; net: number; closing: number }

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = (n: number) => String(n).padStart(2, '0');

/** Các ngày một khoản tự nhập rơi vào trong [from, to]. Lặp hằng tháng giữ ngày của tháng đầu; tháng ngắn hơn thì lấy ngày cuối tháng. */
export function occurrences(item: { date: string; monthly: boolean; untilDate?: string | null }, from: string, to: string): string[] {
  const inside = (d: string) => d >= from && d <= to && (!item.untilDate || !item.monthly || d <= item.untilDate);
  if (!item.monthly) return inside(item.date) ? [item.date] : [];
  const [y, m, d] = item.date.split('-').map(Number);
  const out: string[] = [];
  for (let i = 0; ; i++) {
    const year = y + Math.floor((m - 1 + i) / 12), month = ((m - 1 + i) % 12) + 1;
    const day = `${year}-${pad(month)}-${pad(Math.min(d, lastDay(year, month)))}`;
    if (day > to) return out;
    if (inside(day)) out.push(day);
  }
}

/**
 * Lãi vay phải trả từ `today` đến `to`, tính như không trả gốc trước hạn: mỗi tháng vào ngày `interestDay`, phần cuối vào ngày đáo hạn. Không có ngày
 * trả hằng tháng thì trả hết lãi khi đáo hạn; đã quá hạn thì coi như trả hôm nay. Lãi chưa trả từ trước dồn vào lần đầu.
 */
export function interestPlan(l: LoanShape, x: { rate: number; basis: number; interestDay: number | null }, today: string, to: string): { date: string; amount: number }[] {
  let from = interestFrom(l);
  if (!from) return [];
  const moves = principalMoves(l), end = l.dueDate < today ? today : l.dueDate;
  const days = x.interestDay ? occurrences({ date: `${l.startDate.slice(0, 7)}-${pad(x.interestDay)}`, monthly: true }, today, to).filter((d) => d < end) : [];
  if (end <= to) days.push(end);
  const out: { date: string; amount: number }[] = [];
  for (const date of days) {
    const amount = interestDue(moves, from, date, x.rate, x.basis);
    if (date > from) from = date;
    if (amount > 0) out.push({ date, amount });
  }
  return out;
}

/** Các kỳ liền nhau từ `from` đến `to`: theo ngày, theo tuần (thứ Hai đến Chủ nhật) hoặc theo tháng; kỳ đầu và cuối có thể thiếu ngày. */
export function periods(from: string, to: string, step: ForecastStep): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (let start = from; start <= to; ) {
    let end = start;
    if (step === 'week') end = addDays(start, (7 - new Date(start).getUTCDay()) % 7);
    if (step === 'month') { const [y, m] = start.split('-').map(Number); end = `${start.slice(0, 7)}-${pad(lastDay(y, m))}`; }
    if (end > to) end = to;
    out.push({ from: start, to: end });
    start = addDays(end, 1);
  }
  return out;
}

export interface DebtorDue { name: string; code: string; items: { ref: string; dueDate: string; amount: number }[] }

/**
 * Nợ phải thu của một khách vào ngày dự kiến. Khoản chưa đến hạn: ngày đến hạn. Khoản quá hạn: chỉ tính khi có ngày cụ thể (khách hẹn hoặc kế hoạch
 * thu nợ), tối đa số đã hẹn; phần còn lại trả về ở `unscheduled`, không cộng vào dự báo vì không biết khi nào thu được.
 */
export function receivableItems(
  c: DebtorDue, today: string, expected?: { date: string; amount: number | null; basis: 'HEN' | 'KE_HOACH' },
): { items: ForecastItem[]; unscheduled: number } {
  let left = expected ? (expected.amount ?? Infinity) : 0;
  let unscheduled = 0;
  const items: ForecastItem[] = [];
  const base = { group: 'PHAI_THU' as const, name: `${c.code} ${c.name}` };
  for (const i of c.items) {
    if (i.dueDate >= today) { items.push({ ...base, date: i.dueDate, amount: i.amount, basis: 'HAN', ref: i.ref }); continue; }
    const take = Math.min(left, i.amount);
    if (take > 0) items.push({ ...base, date: expected!.date, amount: take, basis: expected!.basis, ref: i.ref });
    left -= take;
    unscheduled += i.amount - take;
  }
  return { items, unscheduled };
}

/** Nợ phải trả vào ngày đến hạn; khoản đã quá hạn coi như phải trả ngay hôm nay. */
export const payableItems = (s: DebtorDue, today: string): ForecastItem[] =>
  s.items.map((i) => ({ group: 'PHAI_TRA', name: `${s.code} ${s.name}`, ref: i.ref, amount: -i.amount, date: i.dueDate < today ? today : i.dueDate, basis: i.dueDate < today ? 'QUA_HAN' : 'HAN' }));

/**
 * Đơn đã đặt mà hàng chưa giao (bán) hoặc chưa nhận (mua) của một đối tượng, vào ngày dự kiến thu chi; ngày đã qua thì tính hôm nay. Tiền trả trước
 * đang có trừ vào đơn đến ngày sớm nhất trước, vì tiền đó đã nằm trong quỹ hoặc đã chi.
 */
export function openOrderItems(p: { code: string; name: string; prepaid: number; orders: { ref: string; date: string; amount: number }[] }, sign: 1 | -1, today: string): ForecastItem[] {
  let prepaid = p.prepaid;
  const items: ForecastItem[] = [];
  for (const o of [...p.orders].sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref))) {
    const covered = Math.min(prepaid, o.amount);
    prepaid -= covered;
    if (o.amount > covered) {
      items.push({ group: sign > 0 ? 'PHAI_THU' : 'PHAI_TRA', name: `${p.code} ${p.name}`, ref: o.ref, amount: sign * (o.amount - covered), date: o.date < today ? today : o.date, basis: 'DON_HANG' });
    }
  }
  return items;
}

/** Gộp các khoản vào từng kỳ, số dư luỹ kế, và ngày số dư thấp nhất (tính theo từng ngày, không chỉ cuối kỳ). */
export function buildForecast(opening: number, items: ForecastItem[], from: string, to: string, step: ForecastStep) {
  const inside = items.filter((i) => i.date >= from && i.date <= to).sort((a, b) => a.date.localeCompare(b.date) || a.group.localeCompare(b.group) || a.ref.localeCompare(b.ref));
  let balance = opening;
  const buckets: ForecastBucket[] = periods(from, to, step).map((p) => {
    const sum = (test: (i: ForecastItem) => boolean) => inside.reduce((s, i) => (i.date >= p.from && i.date <= p.to && test(i) ? s + i.amount : s), 0);
    const receivable = sum((i) => i.group === 'PHAI_THU'), payable = -sum((i) => i.group === 'PHAI_TRA');
    const otherIn = sum((i) => i.group === 'KHAC' && i.amount > 0), otherOut = -sum((i) => i.group === 'KHAC' && i.amount < 0);
    const net = receivable + otherIn - payable - otherOut;
    balance += net;
    return { ...p, receivable, payable: payable || 0, otherIn, otherOut: otherOut || 0, net, closing: balance };
  });
  let running = opening, lowest = { date: from, balance: opening }, firstNegative: string | null = null;
  for (let i = 0; i < inside.length; ) {
    const date = inside[i].date;
    for (; i < inside.length && inside[i].date === date; i++) running += inside[i].amount;
    if (running < lowest.balance) lowest = { date, balance: running };
    if (running < 0 && !firstNegative) firstNegative = date;
  }
  return { buckets, items: inside, closing: balance, lowest, firstNegative };
}
