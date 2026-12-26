/**
 * Loại thu chi hệ thống chỉ lập và huỷ ở màn hình riêng nên không đưa vào danh sách chọn loại của phiếu thu / phiếu chi: chuyển tiền
 * nội bộ (khớp backend cash/transfer-categories.ts) và xử lý chênh lệch kiểm kê quỹ (khớp backend cash/cash-count.rules.ts), tạm ứng và thu thanh lý tài sản
 * (khớp backend cash/advance.rules.ts).
 */
export const TRANSFER_CATEGORY_NAMES: ReadonlySet<string> = new Set([
  'Chuyển tiền nội bộ', 'Nhận tiền chuyển nội bộ',
  'Thiếu quỹ chờ xử lý', 'Thiếu quỹ tính vào chi phí khác', 'Thừa quỹ chờ giải quyết', 'Thừa quỹ tính vào thu nhập khác',
  'Tạm ứng nhân viên', 'Hoàn tạm ứng', 'Thu thanh lý tài sản cố định', 'Nộp bảo hiểm, kinh phí công đoàn', 'Nộp thuế TNCN',
  'Đánh giá lại ngoại tệ tăng', 'Đánh giá lại ngoại tệ giảm',
  'Nhận tiền vay', 'Trả nợ gốc vay', 'Trả lãi vay', 'Thu doanh thu nhận trước', 'Hoàn doanh thu nhận trước', 'Nộp thuế nhập khẩu', 'Nộp thuế GTGT hàng nhập khẩu',
]);
