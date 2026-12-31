import { MaterialStatus } from './material-needs.models';

/** Lịch sản xuất theo năng lực tổ. API bỏ các giá trị null: `finish` vắng = quá tầm xếp lịch (hơn hai năm). */
export interface PlannedStep { name: string; team?: string; start: string; end: string; hours: number; waitDays: number }
export interface PlanResult { finish?: string; gaps: string[]; heldBy?: { team: string; days: number }; steps: PlannedStep[] }

export interface ScheduleOrderInfo {
  id: string; code: string; status: 'NHAP' | 'DANG_SAN_XUAT'; urgent: boolean; productName: string; unit: string; quantity: number; customerName: string; neededByDate?: string;
  /** Vắng = lệnh đang làm, vật tư đã xuất. */
  material?: { status: MaterialStatus; ready?: string; missing: { code: string; name: string; unit: string; short: number; undated: number }[] };
}
export interface ScheduledOrder extends ScheduleOrderInfo, PlanResult { late: boolean }
export interface TeamDay { hours: number; jobs: { orderId: string; code: string; productName: string; step: string; hours: number }[] }
export interface TeamSchedule {
  name: string;
  /** Giờ công mỗi ngày. */
  capacity: number;
  /** Tổng giờ công còn phải làm của các lệnh đang mở. */
  backlog: number; busyUntil?: string; days: TeamDay[];
}
export interface ProductionSchedule { today: string; days: string[]; teams: TeamSchedule[]; orders: ScheduledOrder[]; withoutSteps: ScheduleOrderInfo[] }

export interface TeamCapacity { name: string; workers: number; hours: number }
export interface CapacityInput {
  teams: TeamCapacity[];
  /** 1 = thứ Hai … 7 = Chủ nhật. */
  workdays: number[]; holidays: { date: string; name: string }[];
}
export interface WorkshopCapacity extends CapacityInput {
  /** Tổ có tên trong công đoạn mà chưa khai năng lực. */
  missing: string[];
}

export interface ProductionEstimate {
  productName: string; unit: string; quantity: number; openOrders: number; withoutSteps: number; normal: PlanResult;
  urgent: PlanResult & { madeLate: { id: string; code: string; customerName: string; neededByDate: string; finish?: string }[] };
}
