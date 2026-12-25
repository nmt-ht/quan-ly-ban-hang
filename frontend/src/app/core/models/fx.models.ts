// Shapes of /api/accounting/fx (backend src/modules/fx/fx.module.ts). Trường null có thể vắng trong câu trả lời.
export type FxSide = 'KHACH_HANG' | 'NHA_CUNG_CAP';
export interface FxAccountView { id: string; name: string; currency: string; isActive: boolean; fx: number; vnd: number; bookRate: number }
export interface FxRateView { currency: string; date: string; rate: number; updatedBy: string }
export interface FxDocument { side: FxSide; partnerId: string; partnerName: string; ref: string; currency: string; date: string; vndOpen: number; fxOpen: number; bookRate: number }
export interface FxDifferenceView { id: string; code: string; date: string; side: FxSide; ref: string; currency: string; fxAmount: number; bookRate: number; rate: number; amount: number; voucherCode?: string }
export interface FxRevaluationView { id: string; date: string; rates: { currency: string; rate: number }[]; gain: number; createdBy: string; isCancelled: boolean; canUndo: boolean }
export interface FxOverview { accounts: FxAccountView[]; rates: FxRateView[]; documents: FxDocument[]; differences: FxDifferenceView[]; revaluations: FxRevaluationView[] }
export interface FxVoucherInput {
  kind: 'THU' | 'CHI'; date: string; accountId: string; category: string; partnerId?: string; fxAmount: number; rate?: number; lines?: { ref: string; fxAmount: number }[]; description?: string;
}
export interface FxPreview {
  date: string; rates: { currency: string; rate: number }[]; missing: string[]; gain: number;
  cash: { accountId: string; name: string; currency: string; fx: number; before: number; after: number; difference: number }[];
  debts: (FxDocument & { after: number; difference: number })[];
}
