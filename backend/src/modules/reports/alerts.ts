// Thông báo (the topbar bell) and the point-in-time half of Tổng quan › Cần xử lý: things that are wrong *now*,
// whatever kỳ the dashboard shows. Pure — AlertsService gathers only what the user's permissions allow.
import type { DebtRow } from '../../common/debt-rows.js';
import { formatVnd as vnd } from './report.rules.js';
import { EXPIRING_DAYS } from '../contracts/contracts.rules.js';
import { EXPIRY_SOON_DAYS } from '../inventory/lot.rules.js';

export type AlertLevel = 'bad' | 'warn';
/** The dashboard area a problem belongs to (its area cards take their chip from these). */
export type AlertArea = 'sell' | 'stock' | 'purchase' | 'debt' | 'cash';

export interface Alert {
  key: string;
  level: AlertLevel;
  area: AlertArea;
  title: string;
  detail: string;
  /** The screen where it is fixed, and its filter. */
  to: string;
  query?: Record<string, string | number | boolean>;
  cta: string;
  /** Changes when the problem grows or shrinks — a "đã xem" mark only holds while it stays the same. */
  sig: string;
}

export interface AlertInput {
  today: string; // YYYY-MM-DD, Vietnam
  /** Each part is present only when the user may see it (null = leave out). */
  lateOrders: number | null;
  debt: { receivables: DebtRow[]; payables: DebtRow[] } | null;
  cashAccounts: { name: string; balance: number; isActive: boolean }[] | null;
  /** Mặt hàng (not dịch vụ, đang dùng) with minStock > 0, and their tồn across every kho. */
  belowMin: number | null;
  /** Đơn mua hàng still Nháp — waiting for "Gửi NCC", the approval step. */
  draftPurchases: number | null;
  /** Báo giá đang mở (status MOI) with a hạn hiệu lực. */
  openQuotes: { validUntil: string }[] | null;
  /** Hợp đồng đang thực hiện có ngày hết hiệu lực (null = người dùng không xem hợp đồng). */
  openContracts?: { kind: 'BAN' | 'MUA'; endDate: string }[] | null;
  /** Đợt giao đã giao quá INVOICE_LATE_DAYS ngày mà chưa có hoá đơn (null = người dùng không xem hoá đơn, hoặc công ty chưa dùng hoá đơn). */
  uninvoiced?: { count: number; oldest: string } | null;
  /** Phiếu trả hàng, giảm giá sau hoá đơn quá INVOICE_LATE_DAYS ngày mà chưa có hoá đơn điều chỉnh (null = người dùng không xem hoá đơn). */
  unadjusted?: { count: number; oldest: string } | null;
  /** Khế ước vay còn nợ gốc: ngày đáo hạn và dư gốc (null = người dùng không xem kế toán). */
  loans?: { dueDate: string; balance: number }[] | null;
  /** Lô còn hàng đã quá hạn dùng, và sắp hết hạn (null = người dùng không xem kho). */
  lots?: { expired: number; soon: number } | null;
  /** Các khoản chi năm nay vượt dự toán luỹ kế (null = người dùng không xem kế toán). */
  budget?: { names: string[]; over: number } | null;
  /** Yêu cầu hỗ trợ đang mở: quá hạn xử lý, và chưa có người phụ trách (null = người dùng không xem yêu cầu). */
  tickets?: { late: number; unassigned: number } | null;
}

const DAY = 86_400_000;
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

export const QUOTE_SOON_DAYS = 3; // báo giá hết hạn trong 3 ngày tới
export const QUOTE_LAPSED_DAYS = 14; // đã hết hạn trong 14 ngày qua (older ones are history, not news)
export const CONTRACT_LAPSED_DAYS = 60; // hợp đồng quá hạn mà chưa thanh lý, trong 60 ngày qua
export const PAYABLE_DUE_DAYS = 7;
export const LOAN_DUE_DAYS = 30; // khế ước vay đáo hạn trong 30 ngày tới
export const INVOICE_LATE_DAYS = 3; // hoá đơn lập khi chuyển giao hàng hoá; quá 3 ngày chưa có là sót
export const INVOICE_LOOKBACK_DAYS = 60; // đợt giao cũ hơn thế là lịch sử, không báo

export function alerts(i: AlertInput): Alert[] {
  const out: Alert[] = [];

  if (i.lateOrders) {
    out.push({
      key: 'late', level: 'bad', area: 'sell', title: `${i.lateOrders} đơn trễ hẹn giao`,
      detail: 'Đã quá ngày khách cần hàng mà vẫn còn dòng chưa giao.', to: '/don-hang', query: { late: 1 }, cta: 'Xem chứng từ',
      sig: `late:${i.lateOrders}`,
    });
  }

  if (i.debt) {
    const ar = i.debt.receivables.filter((r) => r.overdue > 0);
    const arOverdue = ar.reduce((s, r) => s + r.overdue, 0);
    if (arOverdue > 0) {
      out.push({
        key: 'ar', level: 'bad', area: 'debt', title: `Khách nợ quá hạn ${vnd(arOverdue)}`,
        detail: `${ar.length} khách đã quá hạn thanh toán — cần nhắc nợ.`, to: '/cong-no/tuoi-no', query: { loai: 'phai-thu' },
        cta: 'Xem tuổi nợ', sig: `ar:${arOverdue}`,
      });
    }
    const apOverdue = i.debt.payables.reduce((s, r) => s + r.overdue, 0);
    const week = shift(i.today, PAYABLE_DUE_DAYS);
    const due = i.debt.payables.flatMap((r) => r.items).filter((x) => x.dueDate >= i.today && x.dueDate <= week && x.amount > 0);
    const dueSum = due.reduce((s, x) => s + x.amount, 0);
    if (apOverdue > 0) {
      out.push({
        key: 'ap', level: 'bad', area: 'debt', title: `Nợ nhà cung cấp quá hạn ${vnd(apOverdue)}`,
        detail: 'Trả chậm có thể bị siết hạn mức hoặc giao hàng.', to: '/cong-no/tuoi-no', cta: 'Xem tuổi nợ', sig: `ap:${apOverdue}`,
      });
    } else if (dueSum > 0) {
      out.push({
        key: 'ap-due', level: 'warn', area: 'debt', title: `Phải trả NCC đến hạn trong ${PAYABLE_DUE_DAYS} ngày: ${vnd(dueSum)}`,
        detail: `${due.length} khoản — chuẩn bị tiền để trả đúng hạn.`, to: '/cong-no/tuoi-no', cta: 'Xem tuổi nợ',
        sig: `ap-due:${dueSum}`,
      });
    }
  }

  if (i.loans?.length) {
    const end = shift(i.today, LOAN_DUE_DAYS);
    for (const [key, level, title, detail, mine] of [
      ['loan-late', 'bad', 'Khế ước vay quá hạn', 'Quá ngày đáo hạn mà còn nợ gốc: trả nợ, hoặc sửa ngày đáo hạn nếu đã được gia hạn.', i.loans.filter((l) => l.dueDate < i.today)],
      ['loan-due', 'warn', `Khế ước vay đáo hạn trong ${LOAN_DUE_DAYS} ngày`, 'Chuẩn bị tiền trả gốc, hoặc làm việc với bên cho vay để gia hạn.', i.loans.filter((l) => l.dueDate >= i.today && l.dueDate <= end)],
    ] as const) {
      const sum = mine.reduce((s, l) => s + l.balance, 0);
      if (sum > 0) out.push({ key, level, area: 'cash', title: `${title}: ${vnd(sum)}`, detail: `${mine.length} khế ước. ${detail}`, to: '/ke-toan/khe-uoc-vay', cta: 'Xem khế ước vay', sig: `${key}:${sum}` });
    }
  }

  if (i.budget?.names.length) {
    const { names, over } = i.budget;
    out.push({
      key: 'budget', level: 'warn', area: 'cash', title: `${names.length} khoản chi vượt dự toán ${vnd(over)}`,
      detail: `Tính từ đầu năm: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` và ${names.length - 3} khoản khác` : ''}.`, to: '/ke-toan/ngan-sach', cta: 'Xem ngân sách', sig: `budget:${names.length}:${over}`,
    });
  }

  const negative = (i.cashAccounts ?? []).filter((a) => a.isActive && a.balance < 0);
  if (negative.length) {
    out.push({
      key: 'neg', level: 'bad', area: 'cash', title: `Quỹ âm: ${negative.map((a) => a.name).join(', ')}`,
      detail: 'Số dư tài khoản nhỏ hơn 0 — thường do thiếu phiếu thu hoặc nhập sai.', to: '/thu-chi', cta: 'Xem thu, chi',
      sig: `neg:${negative.map((a) => `${a.name}=${a.balance}`).join('|')}`,
    });
  }

  if (i.belowMin) {
    out.push({
      key: 'min', level: 'warn', area: 'stock', title: `${i.belowMin} mặt hàng dưới tồn tối thiểu`,
      detail: 'Cần nhập hoặc sản xuất thêm để không đứt hàng.', to: '/kho/ton-kho', query: { belowMin: true }, cta: 'Xem tồn kho',
      sig: `min:${i.belowMin}`,
    });
  }

  if (i.lots?.expired) {
    out.push({
      key: 'lot-expired', level: 'bad', area: 'stock', title: `${i.lots.expired} lô hàng đã quá hạn dùng còn trong kho`,
      detail: 'Để riêng, trả nhà cung cấp hoặc xuất huỷ; phần mềm không tự lấy lô quá hạn khi xuất.', to: '/kho/lo-han-dung', cta: 'Xem lô hàng', sig: `lot-expired:${i.lots.expired}`,
    });
  }
  if (i.lots?.soon) {
    out.push({
      key: 'lot-soon', level: 'warn', area: 'stock', title: `${i.lots.soon} lô hàng sắp hết hạn dùng`,
      detail: `Hết hạn trong ${EXPIRY_SOON_DAYS} ngày tới: ưu tiên bán trước.`, to: '/kho/lo-han-dung', cta: 'Xem lô hàng', sig: `lot-soon:${i.lots.soon}`,
    });
  }

  if (i.draftPurchases) {
    out.push({
      key: 'po-draft', level: 'warn', area: 'purchase', title: `${i.draftPurchases} đơn mua hàng chờ duyệt`,
      detail: 'Đơn còn Nháp — duyệt (Gửi NCC) để nhà cung cấp giao hàng.', to: '/mua-hang', query: { status: 'NHAP' },
      cta: 'Xem đơn mua hàng', sig: `po-draft:${i.draftPurchases}`,
    });
  }

  if (i.openQuotes) {
    const soonEnd = shift(i.today, QUOTE_SOON_DAYS);
    const lapsedFrom = shift(i.today, -QUOTE_LAPSED_DAYS);
    const soon = i.openQuotes.filter((q) => q.validUntil >= i.today && q.validUntil <= soonEnd).length;
    const lapsed = i.openQuotes.filter((q) => q.validUntil < i.today && q.validUntil >= lapsedFrom).length;
    if (lapsed) {
      out.push({
        key: 'quote-lapsed', level: 'warn', area: 'sell', title: `${lapsed} báo giá đã hết hạn chưa chốt`,
        detail: `Hết hạn trong ${QUOTE_LAPSED_DAYS} ngày qua — liên hệ khách để báo lại giá, hoặc huỷ.`, to: '/bao-gia',
        query: { status: 'HET_HAN' }, cta: 'Xem báo giá', sig: `quote-lapsed:${lapsed}`,
      });
    }
    if (soon) {
      out.push({
        key: 'quote-soon', level: 'warn', area: 'sell', title: `${soon} báo giá sắp hết hạn`,
        detail: `Hết hạn trong ${QUOTE_SOON_DAYS} ngày tới — nhắc khách chốt đơn.`, to: '/bao-gia', query: { status: 'MOI' },
        cta: 'Xem báo giá', sig: `quote-soon:${soon}`,
      });
    }
  }

  if (i.openContracts) {
    const soonEnd = shift(i.today, EXPIRING_DAYS);
    const lapsedFrom = shift(i.today, -CONTRACT_LAPSED_DAYS);
    for (const kind of ['BAN', 'MUA'] as const) {
      const mine = i.openContracts.filter((c) => c.kind === kind);
      const name = kind === 'BAN' ? 'hợp đồng bán' : 'hợp đồng mua';
      const path = kind === 'BAN' ? '/hop-dong/ban' : '/hop-dong/mua';
      const lapsed = mine.filter((c) => c.endDate < i.today && c.endDate >= lapsedFrom).length;
      const soon = mine.filter((c) => c.endDate >= i.today && c.endDate <= soonEnd).length;
      if (lapsed) {
        out.push({
          key: `contract-lapsed-${kind}`, level: 'warn', area: kind === 'BAN' ? 'sell' : 'purchase', title: `${lapsed} ${name} quá hạn chưa thanh lý`,
          detail: `Đã hết hiệu lực trong ${CONTRACT_LAPSED_DAYS} ngày qua — thanh lý, hoặc gia hạn bằng cách sửa ngày hết hiệu lực.`, to: path,
          query: { expiry: 'expired' }, cta: 'Xem hợp đồng', sig: `contract-lapsed-${kind}:${lapsed}`,
        });
      }
      if (soon) {
        out.push({
          key: `contract-soon-${kind}`, level: 'warn', area: kind === 'BAN' ? 'sell' : 'purchase', title: `${soon} ${name} sắp hết hạn`,
          detail: `Hết hiệu lực trong ${EXPIRING_DAYS} ngày tới — thương lượng gia hạn hoặc chuẩn bị thanh lý.`, to: path,
          query: { expiry: 'soon' }, cta: 'Xem hợp đồng', sig: `contract-soon-${kind}:${soon}`,
        });
      }
    }
  }

  if (i.tickets?.late) {
    out.push({
      key: 'ticket-late', level: 'bad', area: 'sell', title: `${i.tickets.late} yêu cầu hỗ trợ quá hạn xử lý`,
      detail: 'Khách đang chờ: xử lý xong, hoặc hẹn lại khách rồi đổi hạn.', to: '/ho-tro', query: { loc: 'tre' }, cta: 'Xem yêu cầu', sig: `ticket-late:${i.tickets.late}`,
    });
  }
  if (i.tickets?.unassigned) {
    out.push({
      key: 'ticket-new', level: 'warn', area: 'sell', title: `${i.tickets.unassigned} yêu cầu hỗ trợ chưa có người phụ trách`,
      detail: 'Giao cho một người để khách có đầu mối liên hệ.', to: '/ho-tro', query: { loc: 'chua-giao' }, cta: 'Xem yêu cầu', sig: `ticket-new:${i.tickets.unassigned}`,
    });
  }

  if (i.uninvoiced?.count) {
    out.push({
      key: 'invoice', level: 'warn', area: 'sell', title: `${i.uninvoiced.count} đợt giao chưa có hoá đơn quá ${INVOICE_LATE_DAYS} ngày`,
      detail: `Cũ nhất giao ngày ${i.uninvoiced.oldest.split('-').reverse().join('/')} — lập hoá đơn trên cổng nhà cung cấp rồi ghi nhận số hoá đơn.`,
      to: '/hoa-don-ban', cta: 'Xem hoá đơn', sig: `invoice:${i.uninvoiced.count}:${i.uninvoiced.oldest}`,
    });
  }

  if (i.unadjusted?.count) {
    out.push({
      key: 'invoice-adjust', level: 'warn', area: 'sell', title: `${i.unadjusted.count} phiếu trả hàng, giảm giá chưa có hoá đơn điều chỉnh`,
      detail: `Cũ nhất ngày ${i.unadjusted.oldest.split('-').reverse().join('/')}. Lập hoá đơn điều chỉnh trên cổng nhà cung cấp rồi ghi nhận số.`,
      to: '/hoa-don-ban', query: { tab: 'dieu-chinh' }, cta: 'Xem cần điều chỉnh', sig: `invoice-adjust:${i.unadjusted.count}:${i.unadjusted.oldest}`,
    });
  }

  return [...out.filter((a) => a.level === 'bad'), ...out.filter((a) => a.level === 'warn')];
}
