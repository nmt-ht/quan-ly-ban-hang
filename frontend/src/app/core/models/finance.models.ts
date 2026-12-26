/** Khế ước vay (TK 341): giải ngân là phiếu thu, trả gốc và trả lãi là phiếu chi. */
export type LoanState = 'CHUA_GIAI_NGAN' | 'DANG_VAY' | 'QUA_HAN' | 'DA_TAT_TOAN' | 'DA_HUY';

export interface LoanInput {
  lender: string; contractNo?: string; startDate: string; dueDate: string; limitAmount: number; annualRate: number; dayBasis?: 365 | 360;
  /** Ngày trả lãi hằng tháng; bỏ trống = trả lãi cùng gốc khi đáo hạn. */
  interestDay?: number;
  /** Dư nợ gốc mang sang từ trước khi dùng phần mềm; đã nằm trong số dư đầu kỳ TK 341 nên không ghi sổ lần nữa. */
  openingPrincipal?: number; openingDate?: string; note?: string;
}

export interface LoanEntryView {
  id: string; kind: 'GIAI_NGAN' | 'TRA_NO'; date: string; principal: number; interest: number; balance?: number; note?: string;
  voucherCode?: string; interestVoucherCode?: string; isCancelled: boolean; cancelReason?: string; createdBy: string;
}

export interface LoanView {
  id: string; code: string; lender: string; contractNo?: string; startDate: string; dueDate: string; limitAmount: number; openingPrincipal: number; openingDate?: string;
  annualRate: number; dayBasis: number; interestDay?: number; note?: string; state: LoanState; drawn: number; repaid: number; interestPaid: number; balance: number;
  /** Lãi tính từ ngày này đến hôm nay, chưa trả. */
  interestFrom?: string; accrued: number;
  /** Lãi đã trích vào chi phí (TK 335) mà chưa trả. */
  accruedUnpaid: number;
  accruals: { period: string; from: string; to: string; amount: number }[];
  entries: LoanEntryView[];
}

export interface LoanInterest { from?: string; to: string; balance: number; amount: number }

/** Doanh thu nhận trước (TK 3387): khách trả một lần, mỗi tháng ghi nhận một phần vào doanh thu. */
export type DeferredStatus = 'DANG_PHAN_BO' | 'HET_PHAN_BO' | 'KET_THUC';

export interface DeferredRevenueInput {
  customerId: string; name: string; date: string; accountId: string; amount: number; vatRate: number; startPeriod: string; months: number;
  revenueAccount?: string; invoiceSeries?: string; invoiceNo?: string;
}

export interface DeferredRevenueView {
  id: string; code: string; customerId: string; customerName: string; name: string; date: string; amount: number; vatRate: number; vat: number;
  startPeriod: string; endPeriod: string; months: number; revenueAccount: string; recognized: number; remaining: number; status: DeferredStatus;
  invoiceSeries?: string; invoiceNo?: string; voucherCode: string; isCancelled: boolean; cancelReason?: string; createdBy: string;
  ended?: { date: string; reason?: string; amount: number; vat?: number; invoiceNo?: string; voucherCode?: string };
  entries: { period: string; amount: number }[];
}

export interface BudgetRow { accountCode: string; name: string; side: 'THU' | 'CHI'; planned: boolean; plan: number[]; actual: number[] }
/** `month` = so sánh đến hết tháng này của năm; 0 = năm chưa tới. */
export interface BudgetView { year: number; month: number; rows: BudgetRow[]; overspent: { accountCode: string; name: string; plan: number; actual: number }[] }

export interface RatioView { key: string; group: string; label: string; formula: string; unit: 'lần' | '%' | 'ngày'; value?: number; prior?: number }
export interface RatiosView {
  date: string; from: string; priorDate: string; priorFrom: string; balanced: boolean; unmapped: string[];
  figures: { label: string; value: number; prior: number }[]; ratios: RatioView[];
}
