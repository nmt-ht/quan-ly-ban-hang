/** Nhu cầu vật tư cho sản xuất. API bỏ các giá trị null. Số lượng theo ĐVT chính. */
export type MaterialStatus = 'DU' | 'CHO_HANG' | 'CHUA_HEN' | 'THIEU';

export interface MaterialUse {
  orderId: string; code: string;
  /** LENH: lệnh sản xuất chưa bắt đầu. DON_BAN: đơn bán chưa lập lệnh. */
  kind: 'LENH' | 'DON_BAN';
  productName: string; customerName: string; quantity: number; short: number;
  /** Phần lấy từ đơn mua chưa có ngày hẹn tin được. */
  undated: number;
  ready?: string; start: string;
}
export interface MaterialPurchase {
  orderId: string; code: string; quantity: number;
  /** Đơn mua còn nháp, chưa gửi nhà cung cấp. */
  draft: boolean; expectedDate?: string;
}
export interface MaterialNeed {
  productId: string; code: string; name: string; unit: string;
  /** Thành phẩm dùng làm bộ phận: thiếu thì sản xuất, không mua. */
  made: boolean;
  need: number; stock: number; min: number; incoming: number; short: number; suggest: number;
  /** Phần đang nằm ở kho khác, phải chuyển về kho ngầm định trước khi bắt đầu lệnh. */
  transfer: number;
  needBy?: string; orderBy?: string;
  supplier?: { id: string; code: string; name: string; leadDays: number };
  uses: MaterialUse[]; orders: MaterialPurchase[];
}
export interface MaterialNeeds { today: string; rows: MaterialNeed[]; withoutBom: Pick<MaterialUse, 'orderId' | 'kind' | 'code' | 'productName'>[] }
