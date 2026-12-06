/** Nhãn loại tài khoản và thứ tự hiển thị như bảng cân đối / bảng hệ thống TK TT133. */
export const ACCOUNT_KIND_LABEL: Record<string, string> = {
  TAI_SAN: 'Tài sản', NO_PHAI_TRA: 'Nợ phải trả', VON_CSH: 'Vốn CSH', DOANH_THU: 'Doanh thu', CHI_PHI: 'Chi phí', KQKD: 'Xác định KQKD',
};
export const ACCOUNT_KIND_ORDER = ['TAI_SAN', 'NO_PHAI_TRA', 'VON_CSH', 'DOANH_THU', 'CHI_PHI', 'KQKD'] as const;
