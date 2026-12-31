import { PayrollCenterKey } from './domain.models';

export type AttendanceMark = '' | 'X' | 'N' | 'P' | 'L' | 'O' | 'K';

export interface TimesheetLineView {
  employeeId: string; code: string; name: string; center: PayrollCenterKey; payType: 'THANG' | 'KHOAN';
  /** Nhân viên thêm sau khi bảng công đã lưu: đang tính đủ lương tháng. */
  isNew: boolean;
  marks: AttendanceMark[]; otWeekday: number; otWeekend: number; otHoliday: number;
}
export interface TimesheetView { period: string; days: number; saved: boolean; locked: boolean; standardDays: number; updatedBy?: string; lines: TimesheetLineView[] }
export interface TimesheetInput { standardDays: number; lines: Pick<TimesheetLineView, 'employeeId' | 'marks' | 'otWeekday' | 'otWeekend' | 'otHoliday'>[] }

export interface PieceworkInput { employeeId: string; date: string; description: string; quantity: number; unitPrice: number; productionOrderId?: string }
export interface PieceworkRow extends PieceworkInput { id: string; employeeCode: string; employeeName: string; amount: number; orderCode?: string; fromStep: boolean; createdBy: string }
export interface PieceworkView { period: string; locked: boolean; rows: PieceworkRow[]; orders: { id: string; code: string; productName: string }[] }

export type PayrollPaymentKind = 'LUONG' | 'BAO_HIEM' | 'THUE_TNCN';
export interface PayrollPaymentInput {
  kind: PayrollPaymentKind; date: string; accountId: string; period?: string; lines?: { employeeId: string; amount: number }[];
  bhxh?: number; bhyt?: number; bhtn?: number; kpcd?: number; amount?: number;
}
export interface PayrollPaymentView {
  id: string; kind: PayrollPaymentKind; period?: string; date: string; amount: number; bhxh: number; bhyt: number; bhtn: number; kpcd: number;
  voucherCode: string; isCancelled: boolean; cancelReason?: string; createdBy: string; lines: { employeeId: string; code: string; name: string; amount: number }[];
}
export interface PayrollDue { bhxh: number; bhyt: number; bhtn: number; kpcd: number; pit: number }

export interface PitSide { people: number; income: number; taxExempt: number; pit: number; withheldPeople: number; withheldIncome: number; withheldTaxable: number }
export interface PitRow {
  employeeId: string; code: string; name: string; taxCode?: string; taxMode: 'LUY_TIEN' | 'KHAU_TRU'; months: number;
  gross: number; taxExempt: number; insurance: number; deduction: number; taxable: number; pit: number;
}
export type DependentRelation = 'CON' | 'VO_CHONG' | 'CHA_ME' | 'KHAC';
export interface PitYearRow {
  employeeId: string; code: string; name: string; taxCode?: string; months: number;
  income: number; taxExempt: number; insurance: number; withheld: number; authorized: boolean;
  /** Bảng lương đang trừ người phụ thuộc theo số nhập tay, chưa kê tên ai. */
  missingDependents: boolean;
  dependents: { name: string; birthDate: string; taxCode: string; relation: DependentRelation; months: number; from: string; to: string }[];
  deduction: number; taxable: number; due: number; overpaid: number; remaining: number; waived: boolean;
}
export interface PitYearView {
  year: number; waiver: number; people: number; missingPeriods: string[]; contract: PitYearRow[];
  casual: { employeeId: string; code: string; name: string; taxCode?: string; months: number; income: number; taxExempt: number; withheld: number }[];
}
export interface PitView { from: string; to: string; periods: string[]; rows: PitRow[]; contract: PitSide; casual: PitSide; total: PitSide }
