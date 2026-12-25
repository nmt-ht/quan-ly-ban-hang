// Ngoại tệ — phần tính thuần (fx.rules.spec.ts). Sổ ghi bằng VND; nguyên tệ và tỷ giá đi kèm.

const NO_CENTS = new Set(['JPY', 'KRW']);
/** Làm tròn nguyên tệ: 2 số lẻ, riêng yên và won không có số lẻ. */
export const roundFx = (x: number, currency: string): number => (NO_CENTS.has(currency) ? Math.round(x) : Math.round(x * 100 + Number.EPSILON) / 100);

/** Giá trị VND rời quỹ khi chi `fx`: theo tỷ giá bình quân của số dư; chi hết thì lấy hết VND để quỹ về 0. */
export function issueValue(fx: number, balance: { fx: number; vnd: number }): number {
  if (balance.fx <= 0) return 0;
  return fx >= balance.fx ? balance.vnd : Math.round((balance.vnd * fx) / balance.fx);
}

export interface FxDoc { ref: string; fxOpen: number; vndOpen: number; bookRate: number }
export interface FxSettled { ref: string; fxAmount: number; paid: number; booked: number; difference: number }

/**
 * Thanh toán `total` VND (đã quy đổi) cho các đơn nợ ngoại tệ. Mỗi đơn giảm nợ theo tỷ giá đang ghi sổ; phần tiền thật chia theo nguyên tệ,
 * chênh lệch = tiền thật − nợ đã ghi (dương thì phải ghi tăng nợ rồi mới trừ hết). `fxTotal` lớn hơn tổng các dòng là phần trả trước.
 */
export function settleDocs(total: number, fxTotal: number, lines: { doc: FxDoc; fxAmount: number }[]): FxSettled[] {
  const sum = lines.reduce((s, l) => s + l.fxAmount, 0);
  let left = sum >= fxTotal ? total : Math.round((total * sum) / fxTotal);
  let leftFx = sum;
  return lines.map(({ doc, fxAmount }) => {
    const paid = fxAmount >= leftFx ? left : Math.round((left * fxAmount) / leftFx);
    left -= paid; leftFx -= fxAmount;
    const booked = fxAmount >= doc.fxOpen ? doc.vndOpen : Math.min(doc.vndOpen, Math.round(fxAmount * doc.bookRate));
    return { ref: doc.ref, fxAmount, paid, booked, difference: paid - booked };
  });
}

/** Bút toán chênh lệch: lãi vào 515, lỗ vào 635 (hoặc 413 khi đánh giá lại). `amount` > 0 là tăng số còn nợ. */
export function differenceEntry(side: 'KHACH_HANG' | 'NHA_CUNG_CAP', amount: number, revaluation: boolean): { debit: string; credit: string; amount: number } {
  const gain = revaluation ? '413' : '515', loss = revaluation ? '413' : '635';
  const account = side === 'KHACH_HANG' ? '131' : '331';
  // Tăng nợ phải thu là lãi, tăng nợ phải trả là lỗ.
  if (side === 'KHACH_HANG') return amount > 0 ? { debit: account, credit: gain, amount } : { debit: loss, credit: account, amount: -amount };
  return amount > 0 ? { debit: loss, credit: account, amount } : { debit: account, credit: gain, amount: -amount };
}
