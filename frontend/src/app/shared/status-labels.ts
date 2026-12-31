import { TicketStatus } from '../core/models/ticket.models';
import {
  CustomerType, DeliveryTripStatus, ProductionOrderStatus, ProductType, PurchaseOrderStatus, QuotationStatus, SalesOrderStatus, TrackMode,
} from '../core/models/domain.models';
import { ContractStatus } from '../core/models/contract.models';
import { tagClass } from './tag-class';

export const TRACK_MODE_LABEL: Record<TrackMode, string> = { KHONG: 'Không', LO: 'Theo lô, hạn dùng', SERIAL: 'Theo serial' };

export const STOCK_ACCOUNT_LABEL: Record<string, string> = {
  '152': '152 · Nguyên liệu, vật liệu', '153': '153 · Công cụ, dụng cụ', '155': '155 · Thành phẩm', '156': '156 · Hàng hoá',
};

export const PRODUCT_TYPE_LABEL: Record<ProductType, string> = {
  VAT_TU: 'Vật tư hàng hoá',
  THANH_PHAM: 'Thành phẩm',
  DICH_VU: 'Dịch vụ',
};

// Colour class per tính chất — the colour itself is set in Thiết lập → Màu hiển thị.
export const PRODUCT_TYPE_CLASS: Record<ProductType, string> = {
  VAT_TU: tagClass('product-type', 'VAT_TU'),
  THANH_PHAM: tagClass('product-type', 'THANH_PHAM'),
  DICH_VU: tagClass('product-type', 'DICH_VU'),
};

export const businessStatusClass = (isActive: boolean) => tagClass('business-status', isActive ? 'ACTIVE' : 'INACTIVE');
export const CUSTOMER_TYPE_SHORT: Record<CustomerType, string> = { LE: 'Lẻ', SI: 'Sỉ', DROPSHIP: 'Dropship' };
export const customerTypeClass = (t: CustomerType) => tagClass('customer-type', t);
export const customerStatusClass = (isActive: boolean) => tagClass('customer-status', isActive ? 'ACTIVE' : 'INACTIVE');
export const customerStatusLabel = (isActive: boolean) => (isActive ? 'Đang theo dõi' : 'Ngừng theo dõi');
export const supplierStatusClass = (isActive: boolean) => tagClass('supplier-status', isActive ? 'ACTIVE' : 'INACTIVE');
export const supplierStatusLabel = (isActive: boolean) => (isActive ? 'Còn hợp tác' : 'Ngừng hợp tác');
export const salesOrderStatusClass = (s: SalesOrderStatus) => tagClass('sales-order', s);
export const quotationStatusClass = (s: QuotationView) => tagClass('quotation', s);
export const purchaseOrderStatusClass = (s: PurchaseOrderStatus) => tagClass('purchase-order', s);
export const productionOrderStatusClass = (s: ProductionOrderStatus) => tagClass('production-order', s);
export const deliveryTripStatusClass = (s: DeliveryTripStatus) => tagClass('delivery-trip', s);

// Nhãn trạng thái tiếng Việt, theo docs/crawl (04, 06, 09, 10).
/** Trạng thái báo giá như màn hình hiện: Hết hạn = còn mở mà đã qua ngày hiệu lực. */
export type QuotationView = QuotationStatus | 'HET_HAN';
export const QUOTATION_STATUS_LABEL: Record<QuotationView, string> = {
  MOI: 'Đang chờ khách',
  HET_HAN: 'Hết hạn',
  DA_CHOT: 'Đã lập đơn',
  HUY: 'Đã huỷ',
};
export const quotationView = (q: { status: QuotationStatus; validUntil?: string | null }, today: string): QuotationView =>
  q.status === 'MOI' && !!q.validUntil && q.validUntil.slice(0, 10) < today ? 'HET_HAN' : q.status;

export const CONTRACT_STATUS_LABEL: Record<ContractStatus, string> = {
  DANG_THUC_HIEN: 'Đang thực hiện',
  DA_THANH_LY: 'Đã thanh lý',
  HUY: 'Đã huỷ',
};
export const contractStatusClass = (s: ContractStatus) => tagClass('contract', s);

export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = {
  MOI: 'Mới',
  DANG_XU_LY: 'Đang xử lý',
  CHO_KHACH: 'Chờ khách',
  DA_XONG: 'Đã xong',
  HUY: 'Đã huỷ',
};
export const ticketStatusClass = (s: TicketStatus) => tagClass('ticket', s);

export const SALES_ORDER_STATUS_LABEL: Record<SalesOrderStatus, string> = {
  CHO_SAN_XUAT: 'Chờ sản xuất',
  DANG_SAN_XUAT: 'Đang sản xuất',
  CHO_GIAO_HANG: 'Chờ giao hàng',
  DANG_GIAO: 'Đang giao',
  HOAN_THANH: 'Hoàn thành',
  GIAO_MOT_PHAN: 'Giao một phần',
  TRA_TOAN_BO: 'Trả toàn bộ',
  HUY: 'Đã huỷ',
};

export const PURCHASE_ORDER_STATUS_LABEL: Record<PurchaseOrderStatus, string> = {
  NHAP: 'Nháp',
  DA_GUI_NCC: 'Đã gửi NCC',
  NHAN_MOT_PHAN: 'Nhận một phần',
  DA_NHAN_DU: 'Đã nhận đủ',
  HOAN_TAT: 'Hoàn tất',
  HUY: 'Đã huỷ',
};

export const PRODUCTION_ORDER_STATUS_LABEL: Record<ProductionOrderStatus, string> = {
  NHAP: 'Nháp',
  DANG_SAN_XUAT: 'Đang sản xuất',
  HOAN_TAT: 'Hoàn tất',
  HUY: 'Đã huỷ',
};

export const DELIVERY_TRIP_STATUS_LABEL: Record<DeliveryTripStatus, string> = {
  GOM_DON: 'Đang gom đơn',
  DA_XUAT_KHO: 'Đã xuất kho',
  XE_VE_KHO: 'Xe đã về kho',
  HOAN_TAT: 'Hoàn tất',
  HUY: 'Đã huỷ',
};
