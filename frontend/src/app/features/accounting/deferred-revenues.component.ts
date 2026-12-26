/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { DeferredRevenueInput, DeferredRevenueView } from '../../core/models/finance.models';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { FinanceService } from '../../core/services/finance.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { MonthPickerComponent } from '../../shared/month-picker/month-picker.component';
import { formatDay, isoDay } from '../../shared/period';
import { SearchOption, SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { CashOpsService } from '../cash-ops/cash-ops.service';

const monthText = (p: string) => p.split('-').reverse().join('/');
const statusOf = (d: DeferredRevenueView) =>
  d.isCancelled ? { label: 'Đã huỷ', badge: 'badge-muted' }
    : d.status === 'KET_THUC' ? { label: `Kết thúc ${formatDay(d.ended!.date)}`, badge: 'badge-muted' }
      : d.status === 'HET_PHAN_BO' ? { label: 'Đã ghi nhận hết', badge: 'badge-muted' } : { label: 'Đang ghi nhận', badge: 'badge-success' };
interface Form { customerId: string; name: string; date: string; accountId: string; amount: number | null; vatRate: number; startPeriod: string; months: number | null; invoiceSeries: string; invoiceNo: string }

/** /ke-toan/doanh-thu-nhan-truoc — khách trả một lần cho nhiều tháng (TK 3387), mỗi tháng ghi nhận một phần vào doanh thu. */
@Component({
  selector: 'app-accounting-deferred-revenues',
  standalone: true,
  imports: [DataTableComponent, DateInputDirective, FormsModule, MoneyInputDirective, MonthPickerComponent, NavIconComponent, SearchSelectComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Doanh thu nhận trước</h1>
        <p class="subtitle">Khách trả một lần cho nhiều tháng (bảo trì, thuê, gói dịch vụ): tiền vào TK 3387, mỗi tháng ghi nhận một phần vào doanh thu.</p>
      </div>
      @if (canCreate && !form()) {
        <div class="toolbar"><button type="button" class="btn btn-primary" (click)="start()"><app-nav-icon name="plus" />Thêm khoản nhận trước</button></div>
      }
    </div>

    @if (form(); as f) {
      <section class="card section-block" aria-labelledby="dtn-form">
        <h2 id="dtn-form" class="form-section-title">Khoản nhận trước mới</h2>
        <div class="form-grid-3">
          <div class="field span-2"><label for="dtn-customer">Khách hàng <span class="required-mark">*</span></label>
            <app-search-select inputId="dtn-customer" ariaLabel="Khách hàng" [options]="customers()" [value]="f.customerId" (valueChange)="patch({ customerId: $event })" placeholder="Chọn khách hàng…" /></div>
          <div class="field"><label for="dtn-date">Ngày thu tiền <span class="required-mark">*</span></label><input id="dtn-date" appDate [max]="today" [ngModel]="f.date" (ngModelChange)="patch({ date: $event })" /></div>
          <div class="field span-2"><label for="dtn-name">Nội dung <span class="required-mark">*</span></label><input id="dtn-name" type="text" maxlength="200" placeholder="VD: Bảo trì máy 12 tháng" [ngModel]="f.name" (ngModelChange)="patch({ name: $event })" /></div>
          <div class="field"><label for="dtn-account">Tiền vào quỹ <span class="required-mark">*</span></label>
            <select id="dtn-account" [ngModel]="f.accountId" (ngModelChange)="patch({ accountId: $event })"><option value="">— Chọn —</option>@for (a of accounts(); track a.id) { <option [value]="a.id">{{ a.name }}</option> }</select></div>
          <div class="field"><label for="dtn-amount">Số tiền chưa thuế <span class="required-mark">*</span></label><input id="dtn-amount" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="f.amount" (ngModelChange)="patch({ amount: $event })" /></div>
          <div class="field"><label for="dtn-vat">Thuế suất</label><select id="dtn-vat" [ngModel]="f.vatRate" (ngModelChange)="patch({ vatRate: +$event })">@for (v of vatRates; track v) { <option [ngValue]="v">{{ v }}%</option> }</select>
            <span class="hint">Khách trả {{ money(paid()) }}</span></div>
          <div class="field"><label for="dtn-inv">Số hoá đơn</label><input id="dtn-inv" type="text" class="num" maxlength="20" [ngModel]="f.invoiceNo" (ngModelChange)="patch({ invoiceNo: $event })" /></div>
          <div class="field"><label for="dtn-start">Ghi nhận từ tháng <span class="required-mark">*</span></label><app-month-picker inputId="dtn-start" ariaLabel="Tháng ghi nhận đầu tiên" [value]="f.startPeriod" (valueChange)="patch({ startPeriod: $event })" /></div>
          <div class="field"><label for="dtn-months">Số tháng <span class="required-mark">*</span></label><input id="dtn-months" type="number" min="1" max="120" class="num" [ngModel]="f.months" (ngModelChange)="patch({ months: $event })" />
            <span class="hint">{{ perMonth() ? 'Mỗi tháng ' + money(perMonth()) : 'Từ 1 đến 120' }}</span></div>
          <div class="field"><label for="dtn-series">Ký hiệu hoá đơn</label><input id="dtn-series" type="text" class="num" maxlength="20" placeholder="1C26TAA" [ngModel]="f.invoiceSeries" (ngModelChange)="patch({ invoiceSeries: $event })" /></div>
        </div>
      </section>
      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && issue()" role="status">{{ attempted() && issue() ? issue() : 'Lập một phiếu thu ' + money(paid()) }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="form.set(null)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="save()"><app-nav-icon name="check" />Lưu khoản nhận trước</button>
        </div>
      </div>
    } @else {
      <div class="filters-bar">
        @if (canManage) {
          <label class="filter-label" for="dtn-period">Ghi nhận tháng</label>
          <app-month-picker inputId="dtn-period" ariaLabel="Tháng ghi nhận doanh thu" [(value)]="period" />
          <button type="button" class="btn" [disabled]="busy()" (click)="recognize()">Ghi nhận doanh thu</button>
          <button type="button" class="btn btn-danger-ghost" (click)="undoMonth()">Huỷ tháng này</button>
        }
        <button type="button" class="filter-toggle" [attr.aria-pressed]="showClosed()" (click)="showClosed.set(!showClosed())">Hiện khoản đã xong, đã huỷ</button>
      </div>
      @if (live().length) {
        <dl class="list-totals">
          <div><dt>Khoản đang ghi nhận</dt><dd class="num">{{ live().length }}</dd></div>
          <div><dt>Chưa ghi nhận</dt><dd class="num">{{ money(left()) }}</dd></div>
        </dl>
      }
      <app-data-table [columns]="columns" [rows]="visible()" [actions]="canManage ? actions() : undefined" emptyTitle="Chưa có khoản nhận trước nào" [emptyHint]="items().length ? 'Các khoản đều đã ghi nhận hết hoặc kết thúc.' : 'Thêm khoản nhận trước khi khách trả tiền cho nhiều tháng.'" />
    }

    <ng-template #actionsTpl let-d>
      @if (!d.isCancelled) {
        <span class="row-actions">
          @if (d.status === 'DANG_PHAN_BO') { <button type="button" class="btn row-act-btn" (click)="end(d)">Kết thúc sớm</button> }
          @if (d.status === 'KET_THUC') { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="undoEnd(d)">Huỷ kết thúc</button> }
          @if (canCancel && d.status !== 'KET_THUC' && !d.recognized) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="cancel(d)">Huỷ</button> }
        </span>
      }
    </ng-template>
  `,
  styles: [`.amount-input { text-align: right; } .filter-label { font-size: var(--text-sm); color: var(--color-muted); }`],
})
export class AccountingDeferredRevenuesComponent {
  private readonly svc = inject(FinanceService);
  private readonly cash = inject(CashOpsService);
  private readonly store = inject(DataStore);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  readonly money = formatVnd;
  readonly today = isoDay(new Date());
  readonly vatRates = [0, 5, 8, 10];
  readonly canManage = this.auth.can('accounting.manual');
  readonly canCreate = this.canManage && this.auth.can('voucher.create_receipt');
  readonly canCancel = this.auth.can('voucher.cancel');

  readonly items = signal<DeferredRevenueView[]>([]);
  readonly showClosed = signal(false);
  readonly live = computed(() => this.items().filter((d) => !d.isCancelled && d.status === 'DANG_PHAN_BO'));
  readonly visible = computed(() => (this.showClosed() ? this.items() : this.live()));
  readonly left = computed(() => this.live().reduce((s, d) => s + d.remaining, 0));
  readonly period = signal(this.today.slice(0, 7));
  readonly accounts = computed(() => this.store.cashAccounts().filter((a) => a.isActive !== false && !a.currency));
  readonly customers = computed<SearchOption[]>(() => this.store.customers().filter((c) => c.isActive !== false).map((c) => ({ value: c.id, code: c.code, label: c.companyName || c.name, search: `${c.name} ${c.phone ?? ''}` })));

  readonly form = signal<Form | null>(null);
  readonly attempted = signal(false);
  readonly busy = signal(false);
  readonly paid = computed(() => { const f = this.form(), a = Math.round(f?.amount ?? 0); return a + Math.round((a * (f?.vatRate ?? 0)) / 100); });
  readonly perMonth = computed(() => { const f = this.form(); return f?.amount && f.months && f.months > 0 ? Math.round(f.amount / f.months) : 0; });
  readonly issue = computed(() => {
    const f = this.form();
    if (!f) return '';
    if (!f.customerId) return 'Chọn khách hàng.';
    if (!f.date) return 'Chọn ngày thu tiền.';
    if (!f.name.trim()) return 'Nhập nội dung.';
    if (!f.accountId) return 'Chọn quỹ nhận tiền.';
    if (!f.amount || f.amount <= 0) return 'Nhập số tiền lớn hơn 0.';
    if (f.startPeriod < f.date.slice(0, 7)) return 'Tháng ghi nhận đầu tiên không được trước tháng thu tiền.';
    if (!f.months || !Number.isInteger(f.months) || f.months < 1 || f.months > 120) return 'Số tháng từ 1 đến 120.';
    if (f.invoiceSeries.trim() && !f.invoiceNo.trim()) return 'Nhập số hoá đơn, hoặc xoá ký hiệu.';
    return '';
  });

  private readonly actionsRef = viewChild<TemplateRef<{ $implicit: DeferredRevenueView }>>('actionsTpl');
  readonly actions = computed(() => this.actionsRef());
  readonly columns: DataTableColumn<DeferredRevenueView>[] = [
    { key: 'code', label: 'Mã', copy: true },
    { key: 'date', label: 'Ngày thu', format: (d) => formatDay(d.date), mono: true },
    { key: 'customerName', label: 'Khách hàng' },
    { key: 'name', label: 'Nội dung' },
    { key: 'period', label: 'Ghi nhận', format: (d) => `${monthText(d.startPeriod)} – ${monthText(d.endPeriod)}`, mono: true },
    { key: 'amount', label: 'Chưa thuế', align: 'right', format: (d) => formatVnd(d.amount) },
    { key: 'recognized', label: 'Đã ghi nhận', align: 'right', format: (d) => formatVnd(d.recognized) },
    { key: 'remaining', label: 'Còn lại', align: 'right', format: (d) => formatVnd(d.remaining) },
    { key: 'voucherCode', label: 'Phiếu thu', mono: true },
    { key: 'status', label: 'Trạng thái', format: (d) => statusOf(d).label, badge: (d) => statusOf(d).badge },
  ];

  constructor() { void this.load(); }

  async load() {
    try { this.items.set(await this.svc.deferredRevenues()); } catch (e) { this.toast.error(errorText(e)); }
  }

  start() {
    this.attempted.set(false);
    this.form.set({ customerId: '', name: '', date: this.today, accountId: '', amount: null, vatRate: 10, startPeriod: this.today.slice(0, 7), months: 12, invoiceSeries: '', invoiceNo: '' });
  }

  patch(p: Partial<Form>) { this.form.update((f) => f && { ...f, ...p }); }

  async save() {
    this.attempted.set(true);
    const f = this.form();
    if (!f || this.issue() || this.busy()) return;
    this.busy.set(true);
    const dto: DeferredRevenueInput = {
      customerId: f.customerId, name: f.name.trim(), date: f.date, accountId: f.accountId, amount: Math.round(f.amount!), vatRate: f.vatRate, startPeriod: f.startPeriod, months: f.months!,
      invoiceSeries: f.invoiceSeries.trim() || undefined, invoiceNo: f.invoiceNo.trim() || undefined,
    };
    try {
      const d = await this.svc.createDeferred(dto);
      this.form.set(null);
      this.toast.success(`Đã ghi ${d.code}, phiếu thu ${d.voucherCode}.`);
      await Promise.all([this.load(), this.cash.refreshCount(d.voucherCode)]);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async recognize() {
    this.busy.set(true);
    try {
      const r = await this.svc.recognizeDeferred(this.period());
      this.toast.success(r.count ? `Tháng ${monthText(this.period())}: ghi nhận ${r.count} khoản, ${formatVnd(r.total)} vào doanh thu.` : 'Không có khoản nào cần ghi nhận trong tháng này.');
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  /** Hỏi lại, chạy việc trong hộp thoại, xong thì báo và tải lại. */
  private async danger(title: string, message: string, confirmLabel: string, run: (reason?: string) => Promise<unknown>, done: string, askReason = false): Promise<boolean> {
    const ok = await this.dialogs.form({
      title, message, confirmLabel, cancelLabel: 'Không huỷ', tone: 'danger',
      fields: askReason ? [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }] : [], run: (v) => run(v['reason'] || undefined),
    });
    if (!ok) return false;
    this.toast.success(done);
    await this.load();
    return true;
  }

  undoMonth() {
    const p = this.period(), m = monthText(p);
    return this.danger(`Huỷ ghi nhận doanh thu tháng ${m}?`, 'Bút toán ghi nhận tháng đó được đảo. Sau đó ghi nhận lại được.', 'Huỷ ghi nhận', () => this.svc.undoRecognize(p), `Đã huỷ ghi nhận tháng ${m}.`);
  }

  async cancel(d: DeferredRevenueView) {
    if (await this.danger(`Huỷ khoản nhận trước ${d.code}?`, `Phiếu thu ${d.voucherCode} huỷ theo, tiền ra khỏi quỹ và bút toán được đảo.`, 'Huỷ khoản này', (r) => this.svc.cancelDeferred(d.id, r), `Đã huỷ ${d.code}.`, true)) await this.cash.refreshCount(d.voucherCode);
  }

  async undoEnd(d: DeferredRevenueView) {
    const refund = d.ended?.voucherCode;
    if (await this.danger(`Huỷ kết thúc ${d.code}?`, `${refund ? `Phiếu chi hoàn tiền ${refund} huỷ theo. ` : ''}Khoản này ghi nhận tiếp như trước.`, 'Huỷ kết thúc', () => this.svc.undoEndDeferred(d.id), `Đã huỷ kết thúc ${d.code}.`)) await this.cash.refreshCount(refund);
  }

  async end(d: DeferredRevenueView) {
    let voucher: string | undefined;
    const done = await this.dialogs.form({
      title: `Kết thúc sớm ${d.code}`, message: `Còn ${formatVnd(d.remaining)} chưa ghi nhận. Chọn quỹ để hoàn số này (cả thuế) cho khách, hoặc để trống thì đưa hết vào doanh thu.`, confirmLabel: 'Kết thúc', tone: 'primary',
      fields: [
        { key: 'date', label: 'Ngày kết thúc', type: 'date', required: true, value: this.today, min: d.date, max: this.today },
        { key: 'reason', label: 'Lý do', required: true, maxLength: 300, placeholder: 'VD: Khách dừng dịch vụ' },
        { key: 'accountId', label: 'Hoàn tiền từ quỹ', type: 'select', options: [{ value: '', label: 'Không hoàn, đưa vào doanh thu' }, ...(this.auth.can('voucher.create_payment') ? this.accounts().map((a) => ({ value: a.id, label: a.name })) : [])] },
        { key: 'invoiceNo', label: 'Số hoá đơn điều chỉnh giảm', maxLength: 20, hint: 'Chỉ cần khi hoàn tiền có thuế.' },
      ],
      run: async (v) => { voucher = (await this.svc.endDeferred(d.id, { date: v['date'], reason: v['reason'], refundAccountId: v['accountId'] || undefined, invoiceNo: v['invoiceNo'] || undefined })).ended?.voucherCode; },
    });
    if (!done) return;
    this.toast.success(voucher ? `Đã kết thúc ${d.code}, hoàn tiền bằng phiếu chi ${voucher}.` : `Đã kết thúc ${d.code}, phần còn lại vào doanh thu.`);
    await Promise.all([this.load(), voucher ? this.cash.refreshCount(voucher) : undefined]);
  }
}
