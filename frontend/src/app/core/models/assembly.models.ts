export type AssemblyKind = 'LAP_RAP' | 'THAO_DO';

export interface AssemblyLineView {
  productId: string; productCode: string; productName: string; unit: string; quantity: number;
  /** Tháo dỡ: phần trăm giá trị của hàng bị tháo mà bộ phận này nhận. */
  percent?: number;
  /** Vắng khi chức vụ không được xem giá vốn. */
  unitCost?: number;
}

export interface AssemblyView {
  id: string; code: string; kind: AssemblyKind; date: string; productId: string; productCode: string; productName: string; unit: string; quantity: number;
  fromWarehouseId: string; fromWarehouse: string; toWarehouseId: string; toWarehouse: string; note?: string; isCancelled: boolean; cancelReason?: string; createdBy: string;
  issueId?: string; issueCode?: string; receiptId?: string; receiptCode?: string;
  value?: number;
  lines: AssemblyLineView[];
}

export interface AssemblyInput {
  kind: AssemblyKind; date: string; productId: string; quantity: number; fromWarehouseId: string; toWarehouseId: string; note?: string;
  lines: { productId: string; quantity: number; percent?: number }[];
}
