// Hoá đơn bán ra phát hành ngoài phần mềm (cổng MISA…) — dạng server trả về (khoá null bị bỏ nên trường có thể vắng).

/** Một đợt giao (hoặc cả đơn) chưa có hoá đơn. `ref` đi kèm file xuất và quay về cùng số hoá đơn. */
export interface OutstandingItem {
  ref: string;
  orderId: string;
  orderCode: string;
  deliveryId: string | null;
  date: string;
  customerName: string;
  taxCode: string;
  amount: number;
  /** Đơn bán lẻ tại quầy: người mua lấy hoá đơn sửa được ngay trên trang này. */
  retail?: boolean;
  /** Người mua đang ghi trên đơn bán lẻ; null = khách không lấy hoá đơn lẻ. */
  buyer?: BuyerView | null;
}

export interface OutstandingView {
  from: string;
  to: string;
  items: OutstandingItem[];
  truncated: boolean;
}

export interface InvoiceLineView {
  no: number;
  /** 1 hàng hoá · 2 khuyến mại · 3 chiết khấu · 4 ghi chú */
  nature: 1 | 2 | 3 | 4;
  name: string;
  unit: string;
  quantity?: number;
  unitPrice?: number;
  amount: number;
  vat?: string;
}

export interface BuyerView {
  companyName: string;
  name: string;
  taxCode: string;
  idNumber: string;
  address: string;
  email: string;
  phone: string;
}

export interface ExportDatum {
  orderId: string;
  deliveryId?: string;
  ref?: string;
  orderCode?: string;
  /** Hoá đơn điều chỉnh: hoá đơn gốc cần chọn trên cổng. */
  originalNo?: string;
  error?: string;
  invoice?: {
    issueDate: string;
    buyer: BuyerView;
    lines: InvoiceLineView[];
    taxable: number;
    vatAmount: number;
    total: number;
  };
}

export interface RecordedInvoice {
  id: string;
  kind: string;
  status: 'PENDING' | 'ISSUED' | 'FAILED' | 'REPLACED' | 'VOID';
  provider: string;
  templateCode: string;
  series: string;
  number?: string;
  issueDate: string;
  taxable: number;
  vat: number;
  total: number;
  reason?: string;
  orderId: string;
  orderCode: string;
  customerName: string;
  /** Hoá đơn gộp theo ngày (bán lẻ): gỡ ghi nhận qua đường của hoá đơn gộp. */
  batch?: boolean;
  buyer?: BuyerView | null;
  /** Hoá đơn được điều chỉnh hoặc bị thay thế, và phiếu trả hàng / giảm giá của hoá đơn điều chỉnh. */
  originalNo?: string;
  sourceCode?: string;
  /** Đã có hoá đơn điều chỉnh: không gỡ, không thay thế được nữa. */
  adjusted?: boolean;
}

/** Phiếu trả hàng hoặc giảm giá lập sau hoá đơn, chưa có hoá đơn điều chỉnh. */
export interface AdjustItem {
  source: 'RETURN' | 'ALLOWANCE';
  sourceId: string;
  code: string;
  date: string;
  reason: string;
  amount: number;
  orderId: string;
  orderCode: string;
  customerName: string;
  /** Các hoá đơn còn hiệu lực của đơn, gần nhất trước. */
  originals: { id: string; batch: boolean; label: string; issueDate: string; total: number }[];
}

export interface InvoiceNoInput { templateCode: '1' | '2'; series: string; number: string; issueDate: string }
export type AdjustInput = InvoiceNoInput & { source: AdjustItem['source']; sourceId: string; originalId?: string };
export type ReplaceInput = InvoiceNoInput & { originalId: string; reason: string; buyer?: Pick<BuyerView, 'companyName' | 'name' | 'taxCode' | 'address' | 'email'> };

/** Một đợt giao bán lẻ chờ vào hoá đơn gộp của ngày. */
export interface DailyItem {
  deliveryId: string;
  orderId: string;
  orderCode: string;
  /** Giá trị lên hoá đơn: đã trừ hàng trả và giảm giá. */
  amount: number;
  /** Tiền hàng trả và giảm giá đã trừ (gồm thuế). */
  reduced: number;
  at: string;
}

export interface DailyBatch {
  id: string;
  status: 'ISSUED' | 'VOID';
  templateCode: string;
  series: string;
  number: string;
  date: string;
  issueDate: string;
  taxable: number;
  vat: number;
  total: number;
  reason: string | null;
  orderCount: number;
}

export interface DailyView {
  date: string;
  items: DailyItem[];
  total: number;
  batches: DailyBatch[];
}

export interface DailyRecordInput {
  date: string;
  deliveryIds: string[];
  templateCode: '1' | '2';
  series: string;
  number: string;
  issueDate: string;
}

export interface RecordInvoiceInput {
  orderId: string;
  deliveryId?: string;
  templateCode: '1' | '2';
  series: string;
  number: string;
  issueDate: string;
}

export interface RecordImportRow {
  ref: string;
  number: string;
  issueDate: string;
  series?: string;
  templateCode?: '1' | '2';
}

export interface RecordImportResult {
  dryRun: boolean;
  results: { index: number; ref: string; status: 'OK' | 'SKIPPED' | 'ERROR'; message?: string; orderCode?: string }[];
  summary: { ok: number; skipped: number; errors: number };
}
