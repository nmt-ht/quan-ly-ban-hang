// Khế ước vay (TK 341) — phần tính không cần cơ sở dữ liệu. Ngày là chuỗi YYYY-MM-DD.
import type { Prisma } from '@prisma/client';
import { toDay } from '../../common/text.js';

/** Thay đổi dư gốc: giải ngân dương, trả gốc âm. */
export interface PrincipalMove { date: string; amount: number }

export interface LoanShape {
  startDate: string;
  dueDate: string;
  openingPrincipal: number;
  openingDate: string | null;
  entries: { kind: 'GIAI_NGAN' | 'TRA_NO'; date: string; principal: number; interestTo: string | null }[];
}

/** Khế ước đọc từ cơ sở dữ liệu, bỏ các lần đã huỷ. */
export const loanShape = (l: Prisma.LoanGetPayload<{ include: { entries: true } }>): LoanShape => ({
  startDate: toDay(l.startDate)!, dueDate: toDay(l.dueDate)!, openingPrincipal: l.openingPrincipal.toNumber(), openingDate: toDay(l.openingDate),
  entries: l.entries.filter((e) => !e.isCancelled).map((e) => ({ kind: e.kind, date: toDay(e.date)!, principal: e.principal.toNumber(), interestTo: toDay(e.interestTo) })),
});

const DAY_MS = 86_400_000;
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** Các thay đổi dư gốc theo ngày. Cùng ngày thì tiền vào trước, để vay thêm rồi trả ngay trong ngày không thành âm. */
export function principalMoves(l: LoanShape): PrincipalMove[] {
  const moves = l.entries.filter((e) => e.principal).map((e) => ({ date: e.date, amount: e.kind === 'GIAI_NGAN' ? e.principal : -e.principal }));
  if (l.openingPrincipal) moves.push({ date: l.openingDate ?? l.startDate, amount: l.openingPrincipal });
  return moves.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
}

/** Dư gốc vào cuối ngày `day`. */
export const principalAt = (moves: PrincipalMove[], day: string): number => moves.reduce((s, m) => (m.date <= day ? s + m.amount : s), 0);

/** Dư gốc thấp nhất và cao nhất khi cộng dồn theo thứ tự: thấp nhất âm là trả quá số nợ, cao nhất vượt hạn mức là vay quá. */
export function extremes(moves: PrincipalMove[]): { low: number; high: number } {
  let run = 0, low = 0, high = 0;
  for (const m of moves) {
    run += m.amount;
    low = Math.min(low, run);
    high = Math.max(high, run);
  }
  return { low, high };
}

/** Ngày bắt đầu tính lãi của lần trả tới: ngày đã trả lãi đến, hoặc ngày phát sinh dư gốc đầu tiên. Null khi chưa vay đồng nào. */
export function interestFrom(l: LoanShape): string | null {
  const paid = l.entries.map((e) => e.interestTo).filter((d): d is string => !!d).sort().at(-1);
  return paid ?? principalMoves(l)[0]?.date ?? null;
}

/**
 * Lãi của khoảng [from, to): mỗi ngày tính trên dư gốc cuối ngày đó, nên ngày giải ngân có lãi và ngày trả nợ thì không.
 * `rate` là %/năm, `basis` là số ngày của một năm (365 hoặc 360).
 */
export function interestDue(moves: PrincipalMove[], from: string, to: string, rate: number, basis: number): number {
  if (to <= from) return 0;
  const cuts = [from, ...new Set(moves.map((m) => m.date).filter((d) => d > from && d < to)), to].sort();
  let weighted = 0; // tổng (dư gốc × số ngày)
  for (let i = 1; i < cuts.length; i++) weighted += principalAt(moves, cuts[i - 1]) * daysBetween(cuts[i - 1], cuts[i]);
  return Math.round((weighted * rate) / 100 / basis);
}

/** Ngày bắt đầu của lần trích lãi tới: sau lần trả lãi và lần trích gần nhất. Null khi chưa vay đồng nào. */
export function accrualFrom(l: LoanShape, accruedTo: string | null | undefined): string | null {
  const from = interestFrom(l);
  return from && accruedTo && accruedTo > from ? accruedTo : from;
}

export type LoanState = 'CHUA_GIAI_NGAN' | 'DANG_VAY' | 'QUA_HAN' | 'DA_TAT_TOAN';

export function loanState(l: LoanShape, today: string): LoanState {
  const moves = principalMoves(l);
  if (!moves.length) return 'CHUA_GIAI_NGAN';
  if (principalAt(moves, today) <= 0) return 'DA_TAT_TOAN';
  return l.dueDate < today ? 'QUA_HAN' : 'DANG_VAY';
}

/** Cùng ngày sau một năm; 29/02 thành 28/02. */
export function yearAfter(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${y + 1}-${String(m).padStart(2, '0')}-${String(Math.min(d, new Date(Date.UTC(y + 1, m, 0)).getUTCDate())).padStart(2, '0')}`;
}

/** Dư gốc tại `day` của các khoản còn hạn trả trên 12 tháng: chỉ tiêu vay dài hạn của B01b-DNN. */
export const longTermPrincipal = (loans: LoanShape[], day: string): number =>
  loans.reduce((s, l) => (l.dueDate > yearAfter(day) ? s + Math.max(0, principalAt(principalMoves(l), day)) : s), 0);
