import { ExpenseKey, RevenueBand } from '../../core/models/household.models';

export const BAND_LABEL: Record<RevenueBand, string> = {
  MIEN: 'Trong mức không phải nộp thuế',
  DEN_3_TY: 'Trên mức đó đến 3 tỷ đồng',
  DEN_50_TY: 'Trên 3 tỷ đến 50 tỷ đồng',
  TREN_50_TY: 'Trên 50 tỷ đồng',
};

export const EXPENSE_CHOICES: { key: ExpenseKey; label: string }[] = [
  { key: 'a', label: 'a) Nguyên vật liệu, hàng hoá' }, { key: 'b', label: 'b) Tiền lương, bảo hiểm' }, { key: 'c', label: 'c) Khấu hao tài sản cố định' },
  { key: 'd', label: 'd) Dịch vụ mua ngoài' }, { key: 'dd', label: 'đ) Trả lãi tiền vay' }, { key: 'e', label: 'e) Chi khác' }, { key: 'KHONG_TRU', label: 'Không tính vào chi phí hợp lý' },
];
