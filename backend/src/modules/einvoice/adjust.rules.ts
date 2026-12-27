// Hoá đơn điều chỉnh cho phiếu trả hàng và phiếu giảm giá sau hoá đơn: phần không cần cơ sở dữ liệu.
import { MAX_LINE_NAME, ProviderLine, vatCode } from './einvoice.rules.js';

/** Một dòng của phiếu trả hàng (có số lượng) hoặc phiếu giảm giá (chỉ có tiền), số dương. */
export interface CutLine {
  name: string;
  unit: string;
  quantity: number | null;
  taxable: number;
  vat: number;
  vatRate: number;
}

/** Hoá đơn điều chỉnh giảm: mọi số tiền và số lượng mang dấu âm, bằng đúng số đã giảm công nợ và thuế phải nộp. */
export function adjustData(lines: CutLine[]): { lines: ProviderLine[]; taxable: number; vat: number; total: number } {
  const kept = lines.filter((l) => l.taxable || l.vat);
  const taxable = -kept.reduce((s, l) => s + l.taxable, 0), vat = -kept.reduce((s, l) => s + l.vat, 0);
  return {
    lines: kept.map((l, i) => ({
      no: i + 1, nature: 1, name: l.name.slice(0, MAX_LINE_NAME), unit: l.quantity ? l.unit : '', quantity: l.quantity ? -l.quantity : null,
      unitPrice: l.quantity ? Math.round((l.taxable / l.quantity) * 100) / 100 : null, amount: -l.taxable, vat: vatCode(l.vatRate),
    })),
    taxable, vat, total: taxable + vat,
  };
}

/** Phần chưa thuế của một dòng trả hàng; phiếu cũ không lưu thì tách từ số gồm thuế. */
export const returnTaxable = (amount: number, vatRate: number, stored: number | null): number => stored ?? Math.round(amount / (1 + vatRate / 100));

/**
 * Phiếu có cần hoá đơn điều chỉnh không. `invoicedAt`: lúc ghi các hoá đơn gốc còn hiệu lực của đơn (lẻ hoặc gộp). Đơn bán lẻ không ghi
 * người mua mà phiếu lập TRƯỚC hoá đơn thì hoá đơn đã chỉ ghi phần khách giữ lại (net-invoice.ts), không điều chỉnh nữa.
 */
export function needsAdjust(doc: { createdAt: Date }, invoicedAt: Date[], netted: boolean): boolean {
  if (!invoicedAt.length) return false;
  return !netted || invoicedAt.some((t) => doc.createdAt > t);
}
