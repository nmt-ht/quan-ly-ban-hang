// Shapes of /api/stock-lots (backend src/modules/inventory/stock-lots.ts). Trường null có thể vắng trong câu trả lời.
import { TrackMode, WarehouseVoucherType } from './domain.models';

export interface LotRow { lotId: string; productId: string; lotNo: string; expiryDate?: string | null; note?: string | null; warehouseId?: string | null; quantity: number }
export interface UnassignedStock { productId: string; warehouseId: string; quantity: number }
export interface LotList { rows: LotRow[]; more: boolean; unassigned: UnassignedStock[] }

/** Dòng phiếu kho chưa ghi đủ lô; quantity có dấu: − là hàng ra. */
export interface PendingLotLine {
  lineId: string; voucherId: string; code: string; type: WarehouseVoucherType; date: string; productId: string; warehouseId: string; quantity: number; assigned: number;
}

export interface LotQuantity { lotNo: string; expiryDate?: string | null; quantity: number }
export interface LotProduct { id: string; code: string; name: string; baseUnit: string; trackMode: TrackMode }
export interface VoucherLotLine { lineId: string; product: LotProduct; incoming: boolean; quantity: number; lots: LotQuantity[]; available: LotQuantity[] }
export interface VoucherLots { id: string; code: string; type: WarehouseVoucherType; isCancelled: boolean; lines: VoucherLotLine[] }

export interface LotMove {
  id: string; opening: boolean; voucherId?: string | null; code?: string | null; type?: WarehouseVoucherType | null; cancelled: boolean; date: string;
  warehouseId: string; quantity: number; reason?: string | null; partners: string[]; createdByName: string;
}
export interface LotHistory { id: string; lotNo: string; expiryDate?: string | null; note?: string | null; product: LotProduct & { warrantyMonths: number }; moves: LotMove[] }

/** Lô gửi lên máy chủ. */
export interface LotInput { lotNo: string; quantity: number; expiryDate?: string }
