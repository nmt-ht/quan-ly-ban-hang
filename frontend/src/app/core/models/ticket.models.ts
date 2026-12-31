// Yêu cầu hỗ trợ, bảo hành sau bán (YC…). Máy chủ bỏ các trường trống nên phần lớn là tuỳ chọn.
export type TicketKind = 'BAO_HANH' | 'SUA_CHUA' | 'KHIEU_NAI' | 'HOI_DAP';
export type TicketStatus = 'MOI' | 'DANG_XU_LY' | 'CHO_KHACH' | 'DA_XONG' | 'HUY';
export type TicketResult = 'DA_SUA' | 'DOI_HANG' | 'TRA_HANG' | 'GIAM_GIA' | 'HUONG_DAN' | 'TU_CHOI';

export interface TicketDraft {
  kind: TicketKind;
  urgent: boolean;
  title: string;
  description?: string;
  customerId: string;
  contactName?: string;
  contactPhone?: string;
  orderId?: string;
  productId?: string;
  quantity?: number;
  serial?: string;
  receivedDate: string;
  dueDate?: string;
  warrantyUntil?: string;
  goodsInDate?: string;
  goodsOutDate?: string;
  assignee?: string;
}

export interface Ticket extends TicketDraft {
  id: string;
  code: string;
  status: TicketStatus;
  customerCode: string;
  customerName: string;
  orderCode?: string;
  productCode?: string;
  productName?: string;
  unit?: string;
  assigneeName?: string;
  result?: TicketResult;
  resolution?: string;
  closedDate?: string;
  cancelReason?: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface TicketNote { id: string; at: string; byName: string; text: string; status?: TicketStatus }

export interface TicketDetail extends Ticket {
  notes: TicketNote[];
  canNote: boolean;
  canOpenOrder: boolean;
  documents: { kind: 'TRA_HANG' | 'GIAM_GIA'; code: string; date: string }[];
}

/** Một lần khách nhận một mặt hàng. */
export interface Purchase {
  orderId: string; orderCode: string; customerId: string; customerCode: string; customerName: string; phone?: string;
  productId: string; productCode: string; productName: string; unit: string; quantity: number; returned: number;
  deliveredDate: string; warrantyMonths: number; warrantyUntil?: string; serial?: string; openTickets: string[];
}

export interface TicketStats {
  total: number; done: number; averageDays?: number; late: number;
  kinds: { kind: TicketKind; count: number }[];
  results: { result: TicketResult; count: number }[];
  products: { productId: string; code: string; name: string; unit: string; count: number; warranty: number; delivered: number; averageDays?: number }[];
}
