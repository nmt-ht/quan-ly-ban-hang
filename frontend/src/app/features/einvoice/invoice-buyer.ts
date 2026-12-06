import { BuyerView } from '../../core/models/einvoice.models';

/** Người mua lấy hoá đơn của một đơn bán lẻ: những ô quầy và trang hoá đơn bán ra cho nhập. */
export type BuyerForm = Pick<BuyerView, 'companyName' | 'taxCode' | 'address' | 'name' | 'email'>;

export const emptyBuyer = (): BuyerForm => ({ companyName: '', taxCode: '', address: '', name: '', email: '' });

export function cleanBuyer(b: Partial<BuyerForm>): BuyerForm {
  const t = (s: string | undefined) => (s ?? '').trim();
  return { companyName: t(b.companyName), taxCode: t(b.taxCode).replace(/\s+/g, ''), address: t(b.address), name: t(b.name), email: t(b.email) };
}

export const blankBuyer = (b: BuyerForm) => !Object.values(cleanBuyer(b)).some(Boolean);

/** Same checks as the server (einvoice.rules buyerIssue / retailBuyerIssue), so the form says what is missing before sending. */
export function buyerFormIssue(raw: BuyerForm): string | null {
  const b = cleanBuyer(raw);
  if (!b.companyName && !b.name) return 'Nhập họ tên người mua hoặc tên đơn vị để xuất hoá đơn cho đơn này.';
  if (b.taxCode && !/^(\d{10}(-\d{3})?|\d{12})$/.test(b.taxCode)) return `Mã số thuế "${b.taxCode}" không hợp lệ (10 số, 10 số-3 số, hoặc 12 số).`;
  if (b.companyName && !b.taxCode) return `${b.companyName} là tổ chức — cần mã số thuế để xuất hoá đơn.`;
  if (b.companyName && !b.address) return 'Hoá đơn của tổ chức phải ghi địa chỉ người mua.';
  if (b.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(b.email)) return `Email nhận hoá đơn "${b.email}" không hợp lệ.`;
  return null;
}

/** One line for a receipt or a list: "Công ty A · MST 0101234567". */
export function buyerLine(raw: BuyerForm): string {
  const b = cleanBuyer(raw);
  const who = b.companyName || b.name;
  return who ? `${who}${b.taxCode ? ` · MST ${b.taxCode}` : ''}` : '';
}
