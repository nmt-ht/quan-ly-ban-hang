import { toDay } from '../../common/text.js';

export const TRANSFER_ORDER = [{ date: 'asc' as const }, { createdAt: 'asc' as const }];

interface Move { date: Date; fromDepartment: string | null; toDepartment: string; fromAccount: string; toAccount: string }

/**
 * Bộ phận và TK chi phí khấu hao của một tài sản vào cuối ngày `day`. Bản ghi tài sản giữ giá trị hiện tại; ngày trước đó thì lùi theo các lần
 * điều chuyển còn hiệu lực (xếp từ cũ đến mới).
 */
export function placeAt(asset: { department: string | null; expenseAccount: string }, moves: Move[], day: string): { department: string | null; account: string } {
  const next = moves.find((m) => toDay(m.date)! > day);
  return next ? { department: next.fromDepartment, account: next.fromAccount } : { department: asset.department, account: asset.expenseAccount };
}
