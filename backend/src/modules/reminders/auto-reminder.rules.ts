// Nhắc nợ tự động: chọn khách đến lượt nhắc hôm nay và điền mẫu tin. Không đụng database hay mạng.
import type { DebtRow } from '../../common/debt-rows.js';

export type AutoChannel = 'EMAIL' | 'SMS' | 'ZALO';

export interface AutoRule {
  channel: AutoChannel;
  /** Nhắc trước hạn bao nhiêu ngày; 0 = chỉ nhắc khi đã quá hạn. */
  daysBefore: number;
  /** Nhắc lại sau bao nhiêu ngày kể từ lần nhắc trước (tay hay tự động). */
  everyDays: number;
  minAmount: number;
  excluded: string[];
}

export interface ReminderContact { id: string; code: string; name: string; phone: string | null; email: string | null; isActive: boolean }
export interface LastReminder { day: string; promisedDate: string | null }
export type SkipReason = 'EXCLUDED' | 'NO_CONTACT' | 'RECENT' | 'PROMISED';
export interface Candidate { customer: ReminderContact; balance: number; overdue: number; due: string | null; to: string | null; skip: SkipReason | null }

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Số di động Việt Nam ở dạng 0xxxxxxxxx; null = không gửi tin được (số bàn, số thiếu, để trống). */
export function mobileOf(phone: string | null | undefined): string | null {
  const d = (phone ?? '').replace(/\D/g, '').replace(/^84(?=\d{9}$)/, '0');
  return /^0[35789]\d{8}$/.test(d) ? d : null;
}

/** Khách còn nợ đang quá hạn hoặc sắp đến hạn, quá hạn nhiều lên đầu; `skip` nói vì sao hôm nay chưa gửi. */
export function candidates(rows: DebtRow[], contacts: Map<string, ReminderContact>, last: Map<string, LastReminder>, rule: AutoRule, today: string): Candidate[] {
  const soon = addDays(today, rule.daysBefore);
  const again = addDays(today, -rule.everyDays);
  return rows.flatMap((row): Candidate[] => {
    const customer = contacts.get(row.partnerId);
    if (!customer?.isActive || row.balance <= 0 || row.balance < rule.minAmount) return [];
    const dueSoon = rule.daysBefore > 0 && !!row.nextDue && row.nextDue <= soon;
    if (row.overdue <= 0 && !dueSoon) return [];
    const to = rule.channel === 'EMAIL' ? customer.email?.trim() || null : mobileOf(customer.phone);
    const before = last.get(customer.id);
    const skip: SkipReason | null = rule.excluded.includes(customer.id) ? 'EXCLUDED'
      : !to ? 'NO_CONTACT'
      : before?.promisedDate && before.promisedDate >= today ? 'PROMISED'
      : before && before.day > again ? 'RECENT' : null;
    const oldest = row.entries.filter((e) => e.kind === 'PHAT_SINH' && e.remaining > 0).map((e) => e.dueDate ?? e.date).sort()[0];
    return [{ customer, balance: row.balance, overdue: row.overdue, due: row.nextDue ?? oldest ?? null, to, skip }];
  }).sort((a, b) => b.overdue - a.overdue || b.balance - a.balance);
}

export const FIELDS = { ten_khach: 'Tên khách hàng', ma_khach: 'Mã khách hàng', so_du: 'Số còn nợ', qua_han: 'Số quá hạn', han: 'Hạn thanh toán', ngay: 'Ngày gửi', ten_cong_ty: 'Tên doanh nghiệp', dien_thoai: 'Điện thoại doanh nghiệp', nguoi_gui: 'Người gửi' } as const;
export type Values = Record<keyof typeof FIELDS, string>;

/** {ten_khach} → giá trị; ô trống thì hiện "…" và đoạn " · {x}" bỏ hẳn, như khi soạn email bằng tay. */
export function fill(text: string, values: Partial<Record<string, string>>): string {
  return text
    .replace(/ · \{([a-z_]+)\}/g, (all, k: string) => (values[k]?.trim() ? all : ''))
    .replace(/\{([a-z_]+)\}/g, (_, k: string) => values[k]?.trim() || '…');
}

/** SMS thương hiệu gửi không dấu: có dấu thì một tin chỉ chứa 70 ký tự thay vì 160. */
export const plainText = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/₫/g, 'd').replace(/\u00a0/g, ' ');

export const DEFAULT_SMS = '{ten_cong_ty} thong bao: Quy khach {ma_khach} con no {so_du}, qua han {qua_han} tinh den {ngay}. Vui long thanh toan. Neu da thanh toan, xin bo qua tin nay.';
