// Yêu cầu hỗ trợ, bảo hành: quy tắc thuần, không đụng DB. Ngày là "YYYY-MM-DD".
import type { TicketResult, TicketStatus } from '@prisma/client';

export const isOpen = (s: TicketStatus) => s !== 'DA_XONG' && s !== 'HUY';
export const STATUS_LABEL: Record<TicketStatus, string> = { MOI: 'Mới', DANG_XU_LY: 'Đang xử lý', CHO_KHACH: 'Chờ khách', DA_XONG: 'Đã xong', HUY: 'Đã huỷ' };
export const RESULT_LABEL: Record<TicketResult, string> = {
  DA_SUA: 'Đã sửa', DOI_HANG: 'Đổi hàng', TRA_HANG: 'Nhận lại hàng', GIAM_GIA: 'Giảm giá', HUONG_DAN: 'Đã giải đáp', TU_CHOI: 'Từ chối',
};

/** Ngày cuối còn bảo hành: cùng ngày của tháng thứ `months`; tháng thiếu ngày thì lấy ngày cuối tháng. 0 tháng = không bảo hành. */
export function warrantyEnd(delivered: string, months: number): string | null {
  if (!(months > 0)) return null;
  const [y, m, d] = delivered.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0));
  last.setUTCDate(Math.min(d, last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

export interface TicketDates { receivedDate: string; dueDate?: string | null; goodsInDate?: string | null; goodsOutDate?: string | null }

export function datesIssue(t: TicketDates, today: string): string | null {
  if (t.receivedDate > today) return 'Ngày tiếp nhận không được sau hôm nay.';
  if (t.dueDate && t.dueDate < t.receivedDate) return 'Hạn xử lý không được trước ngày tiếp nhận.';
  if (t.goodsOutDate && !t.goodsInDate) return 'Ghi ngày nhận hàng của khách trước khi ghi ngày trả.';
  if (t.goodsInDate && t.goodsInDate > today) return 'Ngày nhận hàng của khách không được sau hôm nay.';
  if (t.goodsOutDate && t.goodsOutDate > today) return 'Ngày trả hàng cho khách không được sau hôm nay.';
  if (t.goodsInDate && t.goodsOutDate && t.goodsOutDate < t.goodsInDate) return 'Ngày trả hàng cho khách không được trước ngày nhận.';
  return null;
}

/** Đổi hàng hoặc nhận lại hàng thì món cũ ở lại; các kết quả khác phải trả món đang giữ cho khách trước khi đóng. */
export function closeIssue(t: TicketDates & { status: TicketStatus }, result: TicketResult, date: string, today: string): string | null {
  if (!isOpen(t.status)) return `Yêu cầu ${STATUS_LABEL[t.status].toLowerCase()} rồi.`;
  if (date < t.receivedDate) return 'Ngày xong không được trước ngày tiếp nhận.';
  if (date > today) return 'Ngày xong không được sau hôm nay.';
  if (t.goodsInDate && !t.goodsOutDate && result !== 'DOI_HANG' && result !== 'TRA_HANG') return 'Đang giữ hàng của khách. Ghi ngày trả hàng cho khách rồi mới đóng yêu cầu.';
  return null;
}

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
