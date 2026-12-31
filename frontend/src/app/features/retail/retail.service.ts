import { Injectable, inject } from '@angular/core';
import { ApiService, upsertById } from '../../core/api/api.service';
import { CashVoucher, PriceListItem, SalesOrder, StockLevel } from '../../core/models/domain.models';
import { DataStore } from '../../core/services/data-store.service';
import { AuthService } from '../../core/services/auth.service';
import { QrAccount } from '../../shared/vietqr/vietqr.component';
import { BuyerForm } from '../einvoice/invoice-buyer';
import { CartLine } from './retail.rules';
import { RetailShift, RetailShiftDetail } from './retail-shift';

export interface RetailAccount extends QrAccount {
  id: string;
  name: string;
  type: 'TIEN_MAT' | 'NGAN_HANG';
  isDefault: boolean;
}

export interface RetailConfig {
  customer: { id: string; code: string; name: string };
  priceItems: PriceListItem[];
  warehouses: { id: string; name: string }[];
  accounts: RetailAccount[];
  /** Các ca đang mở, mỗi quỹ tiền mặt nhiều nhất một ca. */
  openShifts: RetailShift[];
}

export interface RetailSale {
  warehouseId: string;
  accountId: string;
  /** Khách trả hai cách: phần vào quỹ thứ hai. */
  second?: { accountId: string; amount: number };
  shiftId?: string;
  discountAmount: number;
  amount: number;
  note?: string;
  lines: CartLine[];
  /** Khách lấy hoá đơn lẻ. */
  buyer?: BuyerForm;
}

/** Bán lẻ tại quầy: máy chủ lập đơn, xuất kho, thu tiền trong một lần; ở đây chỉ giữ lại kết quả cho các màn khác. */
@Injectable({ providedIn: 'root' })
export class RetailService {
  private readonly api = inject(ApiService);
  private readonly data = inject(DataStore);
  private readonly auth = inject(AuthService);

  config(): Promise<RetailConfig> {
    return this.api.get<RetailConfig>('/retail-sales/config');
  }

  shifts(): Promise<RetailShift[]> {
    return this.api.get<RetailShift[]>('/retail-shifts');
  }

  shift(id: string): Promise<RetailShiftDetail> {
    return this.api.get<RetailShiftDetail>(`/retail-shifts/${id}`);
  }

  openShift(accountId: string, openingAmount: number): Promise<RetailShift> {
    return this.api.post<RetailShift>('/retail-shifts', { accountId, openingAmount });
  }

  closeShift(id: string, denominations: { value: number; count: number }[], note: string): Promise<RetailShiftDetail> {
    return this.api.post<RetailShiftDetail>(`/retail-shifts/${id}/close`, { denominations, note: note || undefined });
  }

  async sell(s: RetailSale, unitOf: (productId: string) => string): Promise<{ order: SalesOrder; receipts: CashVoucher[] }> {
    const res = await this.api.post<{ order: SalesOrder; receipts: CashVoucher[] }>('/retail-sales', {
      warehouseId: s.warehouseId, accountId: s.accountId, second: s.second, shiftId: s.shiftId, discountAmount: s.discountAmount, amount: s.amount, note: s.note || undefined, buyer: s.buyer,
      lines: s.lines.map((l) => ({
        productId: l.productId, unit: l.unitName || unitOf(l.productId), unitName: l.unitName || undefined,
        quantity: l.quantity, unitPrice: l.unitPrice, discountAmount: l.discountAmount, vatRate: l.vatRate,
      })),
    });
    if (this.auth.can('order.view')) this.data.salesOrders.update((list) => upsertById(list, res.order));
    if (this.auth.can('voucher.view')) this.data.cashVouchers.update((list) => [...res.receipts, ...list]);
    // Tồn kho vừa giảm: đọc lại để ô chọn hàng báo đúng số còn.
    if (this.auth.can('stock.view')) this.data.stockLevels.set(await this.api.get<StockLevel[]>('/stock-levels').catch(() => this.data.stockLevels()));
    return res;
  }
}
