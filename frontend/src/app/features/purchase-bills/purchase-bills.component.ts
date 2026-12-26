/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService, errorText } from '../../core/api/api.service';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { AllocationBasis, PurchaseBillInput, PurchaseBillView } from '../../core/models/books-vat.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { foldVi, formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { formatDay, isoDay } from '../../shared/period';
import { SearchOption, SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { QuickSupplierDialogComponent } from '../../shared/quick-create/quick-supplier-dialog.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { newestFirst } from '../../shared/column-sort';
import { ToastService } from '../../core/services/toast.service';
import { CURRENCIES } from '../sales-orders/sales-order.rules';
import { ImportDeclarationsComponent } from './import-declarations.component';

/** TK dùng được trên hoá đơn không qua kho (khớp BILL_ACCOUNTS ở server): hàng tồn kho đi qua phiếu nhập kho. */
const GIA_NHAP = 'GIA_NHAP';
const EXPENSE_ACCOUNTS = [
  { code: '642', label: '642 — Chi phí quản lý kinh doanh' },
  { code: '641', label: '641 — Chi phí bán hàng' },
  { code: '635', label: '635 — Chi phí tài chính' },
  { code: '811', label: '811 — Chi phí khác' },
  { code: '242', label: '242 — Chi phí trả trước' },
  { code: '211', label: '211 — Tài sản cố định' },
  { code: '2411', label: '2411 — Mua sắm TSCĐ' },
  { code: '2412', label: '2412 — Xây dựng cơ bản' },
  { code: '2413', label: '2413 — Sửa chữa lớn TSCĐ' },
  // Không phải TK: chi phí mua hàng (vận chuyển, bốc xếp…) chia vào giá nhập hàng đã nhận của một đơn nhập.
  { code: GIA_NHAP, label: 'Chi phí mua hàng — phân bổ vào giá nhập' },
];
const VAT_RATES = [0, 5, 8, 10];

interface Row { accountCode: string; description: string; amount: number | null; vatRate: number }
const blankRow = (): Row => ({ accountCode: '642', description: '', amount: null, vatRate: 10 });

/**
 * /hoa-don-mua — hoá đơn mua hàng / dịch vụ KHÔNG qua kho (điện, nước, vận chuyển, thuê ngoài…): ghi nhận chi phí và thuế GTGT
 * đầu vào, tạo công nợ phải trả nhà cung cấp (trả bằng phiếu chi như lần nhận hàng).
 */
@Component({
  selector: 'app-purchase-bills',
  standalone: true,
  imports: [DateInputDirective, FormsModule, NavIconComponent, DataTableComponent, SearchSelectComponent, QuickSupplierDialogComponent, MoneyInputDirective, ImportDeclarationsComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Hoá đơn mua hàng, dịch vụ</h1>
        <p class="subtitle">{{ tab() === 'bill' ? 'Khoản mua không nhập kho (điện, nước, vận chuyển, thuê ngoài…): ghi chi phí, thuế GTGT đầu vào và công nợ phải trả nhà cung cấp.' : 'Thuế của hàng nhập khẩu: thuế nhập khẩu, tiêu thụ đặc biệt, bảo vệ môi trường cộng vào giá nhập; thuế GTGT được khấu trừ khi đã nộp.' }}</p>
      </div>
      @if (canCreate() && !creating() && !imports()?.creating()) {
        <div class="toolbar">
          @if (tab() === 'bill') {
            <button type="button" class="btn btn-primary" (click)="startCreate()"><app-nav-icon name="plus" />Lập hoá đơn mua</button>
          } @else {
            <button type="button" class="btn btn-primary" (click)="imports()?.start()"><app-nav-icon name="plus" />Lập tờ khai nhập khẩu</button>
          }
        </div>
      }
    </div>

    @if (!creating() && !imports()?.creating()) {
      <div class="filters-bar">
        <div class="segmented" role="group" aria-label="Loại chứng từ">
          <button type="button" [attr.aria-pressed]="tab() === 'bill'" (click)="tab.set('bill')">Hoá đơn</button>
          <button type="button" [attr.aria-pressed]="tab() === 'import'" (click)="tab.set('import')">Tờ khai nhập khẩu</button>
        </div>
      </div>
    }

    @if (tab() === 'import') {
      <app-import-declarations [rows]="declarations()" [orders]="orderOptions()" (changed)="load()" />
    } @else if (creating()) {
      <section class="card section-block" aria-labelledby="hm-new">
        <h2 id="hm-new" class="form-section-title">Hoá đơn mua mới</h2>
        <div class="form-grid-3">
          <div class="field span-2">
            <label for="hm-supplier">Nhà cung cấp <span class="required-mark">*</span></label>
            <app-search-select inputId="hm-supplier" ariaLabel="Nhà cung cấp" [options]="supplierOptions()" [(value)]="supplierId" placeholder="Chọn nhà cung cấp…"
              [createLabel]="qs.label()" (create)="qs.open($event)" />
            <app-quick-supplier-dialog #qs (created)="supplierId.set($event.id)" />
          </div>
          <div class="field">
            <label for="hm-date">Ngày hạch toán <span class="required-mark">*</span></label>
            <input id="hm-date" appDate [max]="today" [ngModel]="date()" (ngModelChange)="date.set($event)" />
          </div>
          <div class="field">
            <label for="hm-series">Ký hiệu hoá đơn</label>
            <input id="hm-series" type="text" class="num" maxlength="20" placeholder="C26TAA" [ngModel]="series()" (ngModelChange)="series.set($event)" />
          </div>
          <div class="field">
            <label for="hm-no">Số hoá đơn</label>
            <input id="hm-no" type="text" class="num" maxlength="30" [ngModel]="invoiceNo()" (ngModelChange)="invoiceNo.set($event)" />
          </div>
          <div class="field">
            <label for="hm-idate">Ngày hoá đơn</label>
            <input id="hm-idate" appDate [max]="today" [ngModel]="invoiceDate()" (ngModelChange)="invoiceDate.set($event)" />
          </div>
          <div class="field">
            <label for="hm-currency">Loại tiền</label>
            <select id="hm-currency" [ngModel]="currency()" (ngModelChange)="setCurrency($event)">@for (c of currencies; track c) { <option [value]="c">{{ c }}</option> }</select>
          </div>
          @if (foreign()) {
            <div class="field span-2">
              <label for="hm-fxrate">Tỷ giá {{ currency() }} <span class="required-mark">*</span></label>
              <input id="hm-fxrate" type="number" min="0" step="any" class="num" [ngModel]="rate()" (ngModelChange)="rate.set($event)" />
              <span class="hint">Công nợ và chi phí ghi bằng VND theo tỷ giá này. Trả bằng quỹ {{ currency() }} ở Kế toán › Ngoại tệ.</span>
            </div>
          }
          <div class="field span-3">
            <label for="hm-desc">Diễn giải</label>
            <input id="hm-desc" type="text" maxlength="300" placeholder="VD: Tiền điện tháng 11" [ngModel]="description()" (ngModelChange)="description.set($event)" />
          </div>
        </div>

        <div class="rp-surface book-wrap">
          <table class="line-table book-table">
            <thead><tr>
              <th scope="col">Tài khoản hạch toán</th><th scope="col">Nội dung</th>
              <th scope="col" class="r">Thành tiền {{ foreign() ? currency() + ' ' : '' }}(chưa thuế)</th>@if (foreign()) { <th scope="col" class="r">Quy đổi VND</th> }<th scope="col" class="r">Thuế suất</th><th scope="col" class="r">Tiền thuế</th>
              <th scope="col"><span class="visually-hidden">Xoá dòng</span></th>
            </tr></thead>
            <tbody>
              @for (r of rows(); track $index; let i = $index) {
                <tr>
                  <td>
                    <select class="account-cell" [ngModel]="r.accountCode" (ngModelChange)="patch(i, { accountCode: $event })" [attr.aria-label]="'Tài khoản dòng ' + (i + 1)">
                      @for (a of accounts; track a.code) { <option [value]="a.code">{{ a.label }}</option> }
                    </select>
                  </td>
                  <td><input type="text" maxlength="200" [ngModel]="r.description" (ngModelChange)="patch(i, { description: $event })" [attr.aria-label]="'Nội dung dòng ' + (i + 1)" /></td>
                  <td class="r">
                    @if (foreign()) { <input type="number" min="0" step="0.01" class="num money-cell" placeholder="0" [ngModel]="r.amount" (ngModelChange)="patch(i, { amount: $event })" [attr.aria-label]="'Thành tiền dòng ' + (i + 1)" /> }
                    @else { <input type="text" appMoney class="num money-cell" placeholder="0" [ngModel]="r.amount" (ngModelChange)="patch(i, { amount: $event })" [attr.aria-label]="'Thành tiền dòng ' + (i + 1)" /> }
                  </td>
                  @if (foreign()) { <td class="r num">{{ money(vnd(r)) }}</td> }
                  <td class="r">
                    <select [ngModel]="r.vatRate" (ngModelChange)="patch(i, { vatRate: +$event })" [attr.aria-label]="'Thuế suất dòng ' + (i + 1)">
                      @for (v of vatRates; track v) { <option [ngValue]="v">{{ v }}%</option> }
                    </select>
                  </td>
                  <td class="r num">{{ money(lineVat(r)) }}</td>
                  <td>@if (rows().length > 1) { <button type="button" class="icon-action" (click)="removeRow(i)" [attr.aria-label]="'Xoá dòng ' + (i + 1)" title="Xoá dòng"><app-nav-icon name="trash" /></button> }</td>
                </tr>
              }
            </tbody>
            <tfoot>
              <tr><td [attr.colspan]="foreign() ? 3 : 2">Cộng</td><td class="r num">{{ money(totals().taxable) }}</td><td></td><td class="r num">{{ money(totals().vat) }}</td><td></td></tr>
              <tr><td [attr.colspan]="foreign() ? 3 : 2">Tổng thanh toán (công nợ phải trả)</td><td class="r num" colspan="3">{{ money(totals().total) }}</td><td></td></tr>
            </tfoot>
          </table>
        </div>
        <div class="toolbar hm-add"><button type="button" class="btn" (click)="addRow()"><app-nav-icon name="plus" />Thêm dòng</button></div>

        @if (hasLanded()) {
          <div class="form-grid-3 hm-landed">
            <div class="field span-2">
              <label for="hm-order">Đơn nhập hàng nhận chi phí <span class="required-mark">*</span></label>
              <app-search-select inputId="hm-order" ariaLabel="Đơn nhập hàng" [options]="orderOptions()" [(value)]="purchaseOrderId" placeholder="Chọn đơn nhập đã nhận hàng…" />
              <span class="hint">Chi phí chưa thuế của các dòng "phân bổ vào giá nhập" chia cho hàng đã nhận của đơn (trừ phần đã trả NCC): phần hàng còn trong kho tăng giá bình quân, phần hàng đã bán tính vào giá vốn (TK 632).</span>
            </div>
            <div class="field">
              <span class="field-label" id="hm-basis-label">Phân bổ theo</span>
              <div class="segmented" role="group" aria-labelledby="hm-basis-label">
                <button type="button" [attr.aria-pressed]="basis() === 'GIA_TRI'" (click)="basis.set('GIA_TRI')">Giá trị hàng</button>
                <button type="button" [attr.aria-pressed]="basis() === 'SO_LUONG'" (click)="basis.set('SO_LUONG')">Số lượng hàng</button>
              </div>
            </div>
          </div>
        }

      </section>

      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && issue()" role="status">{{ attempted() && issue() ? issue() : 'Điền thông tin rồi bấm Lưu' }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="creating.set(false)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="save()"><app-nav-icon name="check" />Lưu hoá đơn</button>
        </div>
      </div>
    } @else {
    <div class="filters-bar">
      <input type="search" class="filter-search" placeholder="Tìm số chứng từ, NCC, số hoá đơn…" aria-label="Tìm hoá đơn mua" [value]="search()" (input)="search.set($any($event.target).value)" />
      <button type="button" class="filter-toggle" [attr.aria-pressed]="noInvoiceOnly()" (click)="noInvoiceOnly.set(!noInvoiceOnly())">Chỉ chưa có hoá đơn NCC</button>
      <button type="button" class="filter-toggle" [attr.aria-pressed]="showCancelled()" (click)="showCancelled.set(!showCancelled())">Hiện hoá đơn đã huỷ</button>
    </div>

    @if (live().length) {
      <dl class="list-totals">
        <div><dt>Hoá đơn</dt><dd class="num">{{ live().length }}</dd></div>
        <div><dt>Thuế GTGT đầu vào</dt><dd class="num">{{ money(liveVat()) }}</dd></div>
        <div><dt>Tổng công nợ phát sinh</dt><dd class="num">{{ money(liveTotal()) }}</dd></div>
      </dl>
    }

    <app-data-table
      [columns]="columns" [rows]="visible()" [actions]="rowActions()" emptyTitle="Chưa có hoá đơn mua hàng, dịch vụ"
      [emptyHint]="bills().length ? 'Không có hoá đơn nào khớp bộ lọc.' : 'Lập hoá đơn cho điện, nước, vận chuyển, thuê ngoài… để ghi chi phí và thuế đầu vào.'" />
    }

    <ng-template #rowActionsTpl let-b>
      @if (!b.isCancelled && canCancel()) {
        <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="askCancel(b)">Huỷ</button>
      }
    </ng-template>
  `,
  styles: [`.money-cell { width: 8.5rem; text-align: right; } .account-cell { min-width: 12rem; width: 100%; } .hm-add { margin-top: var(--space-xs); } .hm-landed { margin-top: var(--space-sm); }`],
})
export class PurchaseBillsComponent {
  protected readonly toast = inject(ToastService);
  private readonly dialogs = inject(ConfirmService);
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly store = inject(DataStore);
  readonly money = formatVnd;
  readonly accounts = EXPENSE_ACCOUNTS;
  readonly vatRates = VAT_RATES;
  readonly today = isoDay(new Date());
  private readonly rowActionsRef = viewChild<TemplateRef<{ $implicit: PurchaseBillView }>>('rowActionsTpl');
  readonly rowActions = computed(() => this.rowActionsRef());

  readonly columns: DataTableColumn<PurchaseBillView>[] = [
    { key: 'code', label: 'Số chứng từ', copy: true },
    { key: 'date', label: 'Ngày', format: (b) => formatDay(b.date), mono: true },
    { key: 'supplier', label: 'Nhà cung cấp', format: (b) => `${b.supplierCode} — ${b.supplierName}` },
    { key: 'invoice', label: 'Hoá đơn NCC', format: (b) => (b.invoiceNo ? `${b.invoiceSeries ?? ''} ${b.invoiceNo}`.trim() : 'Chưa có hoá đơn'), mono: true },
    { key: 'description', label: 'Diễn giải', format: (b) => b.description ?? '' },
    { key: 'order', label: 'Phân bổ vào đơn nhập', format: (b) => (b.purchaseOrderCode ? `${b.purchaseOrderCode} · theo ${b.allocationBasis === 'SO_LUONG' ? 'số lượng' : 'giá trị'}` : ''), mono: true },
    { key: 'taxable', label: 'Chưa thuế', align: 'right', format: (b) => formatVnd(b.taxable) },
    { key: 'vat', label: 'Thuế GTGT', align: 'right', format: (b) => formatVnd(b.vat) },
    { key: 'total', label: 'Tổng cộng', align: 'right', format: (b) => formatVnd(b.total) },
    { key: 'currency', label: 'Ngoại tệ', format: (b) => (b.currency ? `${b.currency}, tỷ giá ${b.exchangeRate!.toLocaleString('vi-VN')}` : ''), mono: true },
    { key: 'status', label: 'Trạng thái', format: (b) => (b.isCancelled ? 'Đã huỷ' : 'Đã ghi'), badge: (b) => (b.isCancelled ? 'badge-muted' : 'badge-success') },
  ];

  readonly tab = signal<'bill' | 'import'>('bill');
  readonly imports = viewChild(ImportDeclarationsComponent);
  private readonly all = signal<PurchaseBillView[]>([]);
  readonly bills = computed(() => this.all().filter((b) => !b.isImport));
  readonly declarations = computed(() => this.all().filter((b) => b.isImport));
  readonly busy = signal(false);
  readonly creating = signal(false);
  readonly attempted = signal(false);
  readonly search = signal('');
  readonly noInvoiceOnly = signal(false);
  readonly showCancelled = signal(false);
  readonly canCreate = computed(() => this.auth.can('purchase.create'));
  readonly canCancel = computed(() => this.auth.can('purchase.cancel'));
  readonly supplierOptions = computed<SearchOption[]>(() =>
    this.store.suppliers().filter((s) => s.isActive !== false).sort((a, b) => a.code.localeCompare(b.code, 'vi', { numeric: true }))
      .map((s) => ({ value: s.id, code: s.code, label: s.name, search: s.taxCode ?? undefined })),
  );

  readonly live = computed(() => this.bills().filter((b) => !b.isCancelled));
  readonly liveVat = computed(() => this.live().reduce((s, b) => s + b.vat, 0));
  readonly liveTotal = computed(() => this.live().reduce((s, b) => s + b.total, 0));
  readonly visible = computed(() => {
    const q = foldVi(this.search().trim());
    return this.bills().filter((b) =>
      (this.showCancelled() || !b.isCancelled)
      && (!this.noInvoiceOnly() || !b.invoiceNo)
      && (!q || foldVi(`${b.code} ${b.supplierCode} ${b.supplierName} ${b.invoiceSeries ?? ''} ${b.invoiceNo ?? ''} ${b.description ?? ''}`).includes(q)));
  });

  readonly supplierId = signal('');
  readonly date = signal(isoDay(new Date()));
  readonly series = signal('');
  readonly invoiceNo = signal('');
  readonly invoiceDate = signal('');
  readonly description = signal('');
  readonly rows = signal<Row[]>([blankRow()]);
  readonly purchaseOrderId = signal('');
  readonly basis = signal<AllocationBasis>('GIA_TRI');
  readonly hasLanded = computed(() => this.rows().some((r) => r.accountCode === GIA_NHAP));
  /** Đơn nhập đã nhận hàng, mới nhất trước. */
  readonly orderOptions = computed<SearchOption[]>(() => {
    const suppliers = new Map(this.store.suppliers().map((s) => [s.id, s.name]));
    return this.store.purchaseOrders()
      .filter((o) => o.status !== 'HUY' && o.lines.some((l) => (l.receivedQuantity ?? 0) > 0))
      .sort((a, b) => b.code.localeCompare(a.code))
      .map((o) => ({ value: o.id, code: o.code, label: suppliers.get(o.supplierId) ?? '—' }));
  });

  readonly currencies = CURRENCIES;
  readonly currency = signal<string>('VND');
  readonly rate = signal<number | null>(null);
  readonly foreign = computed(() => this.currency() !== 'VND');
  /** Thành tiền một dòng bằng VND. */
  readonly vnd = (r: Row) => Math.round((r.amount ?? 0) * (this.foreign() ? (this.rate() ?? 0) : 1));
  readonly lineVat = (r: Row) => Math.round((this.vnd(r) * r.vatRate) / 100);
  readonly totals = computed(() => {
    const taxable = this.rows().reduce((s, r) => s + this.vnd(r), 0);
    const vat = this.rows().reduce((s, r) => s + this.lineVat(r), 0);
    return { taxable, vat, total: taxable + vat };
  });
  readonly issue = computed(() => {
    if (!this.supplierId()) return 'Chọn nhà cung cấp.';
    if (!this.date()) return 'Chọn ngày hạch toán.';
    if (this.date() > isoDay(new Date())) return 'Ngày hạch toán không được sau hôm nay.';
    if ((this.series().trim() || this.invoiceDate()) && !this.invoiceNo().trim()) return 'Nhập số hoá đơn NCC (hoặc xoá ký hiệu và ngày hoá đơn).';
    if (this.invoiceDate() && this.invoiceDate() > isoDay(new Date())) return 'Ngày hoá đơn không được sau hôm nay.';
    if (this.foreign() && !((this.rate() ?? 0) > 0)) return `Nhập tỷ giá ${this.currency()}.`;
    if (this.hasLanded() && !this.purchaseOrderId()) return 'Chọn đơn nhập hàng nhận chi phí mua hàng.';
    const bad = this.rows().findIndex((r) => !r.description.trim() || !(r.amount && r.amount > 0));
    if (bad >= 0) return `Dòng ${bad + 1}: nhập nội dung và thành tiền lớn hơn 0.`;
    return '';
  });

  constructor() { this.load(); }

  async load() {
    try {
      this.all.set((await this.api.get<PurchaseBillView[]>('/purchase-bills')).sort(newestFirst));
    } catch (e) {
      this.toast.error(errorText(e));
    }
  }

  startCreate() {
    this.supplierId.set(''); this.date.set(isoDay(new Date())); this.series.set(''); this.invoiceNo.set(''); this.invoiceDate.set(''); this.description.set('');
    this.rows.set([blankRow()]);
    this.purchaseOrderId.set('');
    this.basis.set('GIA_TRI');
    this.currency.set('VND'); this.rate.set(null);
    this.attempted.set(false);
    this.creating.set(true);
  }

  /** Đổi loại tiền thì số đã gõ là của loại tiền cũ: bỏ đi để nhập lại. */
  setCurrency(c: string) {
    if (c === this.currency()) return;
    this.currency.set(c);
    this.rate.set(null);
    this.rows.update((rs) => rs.map((r) => ({ ...r, amount: null })));
  }

  patch(i: number, change: Partial<Row>) {
    this.rows.update((rs) => rs.map((r, j) => (j === i ? { ...r, ...change } : r)));
  }

  addRow() { this.rows.update((rs) => [...rs, blankRow()]); }
  removeRow(i: number) { this.rows.update((rs) => rs.filter((_, j) => j !== i)); }

  async save() {
    this.attempted.set(true);
    if (this.issue() || this.busy()) return;
    const body: PurchaseBillInput = {
      supplierId: this.supplierId(), date: this.date(), description: this.description().trim() || undefined,
      invoiceSeries: this.series().trim() || undefined, invoiceNo: this.invoiceNo().trim() || undefined, invoiceDate: this.invoiceDate() || undefined,
      lines: this.rows().map((r) => ({ accountCode: r.accountCode, description: r.description.trim(), amount: this.foreign() ? r.amount! : Math.round(r.amount ?? 0), vatRate: r.vatRate })),
      ...(this.foreign() ? { currency: this.currency(), exchangeRate: this.rate()! } : {}),
      ...(this.hasLanded() ? { purchaseOrderId: this.purchaseOrderId(), allocationBasis: this.basis() } : {}),
    };
    this.busy.set(true);
    try {
      const b = await this.api.post<PurchaseBillView>('/purchase-bills', body);
      this.creating.set(false);
      const landed = b.purchaseOrderCode ? ` Chi phí mua hàng đã phân bổ vào giá nhập của đơn ${b.purchaseOrderCode}.` : '';
      this.toast.success(`Đã ghi hoá đơn ${b.code}: ${formatVnd(b.total)} (thuế ${formatVnd(b.vat)}) — công nợ phải trả nhà cung cấp tăng.${landed}`);
      await this.load();
    } catch (e) {
      this.toast.error(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }

  async askCancel(b: PurchaseBillView) {
    const done = await this.dialogs.form({
      title: `Huỷ hoá đơn ${b.code}?`, message: 'Bút toán được đảo và công nợ phải trả nhà cung cấp tính lại.',
      confirmLabel: 'Huỷ hoá đơn', cancelLabel: 'Không huỷ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }],
      run: (v) => this.api.post<PurchaseBillView>(`/purchase-bills/${b.id}/cancel`, { reason: v['reason'] || undefined }),
    });
    if (!done) return;
    this.toast.success(`Đã huỷ hoá đơn ${b.code}; bút toán được đảo và công nợ phải trả tính lại${b.purchaseOrderCode ? `, giá bình quân hàng của đơn ${b.purchaseOrderCode} trả về như trước` : ''}.`);
    await this.load();
  }
}
