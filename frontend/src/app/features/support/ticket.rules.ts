import type { Purchase, Ticket, TicketDraft, TicketKind, TicketResult, TicketStatus } from '../../core/models/ticket.models';
import { formatDay } from '../../shared/period';

export const TICKET_KIND_LABEL: Record<TicketKind, string> = { BAO_HANH: 'Bảo hành', SUA_CHUA: 'Sửa chữa', KHIEU_NAI: 'Khiếu nại', HOI_DAP: 'Hỏi đáp' };
export const TICKET_RESULT_LABEL: Record<TicketResult, string> = {
  DA_SUA: 'Đã sửa', DOI_HANG: 'Đổi hàng', TRA_HANG: 'Nhận lại hàng', GIAM_GIA: 'Giảm giá', HUONG_DAN: 'Đã giải đáp', TU_CHOI: 'Từ chối',
};
/** Số ngày hẹn xử lý điền sẵn khi lập yêu cầu mới; người lập sửa được. */
export const DEFAULT_DUE_DAYS = 3;

export const isOpenTicket = (s: TicketStatus) => s !== 'DA_XONG' && s !== 'HUY';
export const isLate = (t: Pick<Ticket, 'status' | 'dueDate'>, today: string) => isOpenTicket(t.status) && !!t.dueDate && t.dueDate < today;
/** Đang giữ hàng của khách, chưa trả. */
export const isHolding = (t: Pick<Ticket, 'status' | 'goodsInDate' | 'goodsOutDate'>) => isOpenTicket(t.status) && !!t.goodsInDate && !t.goodsOutDate;

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Còn bảo hành tính theo ngày tiếp nhận: khách báo trong hạn thì xử lý sau hạn vẫn là bảo hành. */
export function warrantyText(until: string | undefined, on: string): { text: string; expired: boolean } {
  if (!until) return { text: 'Không có bảo hành', expired: true };
  return until >= on ? { text: `Còn bảo hành đến ${formatDay(until)}`, expired: false } : { text: `Hết bảo hành từ ${formatDay(until)}`, expired: true };
}

export const purchaseKey = (p: { orderId?: string; productId?: string }) => `${p.orderId ?? ''}|${p.productId ?? ''}`;

/** Mỗi đơn và mặt hàng một dòng, lấy đợt giao mới nhất như máy chủ tính (danh sách đã xếp mới nhất trước). */
export function uniquePurchases(rows: Purchase[]): Purchase[] {
  const seen = new Set<string>();
  return rows.filter((p) => !seen.has(purchaseKey(p)) && seen.add(purchaseKey(p)));
}

export function draftOf(t: Ticket): TicketDraft {
  const { kind, urgent, title, description, customerId, contactName, contactPhone, orderId, productId, quantity, serial, receivedDate, dueDate, warrantyUntil, goodsInDate, goodsOutDate, assignee } = t;
  return { kind, urgent, title, description, customerId, contactName, contactPhone, orderId, productId, quantity, serial, receivedDate, dueDate, warrantyUntil, goodsInDate, goodsOutDate, assignee };
}

export function ticketIssues(d: TicketDraft, today: string): string[] {
  const out: string[] = [];
  if (!d.customerId) out.push('Chọn khách hàng.');
  if (!d.title.trim()) out.push('Nhập nội dung yêu cầu.');
  if (!d.receivedDate) out.push('Nhập ngày tiếp nhận.');
  if (d.receivedDate > today) out.push('Ngày tiếp nhận không được sau hôm nay.');
  if (d.dueDate && d.dueDate < d.receivedDate) out.push('Hạn xử lý không được trước ngày tiếp nhận.');
  if (d.goodsOutDate && !d.goodsInDate) out.push('Ghi ngày nhận hàng của khách trước khi ghi ngày trả.');
  if (d.goodsInDate && d.goodsOutDate && d.goodsOutDate < d.goodsInDate) out.push('Ngày trả hàng cho khách không được trước ngày nhận.');
  return out;
}
