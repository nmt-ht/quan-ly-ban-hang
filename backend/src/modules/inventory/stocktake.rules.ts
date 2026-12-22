// Bút toán chênh lệch kiểm kê, phần tính thuần (stocktake.rules.spec.ts).

export interface StocktakeDiff {
  /** TK kho của mặt hàng: 155 hoặc 156. */
  account: string;
  /** + thừa, − thiếu, theo ĐVT chính. */
  delta: number;
  unitCost: number;
}

/** Thiếu: Nợ 1381 / Có TK kho. Thừa: Nợ TK kho / Có 3381. Số tiền làm tròn theo từng TK kho nên hai vế luôn cân. */
export function stocktakeLines(diffs: StocktakeDiff[]): { accountCode: string; debit?: number; credit?: number }[] {
  const accounts = [...new Set(diffs.map((d) => d.account))].sort();
  const value = (account: string, sign: 1 | -1) =>
    Math.round(diffs.filter((d) => d.account === account && Math.sign(d.delta) === sign).reduce((s, d) => s + Math.abs(d.delta) * d.unitCost, 0));
  const short = accounts.map((accountCode) => ({ accountCode, credit: value(accountCode, -1) })).filter((l) => l.credit > 0);
  const over = accounts.map((accountCode) => ({ accountCode, debit: value(accountCode, 1) })).filter((l) => l.debit > 0);
  const out: { accountCode: string; debit?: number; credit?: number }[] = [];
  if (short.length) out.push({ accountCode: '1381', debit: short.reduce((s, l) => s + l.credit, 0) }, ...short);
  if (over.length) out.push(...over, { accountCode: '3381', credit: over.reduce((s, l) => s + l.debit, 0) });
  return out;
}
