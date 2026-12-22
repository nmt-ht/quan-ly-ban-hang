// Sổ chi tiết vật tư hàng hoá (mẫu S06-DNN) và bảng tổng hợp chi tiết (S07-DNN): phần tính thuần (stock-book.rules.spec.ts).

export interface StockMove {
  date: string;
  /** Thứ tự ghi trong cùng một ngày. */
  at: number;
  code: string;
  link: string | null;
  description: string;
  counterAccount: string;
  /** Số lượng theo ĐVT chính: + nhập, − xuất, 0 = chỉ đổi giá trị (chi phí mua hàng phân bổ). */
  quantity: number;
  /** Giá trị cùng dấu với số lượng. */
  value: number;
}

export interface StockBookRow extends Omit<StockMove, 'at' | 'quantity' | 'value'> {
  unitCost: number | null;
  inQuantity: number;
  inValue: number;
  outQuantity: number;
  outValue: number;
  balanceQuantity: number;
  balanceValue: number;
}

const r4 = (x: number) => Math.round(x * 10_000) / 10_000;

export interface StockSum { openingQuantity: number; openingValue: number; inQuantity: number; inValue: number; outQuantity: number; outValue: number; closingQuantity: number; closingValue: number }

/** Các dòng trong kỳ với số dư luỹ kế, bắt đầu từ tồn đầu kỳ. */
export function stockBook(opening: { quantity: number; value: number }, moves: StockMove[]): { rows: StockBookRow[]; sum: StockSum } {
  let quantity = opening.quantity, value = opening.value;
  const sum: StockSum = { openingQuantity: quantity, openingValue: value, inQuantity: 0, inValue: 0, outQuantity: 0, outValue: 0, closingQuantity: 0, closingValue: 0 };
  const rows = [...moves].sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at).map(({ at: _at, quantity: q, value: v, ...m }): StockBookRow => {
    const comesIn = q > 0 || (q === 0 && v >= 0);
    quantity = r4(quantity + q);
    value += v;
    if (comesIn) { sum.inQuantity = r4(sum.inQuantity + q); sum.inValue += v; }
    else { sum.outQuantity = r4(sum.outQuantity - q); sum.outValue -= v; }
    return {
      ...m, unitCost: q ? Math.round(v / q) : null,
      inQuantity: comesIn ? q : 0, inValue: comesIn ? v : 0, outQuantity: comesIn ? 0 : r4(-q), outValue: comesIn ? 0 : -v,
      balanceQuantity: quantity, balanceValue: value,
    };
  });
  return { rows, sum: { ...sum, closingQuantity: quantity, closingValue: value } };
}

/** TK đối ứng của một phiếu kho, theo chứng từ gốc của nó. Phiếu lập tay không có TK đối ứng chắc chắn thì để trống. */
export function counterAccountOf(v: { type: string; purchase: boolean; sale: boolean; production: boolean; /** Kiểm kê: + thừa, − thiếu; bỏ trống = chưa ghi sổ. */ stocktake?: number }): string {
  if (v.type === 'KIEM_KE') return v.stocktake ? (v.stocktake > 0 ? '3381' : '1381') : '';
  if (v.purchase) return '331';
  if (v.sale) return '632';
  if (v.production) return '154';
  return '';
}
