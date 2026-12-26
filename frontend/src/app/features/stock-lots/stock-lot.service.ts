import { Injectable, inject } from '@angular/core';
import { ApiService } from '../../core/api/api.service';
import { LotHistory, LotInput, LotList, PendingLotLine, VoucherLots } from '../../core/models/stock-lot.models';
import { AuthService } from '../../core/services/auth.service';

/** Lô, hạn dùng, serial. Ghi lô không đổi số tồn nên không phải đọc lại tồn kho. */
@Injectable({ providedIn: 'root' })
export class StockLotService {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);

  canWrite(): boolean {
    return ['stock.import', 'stock.export', 'stock.adjust'].some((p) => this.auth.can(p));
  }

  list(q: { q?: string; productId?: string; all?: boolean }) {
    const params = new URLSearchParams({ ...(q.q && { q: q.q }), ...(q.productId && { productId: q.productId }), ...(q.all && { all: '1' }) });
    return this.api.get<LotList>('/stock-lots?' + params);
  }

  pending() {
    return this.api.get<PendingLotLine[]>('/stock-lots/pending');
  }

  voucher(id: string) {
    return this.api.get<VoucherLots>('/stock-lots/voucher/' + id);
  }

  history(lotId: string) {
    return this.api.get<LotHistory>(`/stock-lots/${lotId}/history`);
  }

  setLine(lineId: string, lots: LotInput[]) {
    return this.api.put('/stock-lots/lines/' + lineId, { lots });
  }

  opening(productId: string, warehouseId: string, lots: LotInput[]) {
    return this.api.post('/stock-lots/opening', { productId, warehouseId, lots });
  }

  removeOpening(moveId: string) {
    return this.api.delete('/stock-lots/opening/' + moveId);
  }

  update(lotId: string, v: { lotNo: string; expiryDate: string | null; note: string }) {
    return this.api.patch('/stock-lots/' + lotId, v);
  }
}
