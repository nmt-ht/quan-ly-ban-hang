export interface AssetTransferInput { assetId: string; date: string; toDepartment: string; toAccount?: string; reason?: string }

export interface AssetTransferView {
  id: string; code: string; assetId: string; assetCode: string; assetName: string; date: string;
  fromDepartment?: string; toDepartment: string; fromAccount: string; toAccount: string; reason?: string;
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
