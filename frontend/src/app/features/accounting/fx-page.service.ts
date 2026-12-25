import { Injectable, inject } from '@angular/core';
import { ApiService } from '../../core/api/api.service';
import { FxDocument, FxOverview, FxPreview, FxSide, FxVoucherInput } from '../../core/models/fx.models';
import { CashOpsService } from '../cash-ops/cash-ops.service';

/** Kế toán ngoại tệ: tỷ giá, thu chi trên quỹ ngoại tệ, đánh giá lại cuối kỳ. */
@Injectable({ providedIn: 'root' })
export class FxPageService {
  private readonly api = inject(ApiService);
  private readonly cash = inject(CashOpsService);

  overview() { return this.api.get<FxOverview>('/accounting/fx'); }
  documents(side: FxSide, partnerId: string, date: string) { return this.api.get<FxDocument[]>(`/accounting/fx/documents?side=${side}&partnerId=${partnerId}&date=${date}`); }
  saveRate(dto: { currency: string; date: string; rate: number }) { return this.api.post<{ ok: boolean }>('/accounting/fx/rates', dto); }
  removeRate(currency: string, date: string) { return this.api.delete<{ ok: boolean }>(`/accounting/fx/rates/${currency}/${date}`); }
  async createVoucher(dto: FxVoucherInput) {
    const v = await this.api.post<{ id: string; code: string; amount: number; difference: number }>('/accounting/fx/vouchers', dto);
    await this.cash.refreshCount(v.code);
    return v;
  }
  preview(date: string, rates: { currency: string; rate: number }[]) {
    return this.api.get<FxPreview>(`/accounting/fx/revaluation-preview?date=${date}&rates=${rates.filter((r) => r.rate > 0).map((r) => `${r.currency}:${r.rate}`).join(',')}`);
  }
  async revalue(dto: { date: string; rates: { currency: string; rate: number }[] }) {
    const r = await this.api.post<{ id: string; gain: number }>('/accounting/fx/revaluations', dto);
    await this.cash.refreshCount();
    return r;
  }
  async undoRevaluation(id: string) {
    await this.api.post<{ ok: boolean }>(`/accounting/fx/revaluations/${id}/undo`);
    await this.cash.refreshCount();
  }
}
