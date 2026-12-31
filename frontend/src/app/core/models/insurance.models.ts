/** Kê khai bảo hiểm (D02-LT). API bỏ các giá trị null nên mục chưa có thì vắng. */
export type LaborContract = 'KHONG_THOI_HAN' | 'CO_THOI_HAN' | 'KHAC';
export type InsuranceChange =
  | 'TANG_MOI' | 'TANG_LAI' | 'DIEU_CHINH_LUONG' | 'DIEU_CHINH_CHUC_DANH'
  | 'GIAM_NGHI_VIEC' | 'GIAM_NGHI_HUU' | 'GIAM_OM_DAU' | 'GIAM_THAI_SAN' | 'GIAM_KHONG_LUONG' | 'GIAM_TAM_HOAN' | 'GIAM_KHAC';

/** Hồ sơ tham gia bảo hiểm của nhân viên. */
export interface InsuranceProfile {
  socialNo?: string; birthDate?: string; jobTitle?: string; workplace?: string; laborContract?: LaborContract | null; contractDate?: string; clinic?: string;
}

interface InsurancePerson extends InsuranceProfile {
  employeeId: string; code: string; name: string; kind: InsuranceChange; salary: number; previousSalary?: number;
  /** YYYY-MM */
  fromMonth: string;
  /** Mục D02-LT cần mà hồ sơ nhân viên còn trống. */
  missing: string[];
}
export type InsuranceSuggestion = InsurancePerson;
export interface InsuranceDeclarationLine extends InsurancePerson { toMonth?: string; effectiveDate?: string; note?: string }
export interface InsuranceDeclaration { id: string; period: string; date: string; no?: string; note?: string; isOpening: boolean; createdBy: string; lines: InsuranceDeclarationLine[] }

export interface InsuranceTotals { people: number; fund: number; bhxh: number; bhyt: number; bhtn: number; total: number }
export interface InsuranceUnit {
  code?: string; office?: string; representative?: string; representativeNo?: string; businessKind?: string; industry?: string; payMethod?: string; subject?: string;
}
export interface InsuranceMonth {
  period: string;
  /** Tháng này đã chốt lương; chưa thì các mức đóng là tính thử. */
  hasRun: boolean;
  /** Đã từng ghi nhận người tham gia. */
  started: boolean;
  unit: InsuranceUnit; suggestions: InsuranceSuggestion[];
  participants: { employeeId: string; code: string; name: string; socialNo?: string; jobTitle?: string; salary: number; since: string }[];
  declared: InsuranceTotals; payroll: InsuranceTotals;
}

export interface InsuranceLineInput { employeeId: string; kind: InsuranceChange; salary: number; fromMonth: string; toMonth?: string; effectiveDate?: string; note?: string }
export interface InsuranceDeclarationInput { period: string; date?: string; no?: string; note?: string; isOpening?: boolean; lines: InsuranceLineInput[] }
