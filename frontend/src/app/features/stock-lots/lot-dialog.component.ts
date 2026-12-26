/* Hallmark · component: dialog · genre: modern-minimal · design-system: design.md */
import { Component, ElementRef, computed, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { LotInput, LotProduct, LotQuantity } from '../../core/models/stock-lot.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { formatQty } from '../../shared/format.util';
import { formatDay } from '../../shared/period';
import { LotDraft, lotDrafts, lotInputs, lotIssue, lotTotal, parseSerials } from './lot-draft.rules';

export interface LotJob {
  product: LotProduct;
  /** Hàng vào kho (nhập số lô mới được) hay hàng ra (chỉ chọn trong các lô đang có). */
  incoming: boolean;
  quantity: number;
  lots: LotQuantity[];
  available: LotQuantity[];
  /** Dòng dưới tiêu đề: phiếu nào, kho nào. */
  where: string;
  save: (lots: LotInput[]) => Promise<unknown>;
}

/** Ghi lô, hạn dùng hoặc số serial cho một dòng hàng. Mở bằng `open(job)`, trả true khi đã lưu. */
@Component({
  selector: 'app-lot-dialog',
  standalone: true,
  imports: [DateInputDirective, FormsModule, NavIconComponent],
  styleUrls: ['../purchase-orders/receive-goods-dialog/receive-goods-dialog.component.scss'],
  styles: [`
    .ld-serials { width: 100%; font-family: var(--font-mono); }
    .rg-table .ld-text { width: 11rem; text-align: left; }
    .ld-add { margin-top: var(--space-xs); }
    .ld-picks { display: flex; flex-wrap: wrap; gap: var(--space-2xs); max-height: 12rem; overflow-y: auto; margin-block: var(--space-2xs) var(--space-sm); }
  `],
  template: `
    <dialog #dialog class="rg-dialog" aria-labelledby="ld-title" (close)="finish(false)">
      @if (job(); as j) {
        <header class="rg-head">
          <div>
            <h2 id="ld-title">{{ serial() ? 'Ghi số serial' : 'Ghi lô, hạn dùng' }}: {{ j.product.name }}</h2>
            <p class="subtitle"><span class="num">{{ j.product.code }}</span> · {{ j.where }} · số lượng <b class="num">{{ qty(j.quantity) }}</b> {{ j.product.baseUnit }}</p>
          </div>
          <button type="button" class="icon-action" aria-label="Đóng" (click)="close()"><app-nav-icon name="x" /></button>
        </header>
        <div class="rg-body">
          @if (serial()) {
            @if (!j.incoming) {
              <p class="field-label" id="ld-pick">Serial đang có ở kho này, bấm để chọn</p>
              <div class="ld-picks" role="group" aria-labelledby="ld-pick">
                @for (a of j.available; track a.lotNo) {
                  <button type="button" class="filter-toggle num" [attr.aria-pressed]="chosen().has(a.lotNo.toLowerCase())" (click)="toggle(a.lotNo)">{{ a.lotNo }}</button>
                } @empty { <p class="hint">Chưa có serial nào ở kho này. Ghi serial cho phiếu nhập trước.</p> }
              </div>
            }
            <div class="field">
              <label for="ld-serials">{{ j.incoming ? 'Số serial, mỗi dòng một số' : 'Serial xuất, mỗi dòng một số' }}</label>
              <textarea id="ld-serials" class="ld-serials" rows="8" [ngModel]="text()" (ngModelChange)="text.set($event)"></textarea>
              <span class="hint">Quét mã vạch hoặc dán cả cột từ Excel vào đây.</span>
            </div>
          } @else {
            <div class="rg-scroll">
              <table class="rg-table">
                <thead><tr>
                  <th scope="col">Số lô</th><th scope="col">Hạn dùng</th>@if (!j.incoming) { <th scope="col" class="c-num">Còn ở kho</th> }<th scope="col" class="c-num">Số lượng</th>
                  @if (j.incoming) { <th scope="col"><span class="visually-hidden">Xoá dòng</span></th> }
                </tr></thead>
                <tbody>
                  @for (r of rows(); track $index; let i = $index) {
                    <tr>
                      @if (j.incoming) {
                        <td><input type="text" class="ld-text" maxlength="60" [ngModel]="r.lotNo" (ngModelChange)="patch(i, { lotNo: $event })" [attr.aria-label]="'Số lô dòng ' + (i + 1)" /></td>
                        <td><input appDate class="ld-text" [ngModel]="r.expiryDate" (ngModelChange)="patch(i, { expiryDate: $event ?? '' })" [attr.aria-label]="'Hạn dùng dòng ' + (i + 1)" /></td>
                      } @else {
                        <td class="num">{{ r.lotNo }}</td><td class="num">{{ r.expiryDate ? day(r.expiryDate) : 'Không ghi' }}</td><td class="c-num num">{{ qty(r.available ?? 0) }}</td>
                      }
                      <td class="c-num"><input type="number" min="0" step="any" placeholder="0" [ngModel]="r.quantity" (ngModelChange)="patch(i, { quantity: $event })" [attr.aria-label]="'Số lượng dòng ' + (i + 1)" /></td>
                      @if (j.incoming) { <td><button type="button" class="icon-action" [attr.aria-label]="'Xoá dòng ' + (i + 1)" (click)="remove(i)"><app-nav-icon name="trash" /></button></td> }
                    </tr>
                  } @empty { <tr><td class="rg-empty" colspan="4">Kho này chưa có lô nào của mặt hàng. Ghi lô cho phiếu nhập trước.</td></tr> }
                </tbody>
              </table>
            </div>
            @if (j.incoming) { <div class="toolbar ld-add"><button type="button" class="btn" (click)="add()"><app-nav-icon name="plus" />Thêm lô</button></div> }
          }
        </div>
        <footer class="rg-foot">
          <p class="rg-summary" [class.text-danger]="!!failure() || !!issue()" role="status">{{ failure() || issue() || progress() }}</p>
          <div class="toolbar">
            <button type="button" class="btn" (click)="close()">Huỷ</button>
            <button type="button" class="btn btn-primary" [disabled]="saving() || !!issue()" (click)="save()">{{ saving() ? 'Đang lưu…' : 'Lưu' }}</button>
          </div>
        </footer>
      }
    </dialog>
  `,
})
export class LotDialogComponent {
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private resolve: ((saved: boolean) => void) | null = null;
  readonly job = signal<LotJob | null>(null);
  readonly rows = signal<LotDraft[]>([]);
  readonly text = signal('');
  readonly saving = signal(false);
  readonly failure = signal('');
  readonly qty = formatQty;
  readonly day = formatDay;
  readonly serial = computed(() => this.job()?.product.trackMode === 'SERIAL');
  private readonly serials = computed(() => parseSerials(this.text()));
  readonly chosen = computed(() => new Set(this.serials().map((s) => s.toLowerCase())));
  private readonly count = computed(() => (this.serial() ? this.serials().length : lotTotal(this.rows())));
  readonly issue = computed(() => {
    const quantity = this.job()?.quantity ?? 0;
    if (!this.serial()) return lotIssue(this.rows(), quantity);
    return this.count() > quantity ? `Đã nhập ${formatQty(this.count())} serial, nhiều hơn số lượng ${formatQty(quantity)}.` : '';
  });
  readonly progress = computed(() => {
    const quantity = this.job()?.quantity ?? 0, left = quantity - this.count();
    return `Đã ghi ${formatQty(this.count())} / ${formatQty(quantity)}` + (left > 0.00005 ? `, còn thiếu ${formatQty(left)}. Lưu được, phần thiếu ghi sau.` : '.');
  });

  open(job: LotJob): Promise<boolean> {
    this.job.set(job);
    this.rows.set(lotDrafts(job.incoming, job.lots, job.available, job.quantity));
    this.text.set(job.lots.map((l) => l.lotNo).join('\n'));
    this.failure.set('');
    this.dialog().nativeElement.showModal();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  close(): void { this.dialog().nativeElement.close(); }

  finish(saved: boolean): void {
    this.resolve?.(saved);
    this.resolve = null;
  }

  patch(i: number, p: Partial<LotDraft>): void { this.failure.set(''); this.rows.update((rs) => rs.map((r, x) => (x === i ? { ...r, ...p } : r))); }
  add(): void { this.rows.update((rs) => [...rs, { lotNo: '', expiryDate: '', quantity: Math.max(0, (this.job()?.quantity ?? 0) - lotTotal(rs)) || null }]); }
  remove(i: number): void { this.rows.update((rs) => rs.filter((_, x) => x !== i)); }

  toggle(lotNo: string): void {
    const has = this.chosen().has(lotNo.toLowerCase());
    this.text.set((has ? this.serials().filter((s) => s.toLowerCase() !== lotNo.toLowerCase()) : [...this.serials(), lotNo]).join('\n'));
  }

  async save(): Promise<void> {
    const j = this.job();
    if (!j || this.issue() || this.saving()) return;
    this.saving.set(true);
    this.failure.set('');
    try {
      await j.save(this.serial() ? this.serials().map((lotNo) => ({ lotNo, quantity: 1 })) : lotInputs(this.rows()));
      this.finish(true);
      this.close();
    } catch (e) {
      this.failure.set(errorText(e));
    } finally {
      this.saving.set(false);
    }
  }
}
