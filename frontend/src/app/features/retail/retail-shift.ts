/** Một ca bán tại quầy (GET /retail-shifts). */
export interface RetailShift {
  id: string;
  code: string;
  accountId: string;
  accountName: string;
  openedAt: string;
  openedByName: string;
  openingAmount: number;
  closedAt: string | null;
  closedByName: string | null;
  expectedAmount: number | null;
  countedAmount: number | null;
  difference: number | null;
  denominations: { value: number; count: number }[];
  note: string | null;
}

export interface RetailShiftDetail extends RetailShift {
  orders: number;
  /** Tiền bán hàng của ca theo từng quỹ, cả chuyển khoản. */
  payments: { accountId: string; accountName: string; amount: number }[];
  cash: { sales: number; otherIn: number; otherOut: number; expected: number };
}

/** "Khớp", "Thừa 10.000₫", "Thiếu 10.000₫". */
export function differenceText(n: number, money: (n: number) => string): string {
  return n === 0 ? 'Khớp' : `${n > 0 ? 'Thừa' : 'Thiếu'} ${money(Math.abs(n))}`;
}
