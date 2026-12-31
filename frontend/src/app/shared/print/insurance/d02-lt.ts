import { InsuranceChange, InsuranceDeclaration, InsuranceDeclarationLine } from '../../../core/models/insurance.models';
import { formatDay } from '../../period';
import { BookColumn, BookRow } from '../tt133/book-print.component';

/** Cột 18 của mẫu theo Quyết định 366/QĐ-BHXH ghi bằng lời, không có bảng mã. */
export const CHANGE_LABEL: Record<InsuranceChange, string> = {
  TANG_MOI: 'Tăng mới', TANG_LAI: 'Tham gia lại sau khi nghỉ', DIEU_CHINH_LUONG: 'Điều chỉnh tiền lương', DIEU_CHINH_CHUC_DANH: 'Điều chỉnh chức danh nghề',
  GIAM_NGHI_VIEC: 'Giảm do nghỉ việc', GIAM_NGHI_HUU: 'Giảm do hưởng hưu trí', GIAM_OM_DAU: 'Nghỉ ốm đau', GIAM_THAI_SAN: 'Nghỉ thai sản',
  GIAM_KHONG_LUONG: 'Nghỉ việc không hưởng tiền lương', GIAM_TAM_HOAN: 'Tạm hoãn hợp đồng lao động', GIAM_KHAC: 'Giảm khác',
};
export const D02_NOTE = '(Kèm theo Quyết định số 366/QĐ-BHXH ngày 29/4/2026 của BHXH Việt Nam)';
export const D02_TITLE = 'DANH SÁCH THAM GIA, ĐIỀU CHỈNH ĐÓNG BẢO HIỂM XÃ HỘI, BẢO HIỂM Y TẾ, BẢO HIỂM THẤT NGHIỆP';

const PAY = 'Tiền lương', CONTRACT = 'Loại hợp đồng lao động';
/** Đúng thứ tự và số cột của mẫu (A, B, 1–19). */
export const D02_COLUMNS: BookColumn[] = [
  { mark: 'A', head: 'STT', center: true }, { mark: 'B', head: 'Họ và tên', wide: true }, { mark: '1', head: 'Mã số BHXH', center: true }, { mark: '2', head: 'Ngày, tháng, năm sinh', center: true },
  { mark: '3', head: 'Chức vụ, chức danh nghề, nơi làm việc' },
  { mark: '4', head: 'Hệ số lương / tiền lương', group: PAY, num: true }, { mark: '5', head: 'Hệ số chênh lệch bảo lưu', group: PAY }, { mark: '6', head: 'Phụ cấp chức vụ', group: PAY },
  { mark: '7', head: 'Thâm niên vượt khung (%)', group: PAY }, { mark: '8', head: 'Thâm niên nghề (%)', group: PAY }, { mark: '9', head: 'Phụ cấp lương và khoản bổ sung', group: PAY },
  { mark: '10', head: 'Không xác định thời hạn', group: CONTRACT, center: true }, { mark: '11', head: 'Xác định thời hạn', group: CONTRACT, center: true }, { mark: '12', head: 'Thoả thuận khác', group: CONTRACT, center: true },
  { mark: '13', head: 'Ngày hợp đồng, quyết định có hiệu lực', center: true }, { mark: '14', head: 'Từ tháng, năm', center: true }, { mark: '15', head: 'Đến tháng, năm', center: true },
  { mark: '16', head: 'Nơi đăng ký khám chữa bệnh ban đầu' }, { mark: '17', head: 'Hình thức nhận kết quả', center: true }, { mark: '18', head: 'Loại tăng, giảm, điều chỉnh' }, { mark: '19', head: 'Ghi chú' },
];

const month = (p?: string) => (p ? p.split('-').reverse().join('/') : '');
const day = (d?: string) => (d ? formatDay(d) : '');

export function d02Cells(l: InsuranceDeclarationLine, i: number): (string | number)[] {
  const x = (k: typeof l.laborContract) => (l.laborContract === k ? 'x' : '');
  return [
    String(i + 1), l.name, l.socialNo ?? '', day(l.birthDate), [l.jobTitle, l.workplace].filter(Boolean).join('. '),
    l.salary, '', '', '', '', '', x('KHONG_THOI_HAN'), x('CO_THOI_HAN'), x('KHAC'),
    day(l.effectiveDate ?? (l.kind === 'TANG_MOI' ? l.contractDate : undefined)), month(l.fromMonth), month(l.toMonth), l.clinic ?? '', 'Bản điện tử', CHANGE_LABEL[l.kind], l.note ?? '',
  ];
}
export const d02Rows = (d: InsuranceDeclaration): BookRow[] => d.lines.map((l, i) => ({ cells: d02Cells(l, i) }));
