/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { errorText } from '../../core/api/api.service';
import { ProductRouting, StepDraft } from '../../core/models/production-step.models';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { formatVnd } from '../../shared/format.util';
import { SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { draftOf } from './production-step.rules';
import { ProductionStepService } from './production-step.service';
import { StepEditorComponent } from './step-editor.component';

/** /san-xuat/quy-trinh — các công đoạn làm ra từng thành phẩm; lập lệnh sản xuất thì chép sang lệnh. */
@Component({
  selector: 'app-production-routings',
  standalone: true,
  imports: [NavIconComponent, SearchSelectComponent, StepEditorComponent],
  template: `
    <div class="page-header"><div>
      <h1>Quy trình sản xuất</h1>
      <p class="subtitle">Các công đoạn làm ra một thành phẩm, theo thứ tự. Lệnh sản xuất chép quy trình lúc lập; sửa quy trình sau đó không đổi lệnh đã lập.</p>
    </div></div>

    <div class="filters-bar">
      <app-search-select class="pr-pick" ariaLabel="Thành phẩm" placeholder="Chọn thành phẩm…" searchPlaceholder="Tìm mã hoặc tên thành phẩm…" [options]="options()" [value]="productId()" (valueChange)="pick($event)" />
    </div>

    @if (product(); as p) {
      <section class="card section-block" aria-labelledby="pr-title">
        <h2 id="pr-title" class="form-section-title">{{ p.code }} {{ p.name }}</h2>
        @if (canManage) {
          @if (!draft().length && others().length) {
            <div class="field pr-copy"><label for="pr-copy">Chép từ thành phẩm khác</label>
              <app-search-select inputId="pr-copy" placeholder="Chọn thành phẩm đã có quy trình…" [options]="others()" value="" (valueChange)="copyFrom($event)" /></div>
          }
          <app-step-editor [steps]="draft()" (stepsChange)="draft.set($event); dirty.set(true)" [unit]="p.baseUnit" />
          <p class="form-note">Số ngày để tính hạn từng công đoạn kể từ ngày bắt đầu lệnh. Phút công là thời gian một người làm xong một {{ p.baseUnit }}, để Lịch sản xuất chia việc theo số người của tổ. Đơn giá khoán trả cho mỗi {{ p.baseUnit }} đạt, chỉ áp dụng cho nhân viên hưởng lương khoán.</p>
          <div class="toolbar"><button type="button" class="btn btn-primary" [disabled]="busy() || !dirty()" (click)="save()"><app-nav-icon name="check" />Lưu quy trình</button></div>
        } @else {
          <ol>@for (s of draft(); track $index) { <li>{{ s.name }}{{ s.team ? ', ' + s.team : '' }}{{ s.days ? ', ' + s.days + ' ngày' : '' }}</li> } @empty { <li>Chưa khai quy trình.</li> }</ol>
        }
      </section>
    }

    <div class="rp-surface rp-grid">
      <table class="book-table">
        <thead><tr><th scope="col">Mã</th><th scope="col">Thành phẩm</th><th scope="col">Công đoạn</th><th scope="col" class="r">Số ngày</th>@if (canManage) { <th scope="col" class="r">Tiền khoán / ĐVT</th> }<th scope="col"><span class="visually-hidden">Mở</span></th></tr></thead>
        <tbody>
          @for (r of rows(); track r.id) {
            <tr><td class="code">{{ r.code }}</td><td>{{ r.name }}</td><td>{{ r.names }}</td><td class="r num">{{ r.days || '—' }}</td>@if (canManage) { <td class="r num">{{ r.price ? money(r.price) : '—' }}</td> }
              <td><button type="button" class="btn row-act-btn" (click)="pick(r.id)">{{ canManage ? 'Sửa' : 'Xem' }}<span class="visually-hidden"> {{ r.name }}</span></button></td></tr>
          } @empty { <tr><td class="book-none" [attr.colspan]="canManage ? 6 : 5">Chưa thành phẩm nào có quy trình. Chọn một thành phẩm ở trên để khai.</td></tr> }
        </tbody>
      </table>
    </div>
  `,
  styles: `
    .pr-pick { min-width: min(28rem, 100%); }
    .pr-copy { max-width: 28rem; margin-bottom: var(--space-md); }
  `,
})
export class ProductionRoutingsComponent {
  private readonly svc = inject(ProductionStepService);
  private readonly data = inject(DataStore);
  private readonly toast = inject(ToastService);
  private readonly dialogs = inject(ConfirmService);
  readonly canManage = inject(AuthService).can('bom.manage');
  readonly routings = signal<ProductRouting[]>([]);
  readonly productId = signal('');
  readonly draft = signal<StepDraft[]>([]);
  readonly dirty = signal(false);
  readonly busy = signal(false);
  readonly money = formatVnd;

  private readonly finished = computed(() => this.data.products().filter((p) => p.type === 'THANH_PHAM'));
  readonly options = computed(() => this.finished().map((p) => ({ value: p.id, label: `${p.code} ${p.name}` })));
  readonly others = computed(() => this.options().filter((o) => o.value !== this.productId() && this.routings().some((r) => r.productId === o.value)));
  readonly product = computed(() => this.finished().find((p) => p.id === this.productId()));
  readonly rows = computed(() => this.routings().map((r) => {
    const p = this.data.products().find((x) => x.id === r.productId);
    return { id: r.productId, code: p?.code ?? '', name: p?.name ?? '', names: r.steps.map((s) => s.name).join(' → '), days: r.steps.reduce((s, x) => s + x.days, 0), price: r.steps.reduce((s, x) => s + (x.unitPrice ?? 0), 0) };
  }).sort((a, b) => a.code.localeCompare(b.code)));

  constructor() {
    this.svc.routings().then((r) => { this.routings.set(r); if (this.productId() && !this.dirty()) this.reset(); }).catch((e) => this.toast.error(errorText(e)));
  }

  private stepsOf(id: string) { return (this.routings().find((r) => r.productId === id)?.steps ?? []).map(draftOf); }
  private reset() { this.draft.set(this.stepsOf(this.productId())); this.dirty.set(false); }

  async pick(id: string) {
    if (id === this.productId()) return;
    if (this.dirty() && !(await this.dialogs.ask({ title: 'Bỏ quy trình đang sửa?', message: 'Các công đoạn vừa sửa chưa lưu.', confirmLabel: 'Bỏ thay đổi', cancelLabel: 'Sửa tiếp', tone: 'danger' }))) return;
    this.productId.set(id);
    this.reset();
    window.scrollTo({ top: 0 });
  }

  copyFrom(id: string) { if (id) { this.draft.set(this.stepsOf(id)); this.dirty.set(true); } }

  async save() {
    this.busy.set(true);
    try {
      this.routings.set(await this.svc.saveRouting(this.productId(), this.draft()));
      this.reset();
      this.toast.success(`Đã lưu quy trình của ${this.product()?.name}.`);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }
}
