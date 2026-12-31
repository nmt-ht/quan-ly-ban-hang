// Domain model interfaces mirrored from the Ninh Trang ERP crawl.
// Money fields are VND integers (no decimals), dates are ISO strings.
import type { InsuranceProfile } from './insurance.models';
import type { BuyerView } from './einvoice.models';
import type { TaxGroupKey } from './household.models';

export type ProductType = 'VAT_TU' | 'THANH_PHAM' | 'DICH_VU'; // Vật tư | Thành phẩm | Dịch vụ
// Cách tính of a Thành phẩm: sold per m² (dài × rộng) or per metre (chiều dài).
export type MeasureMode = 'AREA' | 'LENGTH';
export type CustomerType = 'LE' | 'SI' | 'DROPSHIP'; // Lẻ | Sỉ | Dropship

// × / ÷ change quantity (1 bó = 12 cái); + / − keep 1:1 quantity and shift the price.
export type UnitOperation = 'MUL' | 'DIV' | 'ADD' | 'SUB';

export interface UnitConversion {
  unitName: string;
  operation?: UnitOperation; // older rows: MUL
  factor?: number; // the number typed in "Tỷ lệ" / "Số tiền"; older rows: ratioToBaseUnit
  ratioToBaseUnit: number; // base units in 1 of this unit (derived from operation + factor)
  price: number; // giá lẻ
  wholesalePrice?: number;
  dropshipPrice?: number;
}

export interface Product {
  id: string;
  code: string; // VT/SP/DV + sequence
  name: string;
  type: ProductType;
  baseUnit: string;
  measureMode?: MeasureMode; // Thành phẩm only; fixes baseUnit to m2 / m
  crossRefCode?: string;
  /** Mã vạch theo ĐVT chính, không trùng giữa hai mặt hàng. */
  barcode?: string | null;
  categoryId?: string;
  defaultWarehouseId?: string;
  minStock: number;
  vatRate: number;
  warrantyMonths: number;
  origin?: string;
  retailPrice: number;
  wholesalePrice: number;
  dropshipPrice: number;
  /** Giá bán tối thiểu theo ĐVT chính; 0 = không giới hạn. */
  minPrice?: number;
  unitConversions: UnitConversion[];
  purchaseNote?: string;
  saleNote?: string;
  description?: string;
  isSellable: boolean;
  isActive: boolean;
  images?: ProductImage[]; // first image is the main one (Ảnh chính)
  createdAt?: string; // ISO; demo rows predate this field
  updatedAt?: string;
  /** Tên gọi khác để tìm: tên khách quen gọi, tên cũ, tên viết tắt. */
  aliases?: string[];
  /** Tài khoản kho chọn riêng; trống = theo tính chất (thành phẩm 155, hàng khác 156). */
  stockAccount?: string | null;
  /** Ngành nghề tính thuế của hộ kinh doanh chọn riêng; trống = theo loại hàng. */
  taxGroup?: TaxGroupKey | null;
  trackMode?: TrackMode;
}

/** Theo dõi tồn chi tiết: không, theo lô và hạn dùng, hay từng chiếc theo số serial. */
export type TrackMode = 'KHONG' | 'LO' | 'SERIAL';

export interface ProductImage {
  id: string;
  url: string; // data: URL in the mock; a storage URL once the backend has uploads
  name: string;
  width: number;
  height: number;
}

// Định mức: how much of a component one unit of a finished product consumes.
export interface BomLine {
  finishedProductId: string;
  componentId: string;
  quantityPerUnit: number;
}

export interface ProductCategory {
  id: string;
  name: string;
}

export interface Warehouse {
  id: string;
  code?: string; // KHO0000001
  name: string;
  address?: string;
  phone?: string;
  managerId?: string; // thủ kho — a user
  managerName?: string;
  note?: string;
  /** false = ngừng dùng: not offered for new chứng từ, history stays. Missing = đang dùng. */
  isActive?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

/** Kho a new chứng từ may pick: the đang dùng ones, plus the one already chosen (so an old choice still shows). */
export function pickableWarehouses(all: Warehouse[], current?: string | null): Warehouse[] {
  return all.filter((w) => w.isActive !== false || w.id === current);
}

export interface StockLevel {
  productId: string;
  warehouseId: string;
  quantity: number;
  minStock: number;
}

export type WarehouseVoucherType = 'NHAP' | 'XUAT' | 'CHUYEN' | 'KIEM_KE'; // nhập | xuất | chuyển kho | kiểm kê

export interface WarehouseVoucher {
  id: string;
  code: string;
  type: WarehouseVoucherType;
  date: string;
  warehouseId: string;
  targetWarehouseId?: string; // for transfer
  reason?: string;
  createdBy: string;
  isCancelled: boolean;
  lines?: WarehouseVoucherLine[];
  purchaseOrderId?: string; // phiếu nhập lập từ "Nhận hàng" của đơn nhập
  salesOrderId?: string; // phiếu xuất lập từ "Giao hàng" của đơn bán
  productionOrderId?: string; // phiếu xuất vật tư / nhập thành phẩm của lệnh sản xuất
  note?: string;
  createdAt?: string;
  cancelReason?: string;
  cancelledAt?: string;
  /** Kiểm kê: ngày kế toán đã xử lý chênh lệch (632 / 711); vắng = chưa xử lý. */
  diffResolvedDate?: string | null;
}

/** Kiểm kê: giá trị thiếu / thừa đang ghi trên sổ cái (0 cả hai = phiếu không ghi sổ). */
export interface StocktakeDifference { shortage: number; surplus: number; resolvedDate?: string | null; resolvedBy?: string | null }

export interface WarehouseVoucherLine {
  productId: string;
  quantity: number; // ĐVT chính; kiểm kê: the counted quantity
  delta: number; // stock change magnitude; sign comes from the voucher type (kiểm kê: signed)
  unitName?: string; // ĐVT nhập trên phiếu (đơn vị quy đổi), nếu khác ĐVT chính
  unitQuantity?: number; // số lượng theo unitName
  unitPrice?: number; // phiếu nhập: đơn giá nhập theo ĐVT chính
  bookQuantity?: number; // kiểm kê: tồn sổ sách lúc lưu
  note?: string;
}

export type ProductionOrderStatus = 'NHAP' | 'DANG_SAN_XUAT' | 'HOAN_TAT' | 'HUY';

export interface ProductionOrder {
  id: string;
  code: string;
  sourceOrderId: string;
  productId: string;
  quantity: number;
  status: ProductionOrderStatus;
  createdDate: string;
  startDate?: string;
  completeDate?: string;
  cancelReason?: string;
  bomSnapshot?: { componentId: string; quantityPerUnit: number }[]; // định mức chụp lúc lập lệnh
  producedQuantity?: number; // số thực nhập kho khi hoàn tất (hàng hỏng làm số này < quantity)
  note?: string;
  createdBy?: string;
  /** Đơn bán gốc, chỉ đọc — cho người không mở được đơn (Nhân viên xưởng): mã, khách, ngày cần giao, quy cách đặt. */
  sourceOrder?: {
    code: string;
    customerName: string;
    neededByDate?: string | null;
    lines: { unit: string; quantity: number; length?: number | null; width?: number | null; note?: string | null }[];
  };
}

export interface Supplier {
  id: string;
  code: string;
  name: string;
  contactPhone?: string;
  email?: string;
  taxCode?: string;
  address?: string;
  /** Số ngày được nợ: hạn thanh toán = ngày nhập kho + số ngày này (0 = trả ngay). */
  creditDays: number;
  /** Số ngày từ lúc đặt đến lúc hàng về; để tính ngày phải đặt vật tư. */
  leadDays?: number;
  note?: string;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

/** Danh mục hàng theo NCC — một mặt hàng có thể do nhiều NCC cung cấp với giá khác nhau. */
export interface SupplierProduct {
  supplierId: string;
  productId: string;
  supplierCode?: string; // mã hàng theo NCC
  purchasePrice: number; // giá mua, theo đơn vị cơ bản
}

export type PurchaseOrderStatus = 'NHAP' | 'DA_GUI_NCC' | 'NHAN_MOT_PHAN' | 'DA_NHAN_DU' | 'HOAN_TAT' | 'HUY';

export interface PurchaseOrderLine {
  id?: string; // set on lines read from the server (trả lại hàng mua names them)
  productId: string;
  quantity: number; // in unitName (defaults to the product's base unit)
  unitPriceFx?: number | null; // đơn giá ngoại tệ khi đơn có loại tiền
  unitPrice: number; // per unitName — null at runtime when giá nhập is hidden from this role (only shown under seesPurchasePrices)
  receivedQuantity: number; // in unitName
  unitName?: string; // ordering in a conversion unit (e.g. Bó); undefined = base unit
  ratioToBase?: number; // base units per unitName; undefined = 1
  vatRate?: number; // % thuế GTGT; undefined = 0 (orders created before VAT lines)
  warehouseId?: string; // kho nhập dự kiến
}

export interface PurchaseOrder {
  id: string;
  code: string;
  supplierId: string;
  /** Hợp đồng mua mà đơn này thực hiện. */
  contractId?: string | null;
  /** Mua bằng ngoại tệ: mã tiền và tỷ giá; các số tiền của đơn vẫn là VND. */
  currency?: string;
  exchangeRate?: number;
  date: string;
  status: PurchaseOrderStatus;
  /** null: chức vụ không được xem giá nhập (server ẩn; xem seesPurchasePrices). */
  totalValue: number | null;
  createdBy: string;
  lines: PurchaseOrderLine[];
  receivedValue: number | null; // giá trị hàng đã nhận thực tế = công nợ phải trả; null = giá nhập bị ẩn
  receivedDate?: string;
  note?: string;
  sentDate?: string; // ngày gửi NCC
  expectedDate?: string; // ngày NCC hẹn giao
  cancelReason?: string;
  updatedAt?: string;
  /** Trả lại hàng mua TLM… of this đơn (huỷ ones included). */
  returns?: PurchaseReturn[];
  /** Giá trị đã trả lại (phiếu chưa huỷ) — giảm công nợ phải trả; null = giá nhập bị ẩn. */
  returnedValue?: number | null;
  /** Từng lần nhận hàng và hoá đơn GTGT của NCC kèm theo. */
  receipts?: PurchaseReceipt[];
}

/** Một lần nhận hàng của đơn nhập, cùng hoá đơn GTGT của NCC (nhập lúc nhận hoặc bổ sung sau). */
export interface PurchaseReceipt {
  id: string;
  date: string;
  amount?: number; // gồm thuế; vắng = giá nhập bị ẩn
  invoiceSeries?: string; // vắng = chưa có hoá đơn (ApiService bỏ các khoá null)
  invoiceNo?: string;
  invoiceDate?: string;
}

/** Hoá đơn GTGT của NCC ghi trên một lần nhận hàng hoặc một hoá đơn mua dịch vụ. */
export interface SupplierInvoiceInput {
  invoiceSeries?: string;
  invoiceNo?: string;
  invoiceDate?: string;
}

/** Trả lại hàng mua (as MISA): hàng đã nhận xuất trả nhà cung cấp theo giá mua, giảm công nợ phải trả. */
export interface PurchaseReturn {
  id: string;
  code: string; // TLM0000001
  orderId: string;
  date: string;
  reason: string;
  note?: string;
  amount: number | null; // gồm thuế; null = giá nhập bị ẩn
  voucherId?: string;
  voucherCode?: string;
  isCancelled: boolean;
  cancelReason?: string;
  createdBy: string;
  createdAt?: string;
  lines: { id: string; orderLineId: string; quantity: number; amount: number | null }[];
}

export interface PurchaseReturnDraft {
  date: string;
  warehouseId: string;
  reason: string;
  note?: string;
  lines: { orderLineId: string; quantity: number }[];
}

export interface Customer {
  id: string;
  code: string;
  name: string;
  companyName?: string;
  type: CustomerType;
  creditDays: number; // 0 = pay on receipt
  /** Hạn mức công nợ phải thu (đồng); 0 hoặc trống = không giới hạn. Server chặn đơn làm vượt hạn mức. */
  creditLimit?: number;
  /** Bảng giá riêng (Pha 1.6); không có thì giá theo loại khách. */
  priceListId?: string | null;
  phone?: string;
  email?: string;
  idNumber?: string;
  personalTaxCode?: string;
  companyTaxCode?: string;
  note?: string;
  tagIds: string[];
  orderCount?: number; // legacy; the UI derives it from salesOrders
  isActive: boolean; // Đang theo dõi
  createdAt?: string;
  updatedAt?: string;
  addresses?: CustomerAddress[]; // địa chỉ giao hàng
}

export interface CustomerAddress {
  id: string;
  label?: string; // Nhà riêng, Cửa hàng, Kho…
  recipientName?: string;
  phone?: string;
  address: string;
  isDefault: boolean;
}

export type SalesOrderStatus =
  | 'CHO_SAN_XUAT' | 'DANG_SAN_XUAT' | 'CHO_GIAO_HANG' | 'DANG_GIAO'
  | 'HOAN_THANH' | 'GIAO_MOT_PHAN' | 'TRA_TOAN_BO' | 'HUY';

/** Loại chứng từ bán hàng (as MISA): bán hàng hoá, dịch vụ trong nước / bán hàng xuất khẩu (thuế GTGT 0%). */
export type SaleType = 'TRONG_NUOC' | 'XUAT_KHAU';

export interface SalesOrderLine {
  id: string;
  productId: string;
  unit: string; // ĐVT bán (đơn vị chính hoặc đơn vị quy đổi)
  unitName?: string; // set when selling in a conversion unit (Bó, Thùng…)
  ratioToBase?: number; // base units in 1 unit of this line (default 1)
  quantity: number; // theo ĐVT của dòng
  /** Đơn giá nguyên tệ (đơn thu bằng ngoại tệ, as MISA); unitPrice là quy đổi ra VND theo tỷ giá của đơn. */
  unitPriceFx?: number | null;
  unitPrice: number; // theo ĐVT của dòng, chốt khi lưu
  lineTotal: number; // thành tiền = SL × đơn giá (trước chiết khấu, trước thuế)
  discountRate?: number; // % chiết khấu dòng (hiển thị)
  discountAmount?: number; // tiền chiết khấu dòng
  vatRate?: number; // % thuế GTGT
  warehouseId?: string; // kho xuất
  receivedQuantity?: number; // khách thực nhận, theo ĐVT của dòng
  length?: number; // cm — thành phẩm cắt theo cỡ
  width?: number;
  note?: string;
  /** Khuyến mãi đã áp vào dòng (Pha 1.6). */
  promotionId?: string | null;
  /** Hàng tặng: giá theo bảng giá, chiết khấu 100%. */
  isGift?: boolean;
}

export interface SalesOrder {
  id: string;
  code: string;
  customerId: string;
  /** Hợp đồng bán mà đơn này thực hiện. */
  contractId?: string | null;
  recipientName?: string;
  recipientPhone?: string;
  deliveryAddress?: string; // địa chỉ giao hàng (chép từ danh sách điểm giao của khách hoặc gõ tay)
  description?: string;
  source?: string; // Zalo, Facebook, khách quen...
  tagIds: string[];
  orderDate: string;
  neededByDate?: string;
  status: SalesOrderStatus;
  /** Trong nước khi trống (đơn cũ). */
  saleType?: SaleType;
  /** Xuất khẩu thu bằng ngoại tệ: mã tiền (USD…) và tỷ giá quy đổi ra VND; số tiền trên đơn vẫn là VND. */
  currency?: string | null;
  exchangeRate?: number | null;
  lines: SalesOrderLine[];
  discountAmount: number;
  totalGoods: number;
  totalOrder: number;
  salesRep: string;
  createdBy: string;
  tripId?: string;
  deliveredDate?: string;
  receivedValue: number; // giá trị khách thực nhận (đã phân bổ chiết khấu, gồm thuế) = công nợ phải thu
  dueDate?: string;
  vatAmount?: number;
  cancelReason?: string;
  closedDate?: string; // "Kết thúc đơn": khách không lấy phần còn lại
  /** "Thu tiền ngay": mỗi lần khách nhận hàng, tự lập phiếu thu đúng số nhận vào tài khoản này. */
  payNowAccountId?: string;
  /** Bán lẻ tại quầy (khách lẻ, thu đủ tiền khi bán). */
  isRetail?: boolean;
  /** Đơn bán lẻ: người mua ghi trên hoá đơn (khách lẻ dùng chung một bản ghi). */
  invoiceBuyer?: BuyerView | null;
  updatedAt?: string;
  /** Phiếu trả hàng (Pha 1.5), cũ trước. */
  returns?: SalesReturn[];
  /** Giá trị các phiếu trả chưa huỷ — công nợ của đơn = receivedValue − returnedValue. */
  returnedValue?: number;
  allowances?: SalesAllowance[];
  /** Giá trị các phiếu giảm giá chưa huỷ (gồm thuế) — công nợ của đơn = receivedValue − returnedValue − allowedValue. */
  allowedValue?: number;
  /** Chiết khấu thanh toán (phiếu CK…): giảm số còn nợ như tiền đã thu, không đổi doanh thu. */
  paymentDiscounts?: PaymentDiscount[];
  discountedValue?: number;
  /** Khuyến mãi theo tổng đơn đã áp vào Chiết khấu cả đơn (Pha 1.6). */
  promotionId?: string | null;
  /** Báo giá đơn được lập từ (Pha 1.4). */
  quotationId?: string | null;
  quotationCode?: string | null;
  /** Đợt khách nhận hàng, theo thứ tự ghi (hoá đơn GTGT lập theo từng đợt). */
  deliveries?: SalesOrderDelivery[];
}

/** Một đợt khách nhận hàng (giao tại kho, hoặc chốt giao trên chuyến) — chứng từ bán hàng của đợt đó. */
export interface SalesOrderDelivery {
  id: string;
  date: string;
  amount: number; // giá trị khách nhận thêm (gồm thuế, sau chiết khấu) = công nợ của đợt
  tripId?: string | null;
  /** Số nhận từng dòng (ĐVT của dòng); trống ở đợt ghi trước khi có chi tiết dòng. */
  lines: { orderLineId: string; quantity: number }[];
}

/** MOI = đang mở (sửa, huỷ, lập đơn được); "Hết hạn" không lưu — màn hình suy ra từ validUntil. */
export type QuotationStatus = 'MOI' | 'DA_CHOT' | 'HUY';

/** Dòng báo giá: như dòng đơn bán, không có kho xuất và số đã nhận. */
export type QuotationLine = Omit<SalesOrderLine, 'warehouseId' | 'receivedQuantity'>;

/** Báo giá BG…: không đụng tồn kho, công nợ. "Lập đơn" sao sang đơn hàng bán (orderId) và chốt báo giá. */
export interface Quotation {
  id: string;
  code: string;
  customerId: string;
  recipientName?: string | null;
  recipientPhone?: string | null;
  deliveryAddress?: string | null;
  description?: string | null;
  quoteDate: string;
  validUntil?: string | null;
  status: QuotationStatus;
  cancelReason?: string | null;
  discountAmount: number;
  promotionId?: string | null;
  lines: QuotationLine[];
  totalGoods: number;
  totalOrder: number;
  vatAmount: number;
  salesRep: string;
  createdBy: string;
  orderId?: string | null;
  orderCode?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Trả hàng bán: khách trả lại hàng đã nhận. Hàng nhập lại kho (phiếu "Nhập trả về" voucherCode), giá trị giảm công nợ
 * và doanh thu vào ngày trả. Huỷ thì phiếu kho đi kèm bị huỷ theo. */
export interface SalesReturn {
  id: string;
  code: string; // TH0000001
  orderId: string;
  date: string;
  reason: string;
  note?: string;
  amount: number; // gồm thuế, sau chiết khấu
  voucherId?: string;
  voucherCode?: string;
  isCancelled: boolean;
  cancelReason?: string;
  createdBy: string;
  createdAt?: string;
  lines: { id: string; orderLineId: string; quantity: number; amount: number }[];
}

/** GIAM_GIA: giảm giá hàng bán (TK 5213); CHIET_KHAU_TM: chiết khấu thương mại sau bán (TK 5211). */
export type AllowanceKind = 'GIAM_GIA' | 'CHIET_KHAU_TM';

/** Giảm giá hàng bán, chiết khấu thương mại (phiếu GG…): bớt giá cho hàng khách đã nhận, không có hàng đi về. */
export interface SalesAllowance {
  id: string;
  code: string; // GG0000001
  kind: AllowanceKind;
  orderId: string;
  date: string;
  reason: string;
  note?: string;
  taxable: number; // giảm chưa thuế
  amount: number; // giảm gồm thuế: giảm công nợ
  isCancelled: boolean;
  cancelReason?: string;
  createdBy: string;
  createdAt?: string;
  lines: { id: string; orderLineId: string; taxable: number; vat: number }[];
}

/** Chiết khấu thanh toán (phiếu CK…): khách trả sớm được bớt một phần số còn nợ của đơn (Nợ 635 / Có 131). */
export interface PaymentDiscount {
  id: string;
  code: string; // CK0000001
  orderId: string;
  date: string;
  amount: number;
  reason: string;
  isCancelled: boolean;
  cancelReason?: string;
  createdBy: string;
  createdAt?: string;
}

export interface SalesAllowanceDraft {
  kind: AllowanceKind;
  date: string;
  reason: string;
  note?: string;
  lines: { orderLineId: string; taxable: number }[];
}

export interface SalesReturnDraft {
  date: string;
  warehouseId: string;
  reason: string;
  note?: string;
  lines: { orderLineId: string; quantity: number }[];
}

export type DeliveryTripStatus = 'GOM_DON' | 'DA_XUAT_KHO' | 'XE_VE_KHO' | 'HOAN_TAT' | 'HUY';

export interface DeliveryTrip {
  id: string;
  code: string;
  date: string;
  driverName?: string;
  driverPhone?: string;
  plateNumber?: string;
  status: DeliveryTripStatus;
  orderIds: string[];
  totalValue: number; // giá trị hàng trên chuyến (gồm thuế, sau chiết khấu)
  vehicleId?: string; // trống = xe thuê ngoài
  confirmedCount: number; // số đơn đã chốt giao
  receivedValue: number; // khách thực nhận trên chuyến này
  note?: string;
  createdBy?: string;
  createdAt?: string;
  shippedAt?: string; // xuất kho lúc
  returnedAt?: string; // về kho lúc
  completedAt?: string;
  cancelReason?: string;
  costs?: TripCosts;
  loads?: TripLoad[]; // hàng xếp lên xe lúc xuất kho, theo ĐVT của dòng đơn
  confirmations?: TripConfirmation[];
}

/** Chi phí điều vận — không phải phiếu chi (tiền thật vẫn lập phiếu chi ở Thu chi). */
export interface TripCosts {
  fuel: number; // tiền dầu
  toll: number; // cầu đường, bến bãi
  other: number;
  note?: string;
}

export interface TripLoad {
  orderId: string;
  lineIndex: number;
  productId: string;
  quantity: number;
  warehouseId?: string; // trống = dịch vụ, không xuất kho
}

export interface TripConfirmation {
  orderId: string;
  confirmedAt: string;
  lines: { lineIndex: number; received: number }[];
  note?: string;
}

export type VehicleType = 'XE_TAI' | 'XE_VAN' | 'XE_BA_GAC' | 'XE_MAY' | 'KHAC';
export type VehicleStatus = 'DANG_DUNG' | 'BAO_TRI' | 'NGUNG_DUNG';

/** Xe của công ty (xe thuê ngoài không khai — lập chuyến gõ thẳng biển số). */
export interface Vehicle {
  id: string;
  code: string;
  plateNumber: string;
  name?: string; // tên gọi
  type: VehicleType;
  loadCapacity?: number; // kg
  status: VehicleStatus; // "đang ở chuyến nào" suy ra từ chuyến, không lưu ở đây
  registrationExpiry?: string; // hạn đăng kiểm
  insuranceExpiry?: string; // hạn bảo hiểm
  driverUserId?: string; // tài xế thường chạy: nhân viên trong hệ thống…
  usualDriver?: string; // …hoặc tên tài xế (thuê ngoài); khi gắn nhân viên thì là tên nhân viên
  driverPhone?: string;
  note?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type CashAccountType = 'TIEN_MAT' | 'NGAN_HANG';

export interface CashAccount {
  id: string;
  name: string;
  type: CashAccountType;
  balance: number; // số dư hiện tại = số dư đầu kỳ + thu − chi (phiếu chưa huỷ); CashVoucherService giữ đồng bộ
  code?: string; // TM, TCB-9999…
  bankName?: string;
  /** Mã BIN NAPAS của ngân hàng (6 số) — có thì in được mã VietQR chuyển khoản (Pha 2). */
  bankBin?: string | null;
  accountNumber?: string;
  accountHolder?: string;
  branch?: string;
  openingBalance?: number; // số dư trước khi dùng phần mềm
  /** Quỹ ngoại tệ: mã tiền, số ngoại tệ đầu kỳ và hiện có. Vắng = quỹ VND. balance luôn là VND quy đổi. */
  currency?: string;
  fxOpening?: number;
  fxBalance?: number;
  sortOrder?: number;
  note?: string;
  isDefault?: boolean; // chọn sẵn khi lập phiếu
  isActive?: boolean; // false = ngừng dùng
}

/** Loại thu chi — quyết định phiếu gắn khách hàng, nhà cung cấp hay không gắn đối tác. */
export interface CashCategory {
  code: string;
  name: string;
  kind: VoucherKind;
  partnerType: 'KHACH_HANG' | 'NHA_CUNG_CAP' | 'KHAC';
  isDefault?: boolean;
  isActive: boolean;
  isSystem?: boolean; // loại mặc định của hệ thống: không đổi được cách gắn đối tác
}

export type VoucherKind = 'THU' | 'CHI'; // receipt | payment

export interface CashVoucher {
  id: string;
  code: string;
  date: string;
  kind: VoucherKind;
  category: string; // Thu tiền khách hàng, Chi mua hàng, ...
  partnerType: 'KHACH_HANG' | 'NHA_CUNG_CAP' | 'KHAC';
  partnerId?: string;
  accountId: string;
  amount: number;
  settledAmount: number;
  /** Phiếu trên quỹ ngoại tệ: số ngoại tệ và tỷ giá ghi sổ (amount là VND). */
  fxAmount?: number;
  fxRate?: number;
  description?: string;
  /** Đối trừ "Chọn tay": số tiền trừ vào từng chứng từ (mã đơn). Phần còn lại đối trừ cũ nhất trước. */
  allocations?: CashAllocation[];
  isCancelled: boolean;
  cancelReason?: string;
  cancelledAt?: string;
  createdBy: string;
  createdAt?: string;
}

export interface CashAllocation {
  ref: string; // mã chứng từ công nợ (DN…/DH…)
  amount: number;
}

export interface DebtAgingBucket {
  notDue: number;
  overdue1to30: number;
  overdue31to60: number;
  overdue61to90: number;
  overdueOver90: number;
  total: number;
}

export type TagColorKey =
  | 'gray' | 'red' | 'orange' | 'amber' | 'lime' | 'emerald' | 'teal' | 'cyan' | 'blue' | 'indigo' | 'violet' | 'pink';

/** Thẻ đánh dấu — một danh mục dùng chung cho đơn hàng bán và khách hàng. */
export interface Tag {
  id: string;
  name: string;
  color?: TagColorKey; // mặc định Xanh dương
  sortOrder: number;
  orderCount?: number; // legacy; counts are derived from orders / customers
  customerCount?: number;
  isActive: boolean;
}

export interface CompanyInfo {
  name: string;
  address?: string;
  taxCode?: string;
  phone?: string;
  email?: string;
  website?: string;
  logo?: string; // data: URL, PNG/JPEG đã thu nhỏ (giữ trong trình duyệt tới khi có backend upload)
  /** Khoá sổ: chứng từ có ngày từ ngày này trở về trước không lập, sửa, huỷ được (as MISA). */
  lockDate?: string | null;
  /** Cho xuất quá số tồn (as MISA); false = phiếu làm tồn kho âm bị từ chối, trừ quyền "Xuất vượt tồn kho". */
  allowNegativeStock?: boolean;
  /** Kế toán kép: ngày bắt đầu ghi sổ. Chứng từ từ ngày này mới sinh bút toán tự động. Null = chưa bật sổ cái. */
  ledgerStartDate?: string | null;
  /** Nơi nộp tờ khai thuế, dùng khi xuất file HTKK (mã theo danh mục của HTKK). */
  taxFiling?: TaxFiling | null;
}

export interface TaxFiling {
  wardCode: string;
  officeCode: string;
  signer?: string;
}

// ---------- Kế toán (sổ cái, TT133) ----------
export type AccountKind = 'TAI_SAN' | 'NO_PHAI_TRA' | 'VON_CSH' | 'DOANH_THU' | 'CHI_PHI' | 'KQKD';
export interface Account {
  code: string;
  name: string;
  parentCode?: string | null;
  kind: AccountKind;
  normalSide: 'NO' | 'CO';
  isDetail: boolean;
  isActive: boolean;
  isSystem: boolean;
  sortOrder: number;
}
export interface JournalLineView {
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
  description?: string | null;
}
export interface JournalEntryView {
  id: string;
  code: string;
  date: string;
  description?: string | null;
  source: string;
  isReversal: boolean;
  lines: JournalLineView[];
}
export interface LedgerRow { date: string; code: string; description?: string | null; debit: number; credit: number; balance: number; }
export interface LedgerView { account: Account; openingNo: number; openingCo: number; period: string; rows: LedgerRow[]; }
export interface TrialBalanceRow {
  code: string; name: string; openingNo: number; openingCo: number; debit: number; credit: number; closingNo: number; closingCo: number;
}
export interface TrialBalanceView { period: string; rows: TrialBalanceRow[]; totals: { od: number; oc: number; pd: number; pc: number; cd: number; cc: number }; }
export interface OpeningRow { code: string; name: string; kind: AccountKind; normalSide: 'NO' | 'CO'; debit: number; credit: number; }
export interface OpeningBalancesView { period: string; rows: OpeningRow[]; }
export interface StatementItem { label: string; amount: number; strong?: boolean; }
export interface IncomeStatementView {
  period: string; items: StatementItem[]; profitAfterTax: number;
  /** TK doanh thu, chi phí có phát sinh nhưng báo cáo không có chỉ tiêu: lợi nhuận chưa gồm chúng. */
  unmapped: string[];
}
export interface BalanceSheetView {
  period: string;
  assets: { label: string; amount: number }[];
  resources: { label: string; amount: number }[];
  totalAssets: number; totalResources: number; balanced: boolean;
}
export type PayrollCenterKey = 'QUAN_LY' | 'BAN_HANG' | 'SAN_XUAT';
export interface EmployeeView extends InsuranceProfile {
  id: string; code: string; name: string; center: PayrollCenterKey; baseSalary: number; allowance: number;
  insuranceSalary?: number; dependents: number; isActive: boolean; note?: string;
  payType: 'THANG' | 'KHOAN'; taxMode: 'LUY_TIEN' | 'KHAU_TRU'; taxCode?: string; bankName?: string; bankAccount?: string;
  /** Có danh sách thì `dependents` là số người đang giảm trừ trong tháng này. */
  dependentList: DependentView[];
}
export interface DependentView {
  name: string; birthDate: string; taxCode: string; relation: 'CON' | 'VO_CHONG' | 'CHA_ME' | 'KHAC';
  /** YYYY-MM; toMonth trống = còn giảm trừ. */
  fromMonth: string; toMonth?: string | null;
}
/** upTo vắng = bậc cuối, không giới hạn (API bỏ giá trị null). */
export interface TaxBracketView { upTo?: number | null; rate: number }
export interface PayrollParamsView {
  /** Kỳ (YYYY-MM) bắt đầu áp dụng bộ tham số này. */
  effectiveFrom: string;
  bhxhEmployee: number; bhytEmployee: number; bhtnEmployee: number;
  bhxhEmployer: number; bhytEmployer: number; bhtnEmployer: number; kpcd: number;
  socialCap: number; unemploymentCap: number; personalDeduction: number; dependentDeduction: number;
  hoursPerDay: number; prorateAllowance: boolean; overtimeTax: 'MIEN_TOAN_BO' | 'MIEN_PHAN_VUOT' | 'TINH_THUE'; flatTaxRate: number; flatTaxThreshold: number;
  brackets: TaxBracketView[];
}
/** Một bộ tham số lương; `first` = bộ ban đầu, `runs` = số kỳ đã chốt theo bộ này. */
export interface PayrollSettingsVersion { effectiveFrom: string; first: boolean; runs: number }
export interface PayrollRowView {
  employeeId: string; code: string; name: string; center: PayrollCenterKey; adjustment: number;
  gross: number; bhxhEe: number; bhytEe: number; bhtnEe: number; taxable: number; pit: number; net: number;
  bhxhEr: number; bhytEr: number; bhtnEr: number; kpcd: number;
  timePay: number; allowance: number; piecework: number; overtime: number; taxExempt: number; deduction: number;
  /** Trống = kỳ này không chấm công, hưởng đủ lương. */
  paidDays?: number; missingTimesheet: boolean;
  /** Chỉ có ở bảng đã chốt. */
  paid?: number; bankName?: string; bankAccount?: string;
}
export interface PayrollTotals { gross: number; net: number; pit: number; employeeInsurance: number; employerCost: number }
export interface PayrollSheetView { period: string; existing: boolean; rows: PayrollRowView[]; totals: PayrollTotals }
export interface PayrollRunSummary extends PayrollTotals { id: string; period: string; date: string; employees: number; paid: number }

export interface ProductionCostRow {
  id: string; code: string; status: 'NHAP' | 'DANG_SAN_XUAT' | 'HOAN_TAT';
  productCode: string; productName: string; quantity: number; produced: number | null;
  material: number; labor: number; overhead: number; total: number; unitCost: number;
}
export interface PrepaidItemView {
  id: string; code: string; name: string; cost: number; allocated: number; remaining: number;
  startDate: string; allocationMonths: number; monthly: number; department?: string; quantity: number;
  expenseAccount: string; fundingAccount: string; status: 'DANG_PHAN_BO' | 'HET_PHAN_BO' | 'DA_GIAM'; note?: string;
  /** Các lần ghi giảm còn hiệu lực, mới nhất trước; không có `quantity` = ghi giảm hết. */
  writeOffs: { date: string; reason: string; amount: number; accountCode: string; quantity?: number }[];
}
export interface FixedAssetView {
  id: string; code: string; name: string; cost: number; accumulated: number;
  usageStartDate: string; usefulLifeMonths: number; expenseAccount: string; department?: string;
  status: 'DANG_DUNG' | 'DA_THANH_LY'; monthly: number; monthsLeft: number; remaining: number; note?: string;
  lastPeriod?: string; // tháng đã trích khấu hao gần nhất
  disposal?: { date: string; reason: string; remaining: number; proceeds: number; vat: number; voucherCode?: string };
}

// A tag colour is a hue (0–360) or 'neutral' (grey). Lightness and chroma are fixed by the
// design tokens (--tag-*), so every choice stays readable in light and dark mode.
export type TagColor = number | 'neutral';

/** Màu hiển thị the company changed, `${groupId}:${key}` → colour (GET /company/display-colors). */
export type TagColors = Record<string, TagColor>;

export interface Role {
  id: string;
  name: string;
  description: string;
  isSystem: boolean;
  userCount: number;
  permissionCount: number;
  totalPermissionCount: number;
  permissions: string[]; // mã quyền đã cấp (danh mục: core/data/permission-catalog.ts)
  isActive: boolean;
}

export interface PermissionModule {
  key: string;
  label: string;
  permissions: { code: string; label: string }[];
}

export interface AppUser {
  id: string;
  name: string;
  email: string;
  roleId: string;
  lastLoginAt?: string;
  openSessions: number;
  status: 'ACTIVE' | 'DISABLED'; // Đang hoạt động / Đã khoá
  phone?: string;
  note?: string;
  createdAt?: string;
  updatedAt?: string;
  passwordUpdatedAt?: string; // mật khẩu không bao giờ lưu ở frontend — chỉ ghi lúc đổi
  mustChangePassword?: boolean; // bắt đổi mật khẩu ở lần đăng nhập tới
  lockedAt?: string;
  lockedReason?: string;
}

/** Bảng giá riêng gán cho khách (Pha 1.6): giá theo mặt hàng và ĐVT ("" = ĐVT chính). */
export interface PriceListItem {
  productId: string;
  unitName: string;
  price: number;
}

export interface PriceList {
  id: string;
  name: string;
  note?: string | null;
  isActive: boolean;
  items: PriceListItem[];
  customerCount: number;
  updatedAt?: string;
}

export type PromotionKind = 'GIAM_HANG' | 'GIAM_DON' | 'BAC_THANG' | 'TANG_HANG';
export type DiscountType = 'PHAN_TRAM' | 'SO_TIEN';
export type PromotionScope = 'TAT_CA' | 'LOAI_KHACH' | 'BANG_GIA';

/**
 * Khuyến mãi KM…: áp theo ngày chứng từ cho phạm vi khách. Số lượng tính theo ĐVT chính; giảm SO_TIEN của GIAM_HANG /
 * BAC_THANG là số tiền mỗi ĐVT chính. Productids và categoryIds đều trống = mọi mặt hàng.
 */
export interface Promotion {
  id: string;
  code: string;
  name: string;
  kind: PromotionKind;
  startDate: string;
  endDate?: string | null;
  isActive: boolean;
  note?: string | null;
  scope: PromotionScope;
  customerTypes: CustomerType[];
  priceListIds: string[];
  productIds: string[];
  categoryIds: string[];
  discountType: DiscountType;
  discountValue: number;
  minOrderValue: number;
  tiers: { minQuantity: number; value: number }[];
  buyQuantity: number;
  giftProductId?: string | null;
  giftQuantity: number;
  createdBy?: string;
  updatedAt?: string;
}
