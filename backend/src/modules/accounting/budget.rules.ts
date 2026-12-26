// Ngân sách — so dự toán với số thực tế trên sổ cái. Phần tính không cần cơ sở dữ liệu.
import { inGroup } from './account-groups.js';

export interface BudgetAccount { code: string; name: string; kind: string; normalSide: 'NO' | 'CO' }
/** Phát sinh Nợ, Có của một tài khoản trong một tháng (1–12), bỏ bút toán kết chuyển. */
export interface BudgetMove { accountCode: string; month: number; debit: number; credit: number }

export interface BudgetRow {
  accountCode: string;
  name: string;
  /** THU: doanh thu, thu nhập. CHI: chi phí và các khoản giảm trừ doanh thu (TK dư Nợ). */
  side: 'THU' | 'CHI';
  planned: boolean;
  plan: number[];
  actual: number[];
}

const twelve = () => Array.from({ length: 12 }, () => 0);

/**
 * Mỗi TK có dự toán một dòng, số thực tế gồm cả TK chi tiết của nó. TK doanh thu, chi phí có phát sinh mà không thuộc dòng nào vẫn hiện
 * (`planned: false`), để khoản chi ngoài dự toán không bị giấu.
 */
export function budgetRows(accounts: BudgetAccount[], plans: { accountCode: string; month: number; amount: number }[], moves: BudgetMove[]): BudgetRow[] {
  const income = accounts.filter((a) => a.kind === 'DOANH_THU' || a.kind === 'CHI_PHI');
  const byCode = new Map(income.map((a) => [a.code, a]));
  const planned = [...new Set(plans.map((p) => p.accountCode))].filter((c) => byCode.has(c));
  const rows = new Map<string, BudgetRow>();
  const row = (code: string, isPlanned: boolean) => {
    const a = byCode.get(code)!;
    const r = rows.get(code) ?? { accountCode: code, name: a.name, side: a.normalSide === 'NO' ? 'CHI' as const : 'THU' as const, planned: isPlanned, plan: twelve(), actual: twelve() };
    rows.set(code, r);
    return r;
  };
  for (const c of planned) row(c, true);
  for (const p of plans) if (byCode.has(p.accountCode)) row(p.accountCode, true).plan[p.month - 1] += p.amount;
  for (const m of moves) {
    if (!byCode.has(m.accountCode)) continue;
    const r = row(planned.find((c) => inGroup(m.accountCode, c)) ?? m.accountCode, false);
    r.actual[m.month - 1] += r.side === 'CHI' ? m.debit - m.credit : m.credit - m.debit;
  }
  return [...rows.values()]
    .map((r) => ({ ...r, planned: planned.includes(r.accountCode), actual: r.actual.map(Math.round) }))
    .filter((r) => r.planned || r.actual.some((x) => x !== 0))
    .sort((a, b) => (a.side === b.side ? a.accountCode.localeCompare(b.accountCode) : a.side === 'THU' ? -1 : 1));
}

/** Cặp TK mà dự toán của cái này đã nằm trong cái kia (642 và 6421): tính cả hai thì số thực tế bị cộng hai lần. */
export function overlapping(codes: string[]): [string, string] | null {
  const sorted = [...codes].sort();
  for (let i = 1; i < sorted.length; i++) {
    const parent = sorted.slice(0, i).find((c) => inGroup(sorted[i], c));
    if (parent) return [parent, sorted[i]];
  }
  return null;
}

/** Các khoản chi có dự toán mà số luỹ kế đến hết tháng `month` đã vượt dự toán luỹ kế. */
export function overspent(rows: BudgetRow[], month: number): { accountCode: string; name: string; plan: number; actual: number }[] {
  const upTo = (xs: number[]) => xs.slice(0, month).reduce((s, x) => s + x, 0);
  return rows.filter((r) => r.planned && r.side === 'CHI')
    .map((r) => ({ accountCode: r.accountCode, name: r.name, plan: upTo(r.plan), actual: upTo(r.actual) }))
    .filter((r) => r.actual > r.plan);
}
