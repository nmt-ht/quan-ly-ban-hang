/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { seesPurchasePrices } from '../../core/auth/purchase-prices';
import { AssemblyKind, AssemblyView } from '../../core/models/assembly.models';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { formatQty, formatVnd } from '../../shared/format.util';
import { formatDay, isoDay } from '../../shared/period';
import { PickableWarehousesPipe } from '../../shared/pickable-warehouses.pipe';
import { ProductPickerComponent } from '../../shared/product-picker/product-picker.component';
import { AssemblyDraft, PartRow, assemblyInput, assemblyIssue, blankPart, partsOfBom } from './assembly-form.rules';
import { AssemblyService } from './assembly.service';

const KIND: Record<AssemblyKind, string> = { LAP_RAP: 'Lắp ráp', THAO_DO: 'Tháo dỡ' };

/** /kho/lap-rap — lắp các bộ phận thành một hàng, hoặc tháo một hàng thành các bộ phận, không cần lệnh sản xuất. */
@Component({
  selector: 'app-assemblies',
  standalone: true,
  imports: [DataTableComponent, DateInputDirective, FormsModule, NavIconComponent, PickableWarehousesPipe, ProductPickerComponent, RouterLink],
  template: `
    <div class="page-header">
      <div>
        <h1>{{ current() ? kindText[current()!.kind] + ' ' + current()!.code : 'Lắp ráp, tháo dỡ' }}</h1>
        <p class="subtitle">{{ current() ? 'Ngày ' + day(current()!.date) + ' · ' + current()!.createdBy : 'Ghép các bộ phận thành một mặt hàng, hoặc tách một mặt hàng ra bộ phận, không cần lệnh sản xuất.' }}</p>
      </div>
      @if (current()) {
        <div class="toolbar"><button type="button" class="btn" (click)="openId.set('')"><app-nav-icon name="arrow-left" />Về danh sách</button></div>
      } @else if (canCreate && !form()) {
        <div class="toolbar">
          <button type="button" class="btn" (click)="start('THAO_DO')"><app-nav-icon name="plus" />Tháo dỡ</button>
          <button type="button" class="btn btn-primary" (click)="start('LAP_RAP')"><app-nav-icon name="plus" />Lắp ráp</button>
        </div>
      }
    </div>

    @if (form(); as f) {
      <section class="card section-block" aria-labelledby="lr-form">
        <h2 id="lr-form" class="form-section-title">{{ f.kind === 'LAP_RAP' ? 'Lắp ráp hàng' : 'Tháo dỡ hàng' }}</h2>
        <div class="form-grid-3">
          <div class="field span-2">
            <span class="field-label">{{ f.kind === 'LAP_RAP' ? 'Hàng lắp xong' : 'Hàng cần tháo' }} <span class="required-mark">*</span></span>
            <app-product-picker [products]="products()" [stock]="f.kind === 'LAP_RAP' ? stockTo() : stockFrom()" [value]="f.productId" (valueChange)="pickProduct($event)"
              [invalid]="attempted() && !f.productId" [ariaLabel]="f.kind === 'LAP_RAP' ? 'Hàng lắp xong' : 'Hàng cần tháo'" />
          </div>
          <div class="field">
            <label for="lr-qty">Số lượng{{ unit(f.productId) ? ' (' + unit(f.productId) + ')' : '' }} <span class="required-mark">*</span></label>
            <input id="lr-qty" type="number" min="0" step="any" class="num" [ngModel]="f.quantity" (ngModelChange)="setQuantity($event)" />
          </div>
          <div class="field">
            <label for="lr-date">Ngày <span class="required-mark">*</span></label>
            <input id="lr-date" appDate [max]="today" [ngModel]="f.date" (ngModelChange)="patch({ date: $event })" />
          </div>
          <div class="field">
            <label for="lr-from">{{ f.kind === 'LAP_RAP' ? 'Kho xuất bộ phận' : 'Kho xuất hàng' }} <span class="required-mark">*</span></label>
            <select id="lr-from" [ngModel]="f.fromWarehouseId" (ngModelChange)="setFrom($event)">
              <option value="">— Chọn kho —</option>
              @for (w of data.warehouses() | pickable: f.fromWarehouseId; track w.id) { <option [value]="w.id">{{ w.name }}</option> }
            </select>
          </div>
          <div class="field">
            <label for="lr-to">{{ f.kind === 'LAP_RAP' ? 'Kho nhập hàng lắp xong' : 'Kho nhập bộ phận' }} <span class="required-mark">*</span></label>
            <select id="lr-to" [ngModel]="f.toWarehouseId" (ngModelChange)="patch({ toWarehouseId: $event })">
              <option value="">— Chọn kho —</option>
              @for (w of data.warehouses() | pickable: f.toWarehouseId; track w.id) { <option [value]="w.id">{{ w.name }}</option> }
            </select>
          </div>
        </div>

        <h3 class="form-section-title">{{ f.kind === 'LAP_RAP' ? 'Bộ phận xuất ra' : 'Bộ phận thu được' }}</h3>
        <div class="rp-surface book-wrap">
          <table class="line-table book-table">
            <thead><tr>
              <th scope="col">Bộ phận</th><th scope="col">ĐVT</th>@if (f.kind === 'LAP_RAP') { <th scope="col" class="r">Tồn tại kho</th> }<th scope="col" class="r">Số lượng</th>
              @if (f.kind === 'THAO_DO') { <th scope="col" class="r">Tỷ lệ giá trị (%)</th> }<th scope="col" aria-label="Xoá dòng"></th>
            </tr></thead>
            <tbody>
              @for (l of f.lines; track $index; let i = $index) {
                <tr>
                  <td class="part-cell"><app-product-picker [products]="products()" [stock]="f.kind === 'LAP_RAP' ? stockFrom() : stockTo()" [value]="l.productId" (valueChange)="setLine(i, { productId: $event })" [ariaLabel]="'Bộ phận dòng ' + (i + 1)" /></td>
                  <td>{{ unit(l.productId) }}</td>
                  @if (f.kind === 'LAP_RAP') { <td class="r num" [class.text-warning]="short(l)">{{ l.productId && f.fromWarehouseId ? qty(stockFrom().get(l.productId) ?? 0) : '' }}</td> }
                  <td class="r"><input type="number" min="0" step="any" class="num qty-input" [ngModel]="l.quantity" (ngModelChange)="setLine(i, { quantity: $event })" [attr.aria-label]="'Số lượng dòng ' + (i + 1)" /></td>
                  @if (f.kind === 'THAO_DO') { <td class="r"><input type="number" min="0" max="100" step="any" class="num qty-input" placeholder="Tự chia" [ngModel]="l.percent" (ngModelChange)="setLine(i, { percent: $event })" [attr.aria-label]="'Tỷ lệ giá trị dòng ' + (i + 1)" /></td> }
                  <td class="r"><button type="button" class="icon-action" (click)="removeLine(i)" [attr.aria-label]="'Xoá dòng ' + (i + 1)"><app-nav-icon name="trash" /></button></td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <div class="toolbar">
          <button type="button" class="btn" (click)="addLine()"><app-nav-icon name="plus" />Thêm bộ phận</button>
          @if (hasBom()) { <button type="button" class="btn" (click)="fillBom()">Lấy theo định mức</button> }
        </div>
        <p class="hint">
          @if (f.kind === 'LAP_RAP') { Giá vốn hàng lắp xong bằng tổng giá vốn các bộ phận xuất ra. }
          @else { Giá vốn của hàng bị tháo chia cho các bộ phận theo tỷ lệ này. Để trống hết thì chia theo giá vốn hiện có của từng bộ phận. }
        </p>
        <div class="field">
          <label for="lr-note">Ghi chú</label>
          <input id="lr-note" type="text" maxlength="500" [ngModel]="f.note" (ngModelChange)="patch({ note: $event })" />
        </div>
      </section>

      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && issue()" role="status">{{ attempted() && issue() ? issue() : shortCount() ? shortCount() + ' bộ phận xuất vượt tồn' : 'Lập một phiếu xuất và một phiếu nhập kho' }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="form.set(null)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="save()"><app-nav-icon name="check" />{{ f.kind === 'LAP_RAP' ? 'Lưu lắp ráp' : 'Lưu tháo dỡ' }}</button>
        </div>
      </div>
    } @else if (current(); as a) {
      <dl class="list-totals">
        <div><dt>{{ a.kind === 'LAP_RAP' ? 'Hàng lắp xong' : 'Hàng đã tháo' }}</dt><dd>{{ a.productCode }} {{ a.productName }}</dd></div>
        <div><dt>Số lượng</dt><dd class="num">{{ qty(a.quantity) }} {{ a.unit }}</dd></div>
        <div><dt>Phiếu xuất kho</dt><dd>@if (a.issueId) { <a class="code-link num" [routerLink]="['/kho/phieu', a.issueId]">{{ a.issueCode }}</a> } · {{ a.fromWarehouse }}</dd></div>
        <div><dt>Phiếu nhập kho</dt><dd>@if (a.receiptId) { <a class="code-link num" [routerLink]="['/kho/phieu', a.receiptId]">{{ a.receiptCode }}</a> } · {{ a.toWarehouse }}</dd></div>
        @if (prices) { <div><dt>Giá trị</dt><dd class="num">{{ money(a.value ?? 0) }}</dd></div> }
      </dl>
      @if (a.isCancelled) { <p class="form-note text-danger">Đã huỷ{{ a.cancelReason ? ': ' + a.cancelReason : '' }}.</p> }
      @if (a.note) { <p class="form-note">{{ a.note }}</p> }
      <div class="rp-surface book-wrap">
        <table class="book-table">
          <thead><tr><th scope="col">Bộ phận</th><th scope="col">ĐVT</th><th scope="col" class="r">Số lượng</th>@if (a.kind === 'THAO_DO') { <th scope="col" class="r">Tỷ lệ giá trị</th> }@if (prices) { <th scope="col" class="r">Đơn giá vốn</th><th scope="col" class="r">Thành tiền</th> }</tr></thead>
          <tbody>
            @for (l of a.lines; track l.productId) {
              <tr>
                <td><span class="code">{{ l.productCode }}</span> {{ l.productName }}</td><td>{{ l.unit }}</td><td class="r num">{{ qty(l.quantity) }}</td>
                @if (a.kind === 'THAO_DO') { <td class="r num">{{ (l.percent ?? 0).toLocaleString('vi-VN', { maximumFractionDigits: 2 }) }}%</td> }
                @if (prices) { <td class="r num">{{ money(l.unitCost ?? 0) }}</td><td class="r num">{{ money(l.quantity * (l.unitCost ?? 0)) }}</td> }
              </tr>
            }
          </tbody>
        </table>
      </div>
    } @else {
      <div class="filters-bar">
        <div class="segmented" role="group" aria-label="Loại phiếu">
          <button type="button" [attr.aria-pressed]="kind() === ''" (click)="kind.set('')">Tất cả</button>
          <button type="button" [attr.aria-pressed]="kind() === 'LAP_RAP'" (click)="kind.set('LAP_RAP')">Lắp ráp</button>
          <button type="button" [attr.aria-pressed]="kind() === 'THAO_DO'" (click)="kind.set('THAO_DO')">Tháo dỡ</button>
        </div>
        <button type="button" class="filter-toggle" [attr.aria-pressed]="showCancelled()" (click)="showCancelled.set(!showCancelled())">Hiện phiếu đã huỷ</button>
      </div>
      <app-data-table [columns]="columns" [rows]="visible()" [actions]="rowActions()" emptyTitle="Chưa có phiếu lắp ráp, tháo dỡ"
        [emptyHint]="rows().length ? 'Không có phiếu nào khớp bộ lọc.' : 'Bấm Lắp ráp để ghép bộ phận thành một mặt hàng. Hàng cần theo dõi công đoạn, nhân công thì dùng Lệnh sản xuất.'" />
    }

    <ng-template #rowActionsTpl let-a>
      <span class="row-actions">
        <button type="button" class="btn row-act-btn" (click)="openId.set(a.id)">Xem</button>
        @if (canCancel && !a.isCancelled) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="cancel(a)">Huỷ</button> }
      </span>
    </ng-template>
  `,
  styles: [`.qty-input { width: 7rem; text-align: right; } .part-cell { min-width: 16rem; }`],
})
export class AssembliesComponent {
  private readonly svc = inject(AssemblyService);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  readonly data = inject(DataStore);
  readonly kindText = KIND;
  readonly money = (n: number) => formatVnd(Math.round(n));
  readonly qty = formatQty;
  readonly day = formatDay;
  readonly today = isoDay(new Date());
  readonly prices = seesPurchasePrices((c) => this.auth.can(c));
  readonly canCreate = this.auth.can('stock.import') && this.auth.can('stock.export');
  readonly canCancel = this.auth.can('stock.cancel');
  private readonly rowActionsRef = viewChild<TemplateRef<{ $implicit: AssemblyView }>>('rowActionsTpl');
  readonly rowActions = computed(() => this.rowActionsRef());

  readonly columns: DataTableColumn<AssemblyView>[] = [
    { key: 'code', label: 'Số phiếu', copy: true },
    { key: 'date', label: 'Ngày', format: (a) => formatDay(a.date), mono: true },
    { key: 'kind', label: 'Loại', format: (a) => KIND[a.kind], filter: 'select' },
    { key: 'product', label: 'Hàng', format: (a) => `${a.productCode} ${a.productName}` },
    { key: 'quantity', label: 'Số lượng', align: 'right', format: (a) => `${formatQty(a.quantity)} ${a.unit}`, filterValue: (a) => a.quantity },
    { key: 'parts', label: 'Bộ phận', align: 'right', format: (a) => String(a.lines.length) },
    { key: 'warehouses', label: 'Kho', format: (a) => (a.fromWarehouseId === a.toWarehouseId ? a.fromWarehouse : `${a.fromWarehouse} → ${a.toWarehouse}`) },
    ...(this.prices ? [{ key: 'value', label: 'Giá trị', align: 'right' as const, format: (a: AssemblyView) => formatVnd(Math.round(a.value ?? 0)) }] : []),
    { key: 'status', label: 'Trạng thái', format: (a) => (a.isCancelled ? 'Đã huỷ' : 'Đã lập'), badge: (a) => (a.isCancelled ? 'badge-muted' : 'badge-success') },
  ];

  readonly rows = signal<AssemblyView[]>([]);
  readonly kind = signal<AssemblyKind | ''>('');
  readonly showCancelled = signal(false);
  readonly visible = computed(() => this.rows().filter((a) => (this.showCancelled() || !a.isCancelled) && (!this.kind() || a.kind === this.kind())));
  readonly openId = signal('');
  readonly current = computed(() => this.rows().find((a) => a.id === this.openId()));

  readonly form = signal<AssemblyDraft | null>(null);
  readonly attempted = signal(false);
  readonly busy = signal(false);
  readonly issue = computed(() => (this.form() ? assemblyIssue(this.form()!, this.today) : ''));
  readonly products = computed(() => this.data.products().filter((p) => p.type !== 'DICH_VU' && p.isActive).sort((a, b) => a.name.localeCompare(b.name, 'vi')));
  private readonly stockIn = (warehouseId: string | undefined) => {
    const m = new Map<string, number>();
    for (const s of this.data.stockLevels()) if (!warehouseId || s.warehouseId === warehouseId) m.set(s.productId, (m.get(s.productId) ?? 0) + s.quantity);
    return m;
  };
  readonly stockFrom = computed(() => this.stockIn(this.form()?.fromWarehouseId));
  readonly stockTo = computed(() => this.stockIn(this.form()?.toWarehouseId));
  readonly hasBom = computed(() => this.data.bomLines().some((b) => b.finishedProductId === this.form()?.productId));
  readonly short = (l: PartRow) => this.form()?.kind === 'LAP_RAP' && !!this.form()?.fromWarehouseId && !!l.productId && (l.quantity ?? 0) > (this.stockFrom().get(l.productId) ?? 0);
  readonly shortCount = computed(() => (this.form()?.lines ?? []).filter(this.short).length);

  constructor() { void this.load(); }

  async load() {
    try { this.rows.set(await this.svc.list()); } catch (e) { this.toast.error(errorText(e)); }
  }

  unit(id: string): string { return this.data.products().find((p) => p.id === id)?.baseUnit ?? ''; }

  start(kind: AssemblyKind) {
    this.attempted.set(false);
    this.form.set({ kind, date: this.today, productId: '', quantity: 1, fromWarehouseId: '', toWarehouseId: '', note: '', lines: [blankPart()] });
  }

  patch(p: Partial<AssemblyDraft>) { this.form.update((f) => f && { ...f, ...p }); }

  /** Chọn hàng: bảng bộ phận còn trống thì điền luôn theo định mức. */
  pickProduct(productId: string) {
    this.patch({ productId });
    const kho = this.data.products().find((p) => p.id === productId)?.defaultWarehouseId;
    if (kho && !this.form()!.fromWarehouseId) this.setFrom(kho);
    if (this.form()!.lines.every((l) => !l.productId)) this.fillBom();
  }

  /** Kho nhập chưa chọn thì lấy theo kho xuất, như phần lớn trường hợp. */
  setFrom(fromWarehouseId: string) { this.patch({ fromWarehouseId, ...(this.form()!.toWarehouseId ? {} : { toWarehouseId: fromWarehouseId }) }); }

  setQuantity(quantity: number | null) {
    const f = this.form()!, before = partsOfBom(this.data.bomLines(), f.productId, f.quantity ?? 0);
    this.patch({ quantity });
    // Bộ phận đang đúng theo định mức thì đổi theo số lượng; đã sửa tay thì giữ nguyên.
    if (before.length && before.length === f.lines.length && before.every((b, i) => b.productId === f.lines[i].productId && b.quantity === f.lines[i].quantity)) this.fillBom();
  }

  fillBom() {
    const f = this.form()!, parts = partsOfBom(this.data.bomLines(), f.productId, f.quantity ?? 1);
    if (parts.length) this.patch({ lines: parts });
  }

  setLine(i: number, p: Partial<PartRow>) { this.patch({ lines: this.form()!.lines.map((l, x) => (x === i ? { ...l, ...p } : l)) }); }
  addLine() { this.patch({ lines: [...this.form()!.lines, blankPart()] }); }
  removeLine(i: number) {
    const lines = this.form()!.lines.filter((_, x) => x !== i);
    this.patch({ lines: lines.length ? lines : [blankPart()] });
  }

  async save() {
    const f = this.form();
    this.attempted.set(true);
    if (!f || this.issue() || this.busy()) return;
    this.busy.set(true);
    try {
      const a = await this.svc.create(assemblyInput(f));
      this.form.set(null);
      this.toast.success(`Đã lập ${a.code}: phiếu xuất ${a.issueCode}, phiếu nhập ${a.receiptCode}.`);
      await this.load();
      this.openId.set(a.id);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async cancel(a: AssemblyView) {
    const ok = await this.dialogs.form({
      title: `Huỷ ${a.code}?`, message: `${a.productCode} và các bộ phận trở lại tồn kho như trước, hai phiếu kho ${a.issueCode} và ${a.receiptCode} huỷ theo.`,
      confirmLabel: 'Huỷ phiếu', cancelLabel: 'Không huỷ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }], run: (v) => this.svc.cancel(a.id, v['reason'] || undefined),
    });
    if (!ok) return;
    this.toast.success(`Đã huỷ ${a.code}.`);
    await this.load();
  }
}
