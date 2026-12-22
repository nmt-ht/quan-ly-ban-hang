/** Sổ chi tiết vật tư hàng hoá (S06-DNN) và bảng tổng hợp chi tiết (S07-DNN). Số lượng theo ĐVT chính. */
export interface StockSum {
  openingQuantity: number; openingValue: number; inQuantity: number; inValue: number;
  outQuantity: number; outValue: number; closingQuantity: number; closingValue: number;
}

export interface StockSummaryRow extends StockSum { productId: string; code: string; name: string; unit: string; account: string }

export interface StockSummaryView {
  from: string;
  to: string;
  rows: StockSummaryRow[];
  totals: { openingValue: number; inValue: number; outValue: number; closingValue: number };
  /** Đối chiếu tồn cuối kỳ với sổ cái; rỗng khi sổ cái chưa bật. `matched`: bằng nhau, hoặc chỉ lệch trong mức làm tròn. */
  ledger: { account: string; book: number; ledger: number; difference: number; matched: boolean }[];
  /** Số dòng phiếu kho chưa có giá vốn (lập trước khi phần mềm chốt giá vốn). */
  uncosted: number;
}

export interface StockBookRow {
  date: string;
  code: string;
  /** Id phiếu kho để mở; null với chi phí mua hàng phân bổ. */
  link: string | null;
  description: string;
  counterAccount: string;
  unitCost: number | null;
  inQuantity: number; inValue: number; outQuantity: number; outValue: number; balanceQuantity: number; balanceValue: number;
}

export interface StockBookView {
  product: { id: string; code: string; name: string; unit: string; account: string };
  from: string;
  to: string;
  rows: StockBookRow[];
  sum: StockSum;
  uncosted: number;
}

/** Số dư đầu kỳ 131 / 331 theo đối tượng. */
export interface PartnerOpeningRow { partnerId: string; code: string; name: string; debit: number; credit: number }
export interface PartnerOpeningsView {
  code: string;
  period: string;
  /** Năm trước đã đóng sổ: số dư do đóng sổ chuyển sang, không sửa ở đây. */
  locked: boolean;
  account: { debit: number; credit: number };
  rows: PartnerOpeningRow[];
}
