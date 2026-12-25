/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { FxPreview, FxRevaluationView } from '../../core/models/fx.models';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { formatVnd } from '../../shared/format.util';
import { formatDay, isoDay } from '../../shared/period';
import { FxPageService } from './fx-page.service';
import { fxText } from './fx-voucher.component';

/** Phần "Đánh giá lại cuối kỳ" của trang Ngoại tệ: xem trước chênh lệch của tiền và công nợ theo tỷ giá cuối kỳ rồi ghi sổ. */
@Component({
  selector: 'app-fx-revaluation',
  standalone: true,
  imports: [DataTableComponent, DateInputDirective, FormsModule, NavIconComponent],
  template: `
    <section class="card section-block" aria-labelledby="dg-form">
      <h2 id="dg-form" class="form-section-title">Đánh giá lại số dư ngoại tệ</h2>
      <div class="form-grid-3">
        <div class="field"><label for="dg-date">Đến ngày <span class="required-mark">*</span></label><input id="dg-date" appDate [max]="today" [ngModel]="date()" (ngModelChange)="date.set($event); rates.set([]); load()" /></div>
        @for (r of rates(); track r.currency) {
          <div class="field"><label [for]="'dg-' + r.currency">Tỷ giá {{ r.currency }} cuối kỳ</label><input [id]="'dg-' + r.currency" type="number" min="0" step="any" class="num" [ngModel]="r.rate || null" (ngModelChange)="setRate(r.currency, $event)" (change)="load()" /></div>
        }
      </div>
      <p class="hint">Chênh lệch đi qua TK 413 rồi kết chuyển sang 515 (lãi) hoặc 635 (lỗ). Hỏi kế toán tỷ giá ngân hàng nào được dùng cho cuối kỳ.</p>
      @if (canEdit && rows().length) {
        <div class="dg-save">
          <button type="button" class="btn btn-primary" [disabled]="busy() || !!preview()?.missing?.length" (click)="save()"><app-nav-icon name="check" />Đánh giá lại</button>
          <span class="hint" role="status">{{ preview()?.missing?.length ? 'Nhập tỷ giá ' + preview()!.missing.join(', ') : 'Ghi sổ ngày ' + day(preview()!.date) }}</span>
        </div>
      }
    </section>
    @if (preview(); as p) {
      @if (rows().length) {
        <dl class="list-totals"><div><dt>{{ p.gain >= 0 ? 'Lãi tỷ giá' : 'Lỗ tỷ giá' }}</dt><dd class="num">{{ p.missing.length ? 'Chưa đủ tỷ giá' : money(abs(p.gain)) }}</dd></div></dl>
        <div class="rp-surface book-wrap">
          <table class="line-table book-table">
            <thead><tr><th scope="col">Khoản mục</th><th scope="col">Đối tác</th><th scope="col" class="r">Ngoại tệ</th><th scope="col" class="r">Đang ghi sổ</th><th scope="col" class="r">Đánh giá lại</th><th scope="col" class="r">Lãi (+), lỗ (−)</th></tr></thead>
            <tbody>@for (r of rows(); track r.key) { <tr><td>{{ r.name }}</td><td>{{ r.partner }}</td><td class="r num">{{ fx(r.fx, r.currency) }}</td><td class="r num">{{ money(r.before) }}</td><td class="r num">{{ money(r.after) }}</td><td class="r num">{{ money(r.gain) }}</td></tr> }</tbody>
          </table>
        </div>
      } @else { <p class="form-note">Đến ngày {{ day(p.date) }} không có số dư ngoại tệ nào.</p> }
    }
    <h2 class="form-section-title dg-history">Các lần đã đánh giá lại</h2>
    <app-data-table [columns]="columns" [rows]="history()" [actions]="canEdit ? actions() : undefined" emptyTitle="Chưa đánh giá lại lần nào" emptyHint="Thường làm vào cuối năm, trước khi kết chuyển lãi lỗ." />
    <ng-template #actionsTpl let-r>@if (r.canUndo) { <button type="button" class="btn row-act-btn btn-danger-ghost" [disabled]="busy()" (click)="undo(r)">Huỷ</button> }</ng-template>
  `,
  styles: [`.dg-save { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-sm); margin-top: var(--space-sm); } .dg-history { margin-top: var(--space-lg); }`],
})
export class FxRevaluationComponent {
  readonly history = input.required<FxRevaluationView[]>();
  readonly saved = output<void>();
  private readonly svc = inject(FxPageService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  readonly canEdit = inject(AuthService).can('accounting.manual');
  private readonly actionsRef = viewChild<TemplateRef<{ $implicit: FxRevaluationView }>>('actionsTpl');
  readonly actions = computed(() => this.actionsRef());
  readonly money = formatVnd;
  readonly fx = fxText;
  readonly day = formatDay;
  readonly abs = Math.abs;
  readonly today = isoDay(new Date());
  readonly date = signal(this.today);
  readonly rates = signal<{ currency: string; rate: number }[]>([]);
  readonly preview = signal<FxPreview | null>(null);
  readonly busy = signal(false);
  readonly rows = computed(() => {
    const p = this.preview();
    return p ? [
      ...p.cash.map((c) => ({ key: c.accountId, name: c.name, partner: '', fx: c.fx, currency: c.currency, before: c.before, after: c.after, gain: c.after - c.before })),
      ...p.debts.map((d) => ({ key: d.ref, name: `${d.side === 'KHACH_HANG' ? 'Phải thu' : 'Phải trả'} ${d.ref}`, partner: d.partnerName, fx: d.fxOpen, currency: d.currency, before: d.vndOpen, after: d.after, gain: d.side === 'KHACH_HANG' ? d.after - d.vndOpen : d.vndOpen - d.after })),
    ] : [];
  });
  readonly columns: DataTableColumn<FxRevaluationView>[] = [
    { key: 'date', label: 'Đến ngày', format: (r) => formatDay(r.date), mono: true },
    { key: 'rates', label: 'Tỷ giá', format: (r) => r.rates.map((x) => `${x.currency} ${fxText(x.rate)}`).join(', ') },
    { key: 'gain', label: 'Lãi (+), lỗ (−)', align: 'right', format: (r) => formatVnd(r.gain) },
    { key: 'createdBy', label: 'Người lập' },
    { key: 'status', label: 'Trạng thái', format: (r) => (r.isCancelled ? 'Đã huỷ' : 'Đã ghi'), badge: (r) => (r.isCancelled ? 'badge-muted' : 'badge-success') },
  ];

  private seq = 0;
  constructor() { void this.load(); }

  setRate(currency: string, rate: number | null) { this.rates.update((l) => l.map((r) => (r.currency === currency ? { ...r, rate: Number(rate) || 0 } : r))); }

  async load() {
    if (!this.date()) return;
    const seq = ++this.seq;
    try {
      const p = await this.svc.preview(this.date(), this.rates());
      if (seq !== this.seq) return;
      this.preview.set(p); this.rates.set(p.rates);
    } catch (e) { if (seq === this.seq) this.toast.error(errorText(e)); }
  }

  async save() {
    const p = this.preview()!;
    if (!(await this.confirm.ask({ title: `Đánh giá lại ngoại tệ đến ngày ${formatDay(p.date)}?`, message: `${p.gain >= 0 ? 'Lãi' : 'Lỗ'} tỷ giá ${formatVnd(Math.abs(p.gain))} được ghi sổ. Sau đó không thêm hay huỷ được phiếu ngoại tệ từ ngày này trở về trước.`, confirmLabel: 'Đánh giá lại' }))) return;
    this.busy.set(true);
    try { await this.svc.revalue({ date: p.date, rates: this.rates() }); this.toast.success('Đã đánh giá lại số dư ngoại tệ.'); this.saved.emit(); await this.load(); }
    catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }

  async undo(r: FxRevaluationView) {
    if (!(await this.confirm.ask({ title: `Huỷ đánh giá lại ngày ${formatDay(r.date)}?`, message: 'Quỹ và công nợ trở về tỷ giá trước đó, các bút toán được đảo.', confirmLabel: 'Huỷ đánh giá lại', cancelLabel: 'Không huỷ', tone: 'danger' }))) return;
    this.busy.set(true);
    try { await this.svc.undoRevaluation(r.id); this.toast.success('Đã huỷ đánh giá lại.'); this.saved.emit(); await this.load(); }
    catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }
}
