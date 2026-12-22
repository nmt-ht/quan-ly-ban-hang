// Shapes of /api/accounting/costing (backend src/modules/accounting/costing.ts). Trường null có thể vắng trong câu trả lời.

/** TUC_THOI: bình quân tức thời (mỗi phiếu lấy giá lúc lưu); CUOI_KY: bình quân cuối kỳ (mỗi tháng tính lại một lần). */
export type CostingMethod = 'TUC_THOI' | 'CUOI_KY';
export type CostingStatus = 'TRONG' | 'CHUA_TINH' | 'DA_TINH' | 'CAN_TINH_LAI';

export interface CostingMonth {
  month: string; // YYYY-MM
  status: CostingStatus;
  /** Lý do không tính, tính lại hay huỷ được (đã khoá sổ, đã kết chuyển…). */
  blocker?: string | null;
  run?: { id: string; createdAt: string; createdByName: string; cogsDelta: number; canUndo: boolean } | null;
}

export interface CostingOverview { year: number; method: CostingMethod; months: CostingMonth[] }

export interface CostingRow {
  productId: string; code: string; name: string; unit: string; account: string;
  openingQuantity: number; openingValue: number;
  inQuantity: number; inValue: number;
  average?: number | null;
  reason?: string | null;
  outQuantity: number; outBefore: number; outValue: number;
  closingQuantity: number; closingValue: number;
}

export interface CostingSheet {
  month: string;
  rows: CostingRow[];
  cogsDelta: number;
  entry: { accountCode: string; debit: number; credit: number }[];
}
