/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { AllocationCriterion, AllocationOrder, AllocationRun, AllocationView } from '../../core/models/costing.models';
import { AccountingService } from '../../core/services/accounting.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { MonthPickerComponent } from '../../shared/month-picker/month-picker.component';
import { isoDay } from '../../shared/period';
import { previewShares } from './allocation-share';

const CRITERIA: { value: AllocationCriterion; label: string }[] = [
  { value: 'VAT_TU', label: 'Vật tư đã xuất' }, { value: 'NHAN_CONG', label: 'Nhân công trực tiếp' }, { value: 'SAN_LUONG', label: 'Số lượng' }, { value: 'HE_SO', label: 'Số lượng nhân hệ số' },
];

/** Phần "Phân bổ chi phí chung" của trang Giá thành: chia lương xưởng và chi phí sản xuất chung của tháng cho các lệnh. */
@Component({
  selector: 'app-cost-allocation',
  standalone: true,
  imports: [FormsModule, MoneyInputDirective, MonthPickerComponent, NavIconComponent, RouterLink],
  template: `
    <div class="filters-bar"><app-month-picker ariaLabel="Tháng phân bổ" [value]="month()" (valueChange)="setMonth($event)" /></div>
    @if (data(); as d) {
      <dl class="list-totals">
        <div><dt>Lương xưởng chưa phân bổ</dt><dd class="num">{{ money(d.pool.labor) }}</dd></div>
        <div><dt>Chi phí sản xuất chung chưa phân bổ</dt><dd class="num">{{ money(d.pool.overhead) }}</dd></div>
      </dl>
      @if (!d.ledgerActive) { <p class="form-note">Tháng này chưa ghi sổ kế toán nên chưa có chi phí ở TK 154 để phân bổ.</p> }
      @if (active(); as r) {
        <section class="card section-block" aria-labelledby="pb-done">
          <h2 id="pb-done" class="form-section-title">Đã phân bổ tháng {{ monthLabel() }}</h2>
          <p>Lương {{ money(r.labor) }}, sản xuất chung {{ money(r.overhead) }}, chia theo {{ criterionLabel(r.criterion).toLowerCase() }} cho {{ r.orders.join(', ') }}. Người lập: {{ r.createdBy }}.</p>
          @if (r.toCogs) { <p class="hint">{{ money(r.toCogs) }} thuộc lệnh đã nghiệm thu nên ghi thẳng vào giá vốn (Nợ 632 / Có 154).</p> }
          @if (canEdit) { <div class="toolbar"><button type="button" class="btn btn-danger-ghost" [disabled]="busy()" (click)="undo(r)">Huỷ phân bổ</button></div> }
        </section>
      } @else if (!d.orders.length) {
        <p class="form-note">Tháng này chưa có lệnh sản xuất nào đang làm hoặc vừa nghiệm thu.</p>
      } @else {
        <section class="card section-block" aria-labelledby="pb-form">
          <h2 id="pb-form" class="form-section-title">Số tiền và cách chia</h2>
          <div class="form-grid-3">
            <div class="field"><label for="pb-labor">Lương xưởng</label><input id="pb-labor" type="text" appMoney class="num" placeholder="0" [disabled]="!canEdit" [ngModel]="labor()" (ngModelChange)="labor.set(+$event || 0)" />
              <span class="hint">Gồm lương và bảo hiểm của bộ phận sản xuất trên bảng lương đã chốt.</span></div>
            <div class="field"><label for="pb-overhead">Chi phí sản xuất chung</label><input id="pb-overhead" type="text" appMoney class="num" placeholder="0" [disabled]="!canEdit" [ngModel]="overhead()" (ngModelChange)="overhead.set(+$event || 0)" />
              <span class="hint">Khấu hao, phân bổ công cụ, điện nước… đã hạch toán vào TK 154.</span></div>
            <div class="field"><label for="pb-by">Chia theo</label>
              <select id="pb-by" [disabled]="!canEdit" [ngModel]="criterion()" (ngModelChange)="criterion.set($event)">@for (c of criteria; track c.value) { <option [value]="c.value">{{ c.label }}</option> }</select></div>
          </div>
        </section>
        <div class="rp-surface book-wrap">
          <table class="line-table book-table">
            <thead><tr>
              <th scope="col">Lệnh</th><th scope="col">Thành phẩm</th><th scope="col" class="r">Số lượng</th>
              @if (criterion() === 'HE_SO') { <th scope="col" class="r">Hệ số</th> }
              <th scope="col" class="r">Vật tư</th><th scope="col" class="r">Nhân công trực tiếp</th><th scope="col" class="r">Lương nhận</th><th scope="col" class="r">Sản xuất chung nhận</th>
            </tr></thead>
            <tbody>
              @for (o of d.orders; track o.id) {
                <tr>
                  <td><label class="pb-pick"><input type="checkbox" [disabled]="!canEdit" [checked]="!skipped().has(o.id)" (change)="toggle(o.id)" /><span class="num">{{ o.code }}</span></label>@if (o.status === 'HOAN_TAT') { <span class="badge badge-success">Đã nghiệm thu</span> }</td>
                  <td>{{ o.productName }}</td>
                  <td class="r num">{{ o.quantity }}</td>
                  @if (criterion() === 'HE_SO') { <td class="r"><input type="number" min="0.01" step="0.1" class="num pb-rate" [disabled]="!canEdit" [attr.aria-label]="'Hệ số của ' + o.productName + ', lệnh ' + o.code" [ngModel]="o.coefficient" (ngModelChange)="setRate(o.productId, $event)" /></td> }
                  <td class="r num">{{ money(o.material) }}</td><td class="r num">{{ money(o.directLabor) }}</td>
                  <td class="r num">{{ money(shares().get(o.id)?.labor ?? 0) }}</td><td class="r num">{{ money(shares().get(o.id)?.overhead ?? 0) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <p class="hint">{{ d.method === 'TUC_THOI' ? 'Phần của lệnh đã nghiệm thu ghi thẳng vào giá vốn, vì giá nhập kho đã chốt lúc nghiệm thu. Lệnh đang làm giữ ở chi phí dở dang.' : 'Phần của lệnh đã nghiệm thu vào giá thành phẩm khi bạn tính lại giá xuất kho của tháng.' }}</p>
        @if (canEdit) {
          <div class="form-actions-bar">
            <span class="hint" role="status">Phân bổ {{ money(labor() + overhead()) }} cho {{ chosen().length }} lệnh</span>
            <div class="form-actions"><button type="button" class="btn btn-primary" [disabled]="busy() || !d.ledgerActive || !chosen().length || labor() + overhead() <= 0" (click)="save()"><app-nav-icon name="check" />Phân bổ</button></div>
          </div>
        }
      }
      @if (needsCosting()) { <p class="form-note" role="status">Đã phân bổ. <a routerLink="/ke-toan/tinh-gia-xuat-kho">Tính lại giá xuất kho tháng {{ monthLabel() }}</a> để giá thành phẩm nhận phần chi phí này.</p> }
    }
  `,
  styles: [`
    .pb-pick { display: inline-flex; align-items: center; gap: var(--space-2xs); margin-right: var(--space-2xs); }
    .pb-rate { width: 6rem; text-align: right; }
  `],
})
export class CostAllocationComponent {
  private readonly svc = inject(AccountingService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  readonly canEdit = inject(AuthService).can('accounting.manual');
  readonly criteria = CRITERIA;
  readonly money = formatVnd;
  readonly month = signal(isoDay(new Date()).slice(0, 7));
  readonly monthLabel = computed(() => this.month().split('-').reverse().join('/'));
  readonly data = signal<AllocationView | null>(null);
  readonly labor = signal(0);
  readonly overhead = signal(0);
  readonly criterion = signal<AllocationCriterion>('VAT_TU');
  readonly skipped = signal<ReadonlySet<string>>(new Set());
  readonly busy = signal(false);
  readonly needsCosting = signal(false);
  readonly active = computed<AllocationRun | undefined>(() => this.data()?.runs.find((r) => !r.isCancelled));
  readonly chosen = computed<AllocationOrder[]>(() => (this.data()?.orders ?? []).filter((o) => !this.skipped().has(o.id)));
  readonly shares = computed(() => previewShares(this.chosen(), this.criterion(), this.labor(), this.overhead()));

  private seq = 0;
  constructor() { void this.load(); }

  criterionLabel(c: AllocationCriterion) { return CRITERIA.find((x) => x.value === c)!.label; }

  setMonth(month: string) {
    if (!month || month === this.month()) return;
    this.month.set(month); this.data.set(null); this.needsCosting.set(false);
    void this.load();
  }

  async load() {
    const seq = ++this.seq;
    try {
      const d = await this.svc.costAllocations(this.month());
      if (seq !== this.seq) return;
      this.data.set(d); this.skipped.set(new Set());
      this.labor.set(Math.max(0, d.pool.labor)); this.overhead.set(Math.max(0, d.pool.overhead));
    } catch (e) { if (seq === this.seq) this.toast.error(errorText(e)); }
  }

  toggle(id: string) {
    const next = new Set(this.skipped());
    if (!next.delete(id)) next.add(id);
    this.skipped.set(next);
  }

  setRate(productId: string, value: number | null) {
    this.data.update((d) => d && { ...d, orders: d.orders.map((o) => (o.productId === productId ? { ...o, coefficient: Number(value) || 0 } : o)) });
  }

  async save() {
    const orders = this.chosen(), criterion = this.criterion();
    if (criterion === 'HE_SO' && orders.some((o) => o.coefficient <= 0)) { this.toast.error('Hệ số phải lớn hơn 0.'); return; }
    this.toast.clear(); this.busy.set(true);
    try {
      const r = await this.svc.allocateCosts({
        month: this.month(), labor: this.labor(), overhead: this.overhead(), criterion, orderIds: orders.map((o) => o.id),
        coefficients: criterion === 'HE_SO' ? [...new Map(orders.map((o) => [o.productId, { productId: o.productId, value: o.coefficient }])).values()] : undefined,
      });
      this.toast.success(`Đã phân bổ cho ${r.orders} lệnh.`);
      this.needsCosting.set(r.needsCosting);
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }

  async undo(r: AllocationRun) {
    if (!(await this.confirm.ask({ title: `Huỷ phân bổ tháng ${this.monthLabel()}?`, message: `${formatVnd(r.labor + r.overhead)} trở lại phần chưa phân bổ.${r.toCogs ? ' Bút toán giá vốn được đảo.' : ''}`, confirmLabel: 'Huỷ phân bổ', tone: 'danger' }))) return;
    this.busy.set(true);
    try { await this.svc.undoCostAllocation(r.id); this.needsCosting.set(false); this.toast.success('Đã huỷ phân bổ.'); await this.load(); }
    catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }
}
