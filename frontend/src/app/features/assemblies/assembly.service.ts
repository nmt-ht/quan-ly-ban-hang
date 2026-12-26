import { Injectable, inject } from '@angular/core';
import { ApiService, upsertById } from '../../core/api/api.service';
import { AssemblyInput, AssemblyView } from '../../core/models/assembly.models';
import { StockLevel, WarehouseVoucher } from '../../core/models/domain.models';
import { DataStore } from '../../core/services/data-store.service';

/** Lắp ráp, tháo dỡ hàng: mỗi phiếu lập một phiếu xuất và một phiếu nhập kho. */
@Injectable({ providedIn: 'root' })
export class AssemblyService {
  private readonly api = inject(ApiService);
  private readonly data = inject(DataStore);

  list() {
    return this.api.get<AssemblyView[]>('/assemblies');
  }

  async create(dto: AssemblyInput) {
    return this.refresh(await this.api.post<AssemblyView>('/assemblies', dto));
  }

  async cancel(id: string, reason?: string) {
    return this.refresh(await this.api.post<AssemblyView>(`/assemblies/${id}/cancel`, { reason }));
  }

  /** Tồn kho và hai phiếu kho vừa đổi: đọc lại để các màn hình kho thấy ngay. */
  private async refresh(a: AssemblyView) {
    const [levels, vouchers] = await Promise.all([
      this.api.get<StockLevel[]>('/stock-levels'), this.api.get<WarehouseVoucher[]>('/warehouse-vouchers?ids=' + [a.issueId, a.receiptId].filter(Boolean).join(',')),
    ]);
    this.data.stockLevels.set(levels);
    this.data.warehouseVouchers.update((list) => vouchers.reduce((acc, v) => upsertById(acc, v), list));
    return a;
  }
}
