// Tạm ứng nhân viên (TK 141) — phần tính không cần cơ sở dữ liệu.

/** Loại thu chi hệ thống của tạm ứng và thanh lý tài sản (seed + migration advances_disposals); phiếu lập qua màn hình riêng. */
export const SYSTEM_CATEGORY = {
  advance: { code: 'CHI_TAM_UNG', name: 'Tạm ứng nhân viên', kind: 'CHI', account: '141', sortOrder: 12 },
  refund: { code: 'THU_HOAN_UNG', name: 'Hoàn tạm ứng', kind: 'THU', account: '141', sortOrder: 13 },
  salary: { code: 'CHI_LUONG', name: 'Chi lương nhân viên', kind: 'CHI', account: '334', sortOrder: 4 },
  insurance: { code: 'CHI_BAO_HIEM', name: 'Nộp bảo hiểm, kinh phí công đoàn', kind: 'CHI', account: '3383', sortOrder: 21 },
  incomeTax: { code: 'CHI_THUE_TNCN', name: 'Nộp thuế TNCN', kind: 'CHI', account: '3335', sortOrder: 22 },
  fxGain: { code: 'THU_DGL_NGOAI_TE', name: 'Đánh giá lại ngoại tệ tăng', kind: 'THU', account: '413', sortOrder: 23 },
  fxLoss: { code: 'CHI_DGL_NGOAI_TE', name: 'Đánh giá lại ngoại tệ giảm', kind: 'CHI', account: '413', sortOrder: 24 },
  disposal: { code: 'THU_THANH_LY', name: 'Thu thanh lý tài sản cố định', kind: 'THU', account: '711', sortOrder: 14 },
} as const;
export type SystemCategory = keyof typeof SYSTEM_CATEGORY;

/** Loại hệ thống mà một loại thu chi là (theo mã, hoặc theo tên khi khách tự tạo loại trùng tên từ trước). */
export const systemCategoryOf = (c: { code: string; name: string; kind: string }): SystemCategory | undefined =>
  (Object.keys(SYSTEM_CATEGORY) as SystemCategory[]).find((k) => SYSTEM_CATEGORY[k].kind === c.kind && (SYSTEM_CATEGORY[k].code === c.code || SYSTEM_CATEGORY[k].name === c.name));

/** TK nhận chi phí khi quyết toán: chi phí, chi phí trả trước, công cụ, tài sản cố định. Hàng tồn kho đi qua phiếu nhập kho. */
export const SPEND_ACCOUNTS = ['641', '642', '635', '811', '242', '153', '211'];

export interface SettlementMoney { spent: number; refund: number; topUp: number }

/** Còn phải quyết toán: tạm ứng + chi thêm − đã chi tiêu − đã hoàn lại. */
export const outstanding = (amount: number, settlements: SettlementMoney[]): number =>
  settlements.reduce((s, x) => s + x.topUp - x.spent - x.refund, amount);

/**
 * Tiền của một lần quyết toán. Chi tiêu vượt số còn giữ thì công ty chi thêm đúng phần vượt; chưa vượt thì nhân viên có thể nộp lại
 * một phần hoặc tất cả phần thừa. Trả về thông báo lỗi khi số nhập không hợp lệ.
 */
export function settle(remaining: number, spent: number, refund: number): SettlementMoney | string {
  if (!spent && !refund) return 'Nhập khoản đã chi hoặc số tiền hoàn lại.';
  const topUp = Math.max(0, spent - remaining);
  if (topUp && refund) return 'Đã chi vượt số tạm ứng thì không còn tiền để hoàn lại.';
  if (refund > remaining - spent + topUp) return 'Số tiền hoàn lại vượt phần tạm ứng còn thừa.';
  return { spent, refund, topUp };
}
