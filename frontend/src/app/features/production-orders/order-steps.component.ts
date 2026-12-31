import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { errorText } from '../../core/api/api.service';
import { ProductionOrder } from '../../core/models/domain.models';
import { OrderStepView, OrderStepsView, StepDraft, StepEntryView } from '../../core/models/production-step.models';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { formatVnd } from '../../shared/format.util';
import { formatDay, isoDay } from '../../shared/period';
import { ProductionStepService } from './production-step.service';
import { draftOf } from './production-step.rules';
import { StepEditorComponent } from './step-editor.component';

/** Phần Công đoạn của một lệnh sản xuất: tiến độ, ghi sản lượng, sửa công đoạn khi lệnh chưa xong. */
@Component({
  selector: 'app-order-steps',
  standalone: true,
  imports: [NavIconComponent, StepEditorComponent],
  template: `
    <section class="card voucher-grid-card" aria-labelledby="os-title">
      <div class="os-head">
        <h2 id="os-title" class="form-section-title">Công đoạn</h2>
        @if (canEdit() && !draft()) {
          <div class="toolbar">
            @if (!view()?.steps?.length) { <button type="button" class="btn" (click)="copyRouting()">Lấy quy trình của thành phẩm</button> }
            <button type="button" class="btn" (click)="edit()"><app-nav-icon name="pencil" />{{ view()?.steps?.length ? 'Sửa công đoạn' : 'Thêm công đoạn' }}</button>
          </div>
        }
      </div>
      @if (draft(); as d) {
        <app-step-editor [steps]="d" (stepsChange)="draft.set($event)" [showsPay]="view()?.showsPay ?? false" [unit]="unit()" />
        <p class="form-note">Chỉ đổi lệnh này, quy trình của thành phẩm giữ nguyên. Đơn giá mới áp dụng cho sản lượng ghi từ lúc này.</p>
        <div class="toolbar">
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="save()"><app-nav-icon name="check" />Lưu công đoạn</button>
          <button type="button" class="btn" [disabled]="busy()" (click)="draft.set(null)">Bỏ thay đổi</button>
        </div>
      } @else if (view()?.steps?.length) {
        <div class="rp-surface rp-grid">
          <table class="book-table">
            <thead><tr>
              <th scope="col" class="r">#</th><th scope="col">Công đoạn</th><th scope="col">Tổ</th><th scope="col" class="r">Đạt / lệnh</th><th scope="col" class="r">Hỏng</th><th scope="col" class="r">Đang chờ làm</th><th scope="col">Hạn</th>
              @if (view()!.showsPay) { <th scope="col" class="r">Đơn giá khoán</th> }
              <th scope="col"><span class="visually-hidden">Thao tác</span></th>
            </tr></thead>
            <tbody>
              @for (s of view()!.steps; track s.id) {
                <tr>
                  <td class="r num">{{ $index + 1 }}</td><td>{{ s.name }}</td><td>{{ s.team }}</td>
                  <td class="r num">{{ n(s.done) }} / {{ n(order().quantity) }}</td><td class="r num" [class.amt-neg]="s.scrap > 0">{{ s.scrap ? n(s.scrap) : '—' }}</td>
                  <td class="r num">{{ s.waiting && open() ? n(s.waiting) : '—' }}</td>
                  <td class="num" [class.amt-neg]="isLate(s)">{{ s.dueDate ? day(s.dueDate) : '—' }}{{ isLate(s) ? ' (trễ)' : '' }}</td>
                  @if (view()!.showsPay) { <td class="r num">{{ s.unitPrice ? money(s.unitPrice) : '—' }}</td> }
                  <td>@if (canRecord() && s.waiting > 0) { <button type="button" class="btn row-act-btn" (click)="record(s)">Ghi sản lượng<span class="visually-hidden"> {{ s.name }}</span></button> }</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (entries().length) {
          <h3 class="os-sub">Sản lượng đã ghi</h3>
          <div class="rp-surface rp-grid">
            <table class="book-table">
              <thead><tr><th scope="col">Ngày</th><th scope="col">Công đoạn</th><th scope="col">Người làm</th><th scope="col" class="r">Đạt</th><th scope="col" class="r">Hỏng</th>@if (view()!.showsPay) { <th scope="col" class="r">Tiền khoán</th> }<th scope="col">Ghi chú</th><th scope="col">Người ghi</th><th scope="col"><span class="visually-hidden">Xoá</span></th></tr></thead>
              <tbody>
                @for (e of entries(); track e.id) {
                  <tr>
                    <td class="num">{{ day(e.date) }}</td><td>{{ e.stepName }}</td><td>{{ e.employeeName || '—' }}</td><td class="r num">{{ n(e.quantity) }}</td><td class="r num">{{ e.scrap ? n(e.scrap) : '—' }}</td>
                    @if (view()!.showsPay) { <td class="r num">{{ e.amount ? money(e.amount) : '—' }}</td> }
                    <td>{{ e.note }}</td><td>{{ e.createdBy }}</td>
                    <td>@if (mayRecord()) { <button type="button" class="icon-action" title="Xoá" [attr.aria-label]="'Xoá sản lượng ' + e.stepName + ' ngày ' + day(e.date)" (click)="remove(e)"><app-nav-icon name="trash" /></button> }</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      } @else if (view()) {
        <p class="form-note">Lệnh này không theo dõi công đoạn. {{ canEdit() ? 'Khai quy trình ở Sản xuất › Quy trình sản xuất thì lệnh lập sau tự có công đoạn.' : '' }}</p>
      }
    </section>
  `,
  styles: `
    .os-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-sm); margin-bottom: var(--space-sm); }
    .os-head .form-section-title { margin: 0; }
    .os-sub { margin: var(--space-md) 0 var(--space-xs); font-size: var(--text-sm); }
  `,
})
export class OrderStepsComponent {
  private readonly svc = inject(ProductionStepService);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly dialogs = inject(ConfirmService);
  readonly order = input.required<ProductionOrder>();
  readonly unit = input('');
  readonly view = signal<OrderStepsView | null>(null);
  readonly draft = signal<StepDraft[] | null>(null);
  readonly busy = signal(false);
  private readonly today = isoDay(new Date());
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly n = (x: number) => x.toLocaleString('vi-VN');

  readonly open = computed(() => this.order().status === 'NHAP' || this.order().status === 'DANG_SAN_XUAT');
  readonly canEdit = computed(() => this.open() && this.auth.can('production.approve'));
  readonly mayRecord = computed(() => this.auth.can('production.update_progress'));
  readonly canRecord = computed(() => this.order().status === 'DANG_SAN_XUAT' && this.mayRecord());
  readonly entries = computed(() => (this.view()?.steps ?? []).flatMap((s) => s.entries.map((e) => ({ ...e, stepName: s.name }))).sort((a, b) => b.date.localeCompare(a.date)));
  /** Số công đoạn cuối đã đạt; undefined khi lệnh không theo dõi hoặc chưa ghi gì. */
  readonly finished = computed(() => { const v = this.view(); return v && this.entries().length ? v.steps.at(-1)!.done : undefined; });

  private readonly load = effect(() => {
    const { id } = this.order(), status = this.order().status;
    if (id && status) untracked(() => void this.reload(id));
  });

  private async reload(id: string) {
    try {
      const v = await this.svc.ofOrder(id);
      if (this.order().id === id) this.view.set(v);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  isLate(s: OrderStepView) { return this.open() && !!s.dueDate && s.dueDate < this.today && s.done < this.order().quantity; }

  edit() { this.draft.set((this.view()?.steps ?? []).map(draftOf)); }

  async copyRouting() {
    try {
      const steps = (await this.svc.routings()).find((r) => r.productId === this.order().productId)?.steps ?? [];
      if (!steps.length) { this.toast.error('Thành phẩm này chưa khai quy trình. Khai ở Sản xuất › Quy trình sản xuất.'); return; }
      this.draft.set(steps.map(draftOf));
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async save() {
    this.busy.set(true);
    try {
      this.view.set(await this.svc.saveOrderSteps(this.order().id, this.draft()!));
      this.draft.set(null);
      this.toast.success('Đã lưu công đoạn của lệnh.');
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async record(s: OrderStepView) {
    try {
      const v = await this.svc.record(s, { code: this.order().code, unit: this.unit(), startDate: this.order().startDate });
      if (v) this.view.set(v);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async remove(e: StepEntryView & { stepName: string }) {
    const ok = await this.dialogs.ask({
      title: `Xoá sản lượng ${e.stepName} ngày ${formatDay(e.date)}?`, message: `Đạt ${this.n(e.quantity)}, hỏng ${this.n(e.scrap)}. Tiền khoán của dòng này (nếu có) cũng bỏ khỏi bảng lương.`, confirmLabel: 'Xoá', tone: 'danger',
    });
    if (!ok) return;
    try { this.view.set(await this.svc.removeEntry(e.id)); } catch (err) { this.toast.error(errorText(err)); }
  }
}
