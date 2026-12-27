/** Sổ kế toán hộ kinh doanh theo Thông tư 152/2025/TT-BTC (S1a, S2a, S2b, S2c, S2e-HKD) và thiết lập thuế từng năm. */
export type TaxGroupKey = 'PHAN_PHOI' | 'SAN_XUAT' | 'DICH_VU' | 'CHO_THUE' | 'KHAC';
export type RevenueBand = 'MIEN' | 'DEN_3_TY' | 'DEN_50_TY' | 'TREN_50_TY';
export type TaxMethod = 'DOANH_THU' | 'THU_NHAP';
export type ExpenseKey = 'a' | 'b' | 'c' | 'd' | 'dd' | 'e' | 'KHONG_TRU';

export const TAX_GROUP_LABEL: Record<TaxGroupKey, string> = {
  PHAN_PHOI: 'Phân phối, cung cấp hàng hoá',
  SAN_XUAT: 'Sản xuất, vận tải, dịch vụ có gắn với hàng hoá',
  DICH_VU: 'Dịch vụ không gắn với hàng hoá',
  CHO_THUE: 'Cho thuê tài sản',
  KHAC: 'Hoạt động kinh doanh khác',
};

export interface TaxGroupRate { key: TaxGroupKey; vat: number; pit: number }

export interface HouseholdSetup {
  band: RevenueBand;
  method: TaxMethod | null;
  exemptRevenue: number;
  exemptGroup: TaxGroupKey | null;
  mainGroup: TaxGroupKey;
  groups: TaxGroupRate[];
  incomeRate: number;
  pitReduction: number;
  expenseMap: Record<string, ExpenseKey>;
  place: string | null;
  ownerName: string | null;
}

export interface HouseholdSettingsView {
  year: number;
  /** false = năm này chưa lưu, `setup` là số điền sẵn. */
  saved: boolean;
  updatedAt: string | null;
  updatedByName: string | null;
  setup: HouseholdSetup;
  revenue: number;
  lastYearRevenue: number;
  suggestedBand: RevenueBand;
  defaults: { groups: TaxGroupRate[]; incomeRate: Record<RevenueBand, number>; exemptRevenue: number };
  expenseAccounts: { code: string; name: string }[];
  ledgerStartDate: string | null;
  costingMethod: 'TUC_THOI' | 'CUOI_KY' | 'NHAP_TRUOC';
}

interface HouseholdBook { from: string; to: string; saved: boolean; setup: HouseholdSetup; form: string; truncated: boolean; warnings: string[] }

export interface HouseholdRevenueRow { date: string; code: string; link: string | null; description: string; group: TaxGroupKey; amount: number; vat: number }
export interface HouseholdRevenueView extends HouseholdBook {
  groups: { key: TaxGroupKey; label: string; revenue: number; vatRate: number; vat: number; pitRate: number; pitBase: number; pit: number }[];
  rows: HouseholdRevenueRow[];
  /** `pit` chưa trừ phần được giảm, `pitPayable` đã trừ. */
  totals: { revenue: number; vat: number; pitBase: number; pit: number; pitPayable: number };
  yearToDate: number;
}

export interface HouseholdExpenseRow { date: string; code: string; description: string; accountCode: string; key: ExpenseKey; amount: number }
export interface HouseholdIncomeView extends HouseholdBook {
  taxed: boolean;
  ledgerStartDate: string | null;
  revenue: number;
  expense: number;
  income: number;
  tax: number;
  payable: number;
  yearToDate: { revenue: number; expense: number; income: number; tax: number; payable: number };
  expenses: { key: ExpenseKey; label: string; amount: number }[];
  rows: HouseholdExpenseRow[];
}

export interface HouseholdMoneyAccount {
  id: string; type: 'TIEN_MAT' | 'NGAN_HANG'; name: string; bankName: string | null; accountNumber: string | null;
  opening: number; received: number; paid: number; closing: number;
  rows: { date: string; id: string; code: string; description: string; received: number; paid: number }[];
}
export interface HouseholdMoneyView extends HouseholdBook { accounts: HouseholdMoneyAccount[] }
