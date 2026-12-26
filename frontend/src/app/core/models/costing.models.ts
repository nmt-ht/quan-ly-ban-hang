// Shapes of /api/accounting/costing (backend src/modules/accounting/costing.ts). Trường null có thể vắng trong câu trả lời.

/** TUC_THOI: bình quân tức thời (mỗi phiếu lấy giá lúc lưu); CUOI_KY: bình quân cuối kỳ (mỗi tháng tính lại một lần); NHAP_TRUOC: nhập trước xuất trước, cũng tính theo tháng. */
export type CostingMethod = 'TUC_THOI' | 'CUOI_KY' | 'NHAP_TRUOC';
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
  /** Giá bình quân của tháng; với nhập trước xuất trước là giá xuất trung bình. */
  average?: number | null;
  reason?: string | null;
  outQuantity: number; outBefore: number; outValue: number;
  closingQuantity: number; closingValue: number;
}

export interface CostingSheet {
  month: string;
  /** Cách tính của bảng này; bảng đã tính giữ cách tính lúc đó. */
  method: CostingMethod;
  rows: CostingRow[];
  cogsDelta: number;
  entry: { accountCode: string; debit: number; credit: number }[];
}

// Shapes of /api/accounting/cost-allocations (backend src/modules/accounting/cost-allocations.ts).
export type AllocationCriterion = 'VAT_TU' | 'NHAN_CONG' | 'SAN_LUONG' | 'HE_SO';
export interface AllocationOrder {
  id: string; code: string; status: string; completeDate?: string; productId: string; productCode: string; productName: string;
  quantity: number; coefficient: number; piecework: number; material: number; directLabor: number;
}
export interface AllocationRun { id: string; labor: number; overhead: number; criterion: AllocationCriterion; createdBy: string; isCancelled: boolean; toCogs: number; orders: string[] }
export interface AllocationView {
  month: string; method: CostingMethod; ledgerActive: boolean; pool: { labor: number; overhead: number }; orders: AllocationOrder[]; runs: AllocationRun[];
}
export interface AllocationInput {
  month: string; labor: number; overhead: number; criterion: AllocationCriterion; orderIds: string[]; coefficients?: { productId: string; value: number }[];
}
export interface ProductionSheetRow {
  id: string; code: string; productCode: string; productName: string; quantity: number; produced: number; done: boolean;
  opening: number; material: number; labor: number; overhead: number; finished: number; closing: number; unitCost: number;
}
export interface ProductionSheet { month: string; rows: ProductionSheetRow[]; balance: { ledger: number; wip: number; unallocated: number; difference: number } }
