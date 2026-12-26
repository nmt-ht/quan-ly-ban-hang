// Tài khoản kho của một mặt hàng: tài khoản chọn riêng trên mặt hàng, không chọn thì thành phẩm vào 155, hàng khác vào 156.

/** Các tài khoản kho phần mềm tự ghi sổ, theo thứ tự số hiệu. */
export const STOCK_ACCOUNTS = ['152', '153', '155', '156'] as const;
export type StockAccount = (typeof STOCK_ACCOUNTS)[number];

export interface StockProduct { type: string; stockAccount?: string | null }

export const stockAccountOf = (p: StockProduct): string => p.stockAccount ?? (p.type === 'THANH_PHAM' ? '155' : '156');

/** Cộng giá trị theo tài khoản kho; làm tròn một lần cho cả tài khoản, bỏ tài khoản không có gì. */
export function byStockAccount(rows: { product: StockProduct; value: number }[]): { accountCode: string; amount: number }[] {
  const sum = new Map<string, number>();
  for (const r of rows) sum.set(stockAccountOf(r.product), (sum.get(stockAccountOf(r.product)) ?? 0) + r.value);
  return [...sum].sort(([a], [b]) => a.localeCompare(b)).map(([accountCode, v]) => ({ accountCode, amount: Math.round(v) })).filter((x) => x.amount !== 0);
}
