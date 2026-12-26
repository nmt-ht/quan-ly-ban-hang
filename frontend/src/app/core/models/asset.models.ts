export interface AssetTransferInput { assetId: string; date: string; toDepartment: string; toAccount?: string; reason?: string }

export interface AssetTransferView {
  id: string; code: string; assetId: string; assetCode: string; assetName: string; date: string;
  fromDepartment?: string; toDepartment: string; fromAccount: string; toAccount: string; reason?: string;
  isCancelled: boolean; cancelReason?: string; createdBy: string;
}

export type AssetAdjustmentKind = 'NANG_CAP' | 'DANH_GIA_LAI';

/** Nâng cấp gửi `amount`; đánh giá lại gửi `cost`, `accumulated`. */
export interface AssetAdjustmentInput {
  assetId: string; kind: AssetAdjustmentKind; date: string; reason: string; amount?: number; cost?: number; accumulated?: number; remainingMonths?: number; counterAccount?: string;
}

export interface AssetAdjustmentView {
  id: string; code: string; assetId: string; assetCode: string; assetName: string; kind: AssetAdjustmentKind; date: string; reason: string;
  fromCost: number; toCost: number; fromAccumulated: number; toAccumulated: number; fromMonths: number; toMonths: number;
  /** Trống = chi phí nâng cấp đã ghi vào 211 từ hoá đơn mua. */
  counterAccount?: string;
  isCancelled: boolean; cancelReason?: string; createdBy: string;
}

export type AssetCondition = 'TOT' | 'HONG' | 'KHONG_CAN' | 'MAT';

export interface AssetBookRow { assetId: string; code: string; name: string; department?: string; cost: number; accumulated: number; remaining: number;
  /** Chỉ có ở công cụ dụng cụ. */
  quantity?: number;
}

export interface AssetCountInput {
  date: string; members?: string; note?: string;
  /** `actualQuantity` (số đếm được) chỉ gửi khi kiểm kê công cụ dụng cụ. */
  lines: { assetId: string; condition: AssetCondition; actualQuantity?: number; note?: string }[];
  extras: { name: string; department?: string; actualQuantity?: number; note?: string }[];
}

export interface AssetCountLineView {
  /** Trống = tài sản thừa, chưa có trên sổ. */
  assetId?: string; code?: string; name: string; department?: string; cost: number; accumulated: number; remaining: number;
  condition: AssetCondition; note?: string; quantity?: number; actualQuantity?: number;
  /** Đã thanh lý sau khi kiểm kê. */
  disposed: boolean;
}

export interface AssetCountView {
  id: string; code: string; date: string; members?: string; note?: string; isCancelled: boolean; cancelReason?: string; createdBy: string; lines: AssetCountLineView[];
}
