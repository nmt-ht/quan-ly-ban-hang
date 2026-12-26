/* Hallmark · component: section · genre: modern-minimal · design-system: design.md */
import { Component, effect, inject, input, signal, viewChild } from '@angular/core';
import { errorText } from '../../core/api/api.service';
import { VoucherLotLine, VoucherLots } from '../../core/models/stock-lot.models';
import { ToastService } from '../../core/services/toast.service';
import { formatQty } from '../../shared/format.util';
import { formatDay } from '../../shared/period';
import { LotDialogComponent } from './lot-dialog.component';
import { StockLotService } from './stock-lot.service';

/** Khối "Lô, serial" trên phiếu kho: lô đã ghi của từng dòng, và nút ghi hoặc sửa. Phiếu không có hàng theo dõi lô thì không hiện gì. */
@Component({
  selector: 'app-voucher-lots',
  standalone: true,
  imports: [LotDialogComponent],
  styles: [`.vl-lots { white-space: normal; min-width: 14rem; }`],
  template: `
    @if (view()?.lines?.length) {
      <section class="card section-block" aria-labelledby="vl-title">
        <h2 id="vl-title" class="form-section-title">Lô, serial</h2>
        <div class="rp-surface book-wrap">
          <table class="book-table">
            <thead><tr><th scope="col">Mặt hàng</th><th scope="col" class="r">Số lượng</th><th scope="col">Lô, serial đã ghi</th><th scope="col" class="r">Chưa ghi</th><th scope="col" aria-label="Thao tác"></th></tr></thead>
            <tbody>
              @for (l of view()!.lines; track l.lineId) {
                <tr>
                  <td><span class="code">{{ l.product.code }}</span> {{ l.product.name }}</td>
                  <td class="r num">{{ qty(l.quantity) }}</td>
                  <td class="vl-lots">{{ text(l) }}</td>
                  <td class="r num" [class.text-warning]="missing(l) > 0" [class.is-zero]="!missing(l)">{{ missing(l) ? qty(missing(l)) : '—' }}</td>
                  <td class="r">@if (canWrite && !view()!.isCancelled) { <button type="button" class="btn row-act-btn" (click)="edit(l)">{{ l.lots.length ? 'Sửa' : 'Ghi' }} {{ l.product.trackMode === 'SERIAL' ? 'serial' : 'lô' }}</button> }</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    }
    <app-lot-dialog />
  `,
})
export class VoucherLotsComponent {
  private readonly svc = inject(StockLotService);
  private readonly toast = inject(ToastService);
  private readonly dialog = viewChild.required(LotDialogComponent);
  readonly voucherId = input.required<string>();
  /** Đọc lại khi phiếu bị huỷ. */
  readonly cancelled = input(false);
  readonly view = signal<VoucherLots | null>(null);
  readonly canWrite = this.svc.canWrite();
  readonly qty = formatQty;

  constructor() {
    effect(() => {
      this.cancelled();
      void this.load(this.voucherId());
    });
  }

  private async load(id: string): Promise<void> {
    try {
      const v = await this.svc.voucher(id);
      if (id === this.voucherId()) this.view.set(v);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  missing(l: VoucherLotLine): number { return Math.round((l.quantity - l.lots.reduce((s, x) => s + x.quantity, 0)) * 10_000) / 10_000; }

  text(l: VoucherLotLine): string {
    if (!l.lots.length) return 'Chưa ghi';
    if (l.product.trackMode === 'SERIAL') return l.lots.map((x) => x.lotNo).join(', ');
    return l.lots.map((x) => `${x.lotNo}: ${formatQty(x.quantity)}${x.expiryDate ? ` (HSD ${formatDay(x.expiryDate)})` : ''}`).join('; ');
  }

  async edit(l: VoucherLotLine): Promise<void> {
    const v = this.view();
    if (!v) return;
    if (await this.dialog().open({ ...l, where: v.code, save: (lots) => this.svc.setLine(l.lineId, lots) })) {
      this.toast.success(`Đã ghi ${l.product.trackMode === 'SERIAL' ? 'serial' : 'lô'} cho ${l.product.code} trên ${v.code}.`);
      await this.load(v.id);
    }
  }
}
