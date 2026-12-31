/** Sổ tài sản cố định (S09-DNN), sổ theo nơi sử dụng (S10-DNN) và thẻ tài sản (S11-DNN). API bỏ các giá trị null. */
export interface AssetYearRow {
  id: string; code: string; name: string; department?: string; usageStartDate: string;
  /** Đưa vào sử dụng trong năm. */
  isNew: boolean;
  /** Đầu năm, hoặc lúc đưa vào sử dụng nếu là tài sản mới. */
  firstCost: number; firstAccumulated: number;
  /** % khấu hao một năm theo mức đang áp dụng, và số đã trích trong năm. */
  rate: number; depreciation: number;
  /** Cuối kỳ, hoặc lúc ghi giảm. */
  lastCost: number; lastAccumulated: number;
  changes: { date: string; code: string; reason: string; cost: number; accumulated: number }[];
  disposal?: { date: string; code?: string; reason: string };
}
export interface AssetYearBook {
  year: number; from: string; to: string; rows: AssetYearRow[];
  opening: { cost: number; accumulated: number }; closing: { cost: number; accumulated: number };
  /** So với TK 211, 214 cuối kỳ; rỗng khi sổ cái chưa bật. */
  ledger: { account: string; book: number; ledger: number; difference: number }[];
}

export interface AssetPlaceRow { kind: 'open' | 'in' | 'out'; date: string; docCode: string; code: string; name: string; quantity: number; amount: number; reason: string }
export interface AssetPlaceBook { department: string; rows: AssetPlaceRow[]; closingQuantity: number; closingAmount: number }
export interface AssetPlacesView { year: number; from: string; to: string; books: AssetPlaceBook[] }

export interface AssetCardView {
  id: string; code: string; name: string; department?: string; usageStartDate: string; usefulLifeMonths: number; note?: string;
  costs: { date: string; code?: string; reason: string; cost: number }[];
  openingAccumulated: number;
  years: { year: string; amount: number; total: number }[];
  disposal?: { date: string; code?: string; reason: string };
}
