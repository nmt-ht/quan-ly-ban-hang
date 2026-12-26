// Chuyển tiền nội bộ, kiểm kê quỹ, đối chiếu sao kê và lưu chuyển tiền tệ — dạng server trả về (khoá null bị bỏ nên trường có thể vắng).

export interface CashTransferView {
  id: string;
  code: string;
  date: string;
  fromAccountId: string;
  fromAccountName: string;
  toAccountId: string;
  toAccountName: string;
  amount: number;
  /** Mua, bán ngoại tệ: số ngoại tệ, mã tiền, lãi (+) lỗ (−) tỷ giá khi bán. */
  fxAmount?: number;
  currency?: string;
  /** Đổi thẳng hai loại ngoại tệ: số nhận về. */
  toFxAmount?: number;
  toCurrency?: string;
  difference?: number;
  description?: string;
  outVoucherCode: string;
  inVoucherCode: string;
  isCancelled: boolean;
  cancelReason?: string;
}

export interface CashTransferInput {
  fromAccountId: string;
  toAccountId: string;
  date: string;
  amount: number;
  fxAmount?: number;
  /** Đổi thẳng hai loại ngoại tệ: số nhận về; `amount` là giá trị VND của số đó. */
  toFxAmount?: number;
  description?: string;
}

export interface AdvanceSettlementLineView {
  accountCode: string;
  description?: string;
  amount: number; // chưa thuế
  vatRate: number;
  vat: number;
  invoiceSeries?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  sellerName?: string;
  sellerTaxCode?: string;
}

export interface AdvanceSettlementView {
  id: string;
  date: string;
  spent: number;
  refund: number;
  topUp: number;
  note?: string;
  voucherCode?: string;
  isCancelled: boolean;
  cancelReason?: string;
  lines: AdvanceSettlementLineView[];
}

export interface AdvanceView {
  id: string;
  code: string;
  date: string;
  dueDate?: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  purpose: string;
  amount: number;
  remaining: number; // còn phải quyết toán
  voucherCode: string;
  isCancelled: boolean;
  cancelReason?: string;
  createdBy: string;
  settlements: AdvanceSettlementView[];
}

export interface AdvanceInput {
  employeeId: string;
  date: string;
  accountId: string;
  amount: number;
  purpose: string;
  dueDate?: string;
}

export interface AdvanceSettlementInput {
  date: string;
  lines: Omit<AdvanceSettlementLineView, 'vat'>[];
  refund?: number;
  accountId?: string;
  note?: string;
}

export interface Denomination {
  value: number;
  count: number;
}

export type CountSettlementKind = 'BOI_THUONG' | 'CHI_PHI' | 'TRA_LAI' | 'THU_NHAP';
export interface CountSettlementInput { kind: CountSettlementKind; date: string; amount: number; personName?: string; note?: string }
export interface CountSettlementView extends CountSettlementInput { id: string; voucherCode?: string; isCancelled: boolean; cancelReason?: string; createdBy: string }

export interface CashCountView {
  id: string;
  code: string;
  date: string;
  accountId: string;
  accountName: string;
  bookAmount: number;
  countedAmount: number;
  difference: number; // thực tế − sổ sách: dương = thừa quỹ
  denominations: Denomination[];
  countedBy?: string;
  note?: string;
  isCancelled: boolean;
  cancelReason?: string;
  createdBy: string;
  /** Xử lý chênh lệch: CHO_XU_LY (Nợ 1381 / Có 3381) hoặc TINH_VAO_KET_QUA (811 / 711), kèm số phiếu thu / chi đã lập. */
  resolution?: CountResolution;
  /** Phần còn treo ở 1381 / 3381, chưa xử lý tiếp. */
  pending: number;
  settlements: CountSettlementView[];
  resolutionVoucherCode?: string;
}

export type CountResolution = 'CHO_XU_LY' | 'TINH_VAO_KET_QUA';

export interface CashCountInput {
  accountId: string;
  date: string;
  denominations: Denomination[];
  countedBy?: string;
  note?: string;
}

export interface StatementLineView {
  id: string;
  date: string;
  description?: string;
  reference?: string;
  amountIn: number;
  amountOut: number;
  voucherId?: string;
  voucherCode?: string;
}

export interface ReconVoucherView {
  id: string;
  code: string;
  date: string;
  kind: 'THU' | 'CHI';
  amount: number;
  category: string;
  description?: string;
  matched: boolean;
}

export interface ReconciliationView {
  account: { id: string; name: string; bankName?: string; accountNumber?: string };
  from: string;
  to: string;
  bookBalance: number;
  lines: StatementLineView[];
  vouchers: ReconVoucherView[];
  summary: { lines: number; matched: number; unmatchedLines: number; unmatchedVouchers: number; unmatchedLinesNet: number; unmatchedVouchersNet: number };
}

export interface StatementRowInput {
  date: string;
  description?: string;
  reference?: string;
  amountIn?: number;
  amountOut?: number;
}

export interface CashFlowItem {
  code: string;
  label: string;
  amount: number;
  total: boolean;
  detail: { account: string; amount: number }[];
}

export type CashFlowMethod = 'direct' | 'indirect';

export interface CashFlowView {
  from: string;
  to: string;
  method: CashFlowMethod;
  items: CashFlowItem[];
  net: number;
  opening: number;
  closing: number;
  check: { ledgerClosing: number; difference: number };
}

export type ForecastStep = 'day' | 'week' | 'month';

export interface ForecastItemView {
  date: string;
  group: 'PHAI_THU' | 'PHAI_TRA' | 'KHAC';
  /** > 0 thu, < 0 chi */
  amount: number;
  /** Vì sao rơi vào ngày đó: đến hạn, khách hẹn, kế hoạch thu nợ, quá hạn phải trả ngay, khoản tự nhập, đơn hàng chưa giao hoặc chưa nhận. */
  basis: 'HAN' | 'HEN' | 'KE_HOACH' | 'QUA_HAN' | 'TU_NHAP' | 'DON_HANG';
  ref: string;
  name: string;
}

export interface PlannedCashInput {
  kind: 'THU' | 'CHI';
  date: string;
  amount: number;
  description: string;
  monthly: boolean;
  untilDate?: string;
}

export interface PlannedCashView extends PlannedCashInput {
  id: string;
  createdBy: string;
}

export interface CashForecastView {
  today: string;
  to: string;
  step: ForecastStep;
  orders: boolean;
  opening: number;
  closing: number;
  accounts: { id: string; name: string; balance: number }[];
  buckets: { from: string; to: string; receivable: number; payable: number; otherIn: number; otherOut: number; net: number; closing: number }[];
  items: ForecastItemView[];
  lowest: { date: string; balance: number };
  firstNegative?: string;
  /** Nợ quá hạn chưa có ngày thu: không cộng vào dự báo. */
  unscheduled: { total: number; customers: { code: string; name: string; amount: number }[] };
  planned: PlannedCashView[];
}

export interface CollectionLineInput {
  customerId: string;
  amount: number;
  planDate: string;
  assigneeId?: string;
  note?: string;
}

export interface CollectionLineView extends CollectionLineInput {
  code: string;
  name: string;
  phone?: string;
  assigneeName?: string;
  /** Phiếu thu trong khoảng ngày của kế hoạch, lập sau khi đưa khách vào kế hoạch. */
  collected: number;
}

export interface CollectionPlanInput {
  fromDate: string;
  toDate: string;
  note?: string;
  lines: CollectionLineInput[];
}

export interface CollectionPlanView {
  id: string;
  code: string;
  fromDate: string;
  toDate: string;
  note?: string;
  isCancelled: boolean;
  cancelReason?: string;
  createdBy: string;
  lines: CollectionLineView[];
}

export interface CollectionSuggestion {
  customerId: string;
  code: string;
  name: string;
  balance: number;
  overdue: number;
  due: number;
  oldestDue: string;
}
