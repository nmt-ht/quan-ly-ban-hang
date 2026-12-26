/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService, errorText } from '../../core/api/api.service';
import { AllocationBasis, ImportDeclarationInput, ImportTaxPart, PurchaseBillView } from '../../core/models/books-vat.models';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { formatDay, isoDay } from '../../shared/period';
import { SearchOption, SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { CashOpsService } from '../cash-ops/cash-ops.service';

const VAT_RATES = [0, 5, 8, 10];
const PART: Record<ImportTaxPart, string> = { NHAP_KHAU: 'thuế nhập khẩu', TTDB: 'thuế tiêu thụ đặc biệt', BVMT: 'thuế bảo vệ môi trường', GTGT: 'thuế GTGT hàng nhập khẩu' };
const PARTS = Object.keys(PART) as ImportTaxPart[];
const dueOf = (b: PurchaseBillView, p: ImportTaxPart): { amount: number; voucher?: string } =>
  p === 'GTGT' ? { amount: b.vat, voucher: b.vatVoucherCode } : p === 'TTDB' ? { amount: b.exciseTax, voucher: b.exciseVoucherCode } : p === 'BVMT' ? { amount: b.envTax, voucher: b.envVoucherCode } : { amount: b.duty, voucher: b.dutyVoucherCode };
const paidText = ({ amount, voucher }: { amount: number; voucher?: string }) => (!amount ? 'Không có' : voucher ? `Đã nộp · ${voucher}` : 'Chưa nộp');
const paidBadge = ({ amount, voucher }: { amount: number; voucher?: string }) => (!amount ? 'badge-muted' : voucher ? 'badge-success' : 'badge-warning');

/** Phần "Tờ khai nhập khẩu" của trang Hoá đơn mua: thuế nhập khẩu, tiêu thụ đặc biệt, bảo vệ môi trường vào giá nhập, thuế GTGT hàng nhập khẩu được khấu trừ khi đã nộp. */
@Component({
  selector: 'app-import-declarations',
  standalone: true,
  imports: [DataTableComponent, DateInputDirective, FormsModule, MoneyInputDirective, NavIconComponent, SearchSelectComponent],
  template: `
    @if (creating()) {
      <section class="card section-block" aria-labelledby="tk-new">
        <h2 id="tk-new" class="form-section-title">Tờ khai nhập khẩu mới</h2>
        <div class="form-grid-3">
          <div class="field span-2">
            <label for="tk-order">Đơn nhập hàng đã nhận <span class="required-mark">*</span></label>
            <app-search-select inputId="tk-order" ariaLabel="Đơn nhập hàng" [options]="orders()" [(value)]="orderId" placeholder="Chọn đơn nhập đã nhận hàng…" />
          </div>
          <div class="field"><label for="tk-date">Ngày tờ khai <span class="required-mark">*</span></label><input id="tk-date" appDate [max]="today" [ngModel]="date()" (ngModelChange)="date.set($event)" /></div>
          <div class="field"><label for="tk-no">Số tờ khai <span class="required-mark">*</span></label><input id="tk-no" type="text" class="num" maxlength="30" [ngModel]="no()" (ngModelChange)="no.set($event)" /></div>
          <div class="field"><label for="tk-value">Trị giá tính thuế (VND) <span class="required-mark">*</span></label><input id="tk-value" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="customsValue()" (ngModelChange)="customsValue.set($event)" /></div>
          <div class="field"><label for="tk-duty">Thuế nhập khẩu</label><input id="tk-duty" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="duty()" (ngModelChange)="duty.set($event)" /><span class="hint">Cộng vào giá nhập của hàng.</span></div>
          <div class="field"><label for="tk-excise">Thuế tiêu thụ đặc biệt</label><input id="tk-excise" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="excise()" (ngModelChange)="excise.set($event)" /><span class="hint">Rượu, bia, thuốc lá, ô tô… Bỏ trống nếu không có.</span></div>
          <div class="field"><label for="tk-env">Thuế bảo vệ môi trường</label><input id="tk-env" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="env()" (ngModelChange)="env.set($event)" /><span class="hint">Xăng dầu, túi ni lông, thuốc diệt cỏ… Bỏ trống nếu không có.</span></div>
          <div class="field"><label for="tk-rate">Thuế suất GTGT</label><select id="tk-rate" [ngModel]="vatRate()" (ngModelChange)="vatRate.set(+$event); vat.set(null)">@for (v of vatRates; track v) { <option [ngValue]="v">{{ v }}%</option> }</select></div>
          <div class="field"><label for="tk-vat">Thuế GTGT hàng nhập khẩu</label><input id="tk-vat" type="text" appMoney class="num amount-input" [placeholder]="money(vatDue())" [disabled]="!vatRate()" [ngModel]="vat()" (ngModelChange)="vat.set($event)" /><span class="hint">Tính sẵn {{ money(vatDue()) }}. Nhập số trên tờ khai nếu khác.</span></div>
          <div class="field">
            <span class="field-label" id="tk-basis">Chia thuế vào giá nhập theo</span>
            <div class="segmented" role="group" aria-labelledby="tk-basis">
              <button type="button" [attr.aria-pressed]="basis() === 'GIA_TRI'" (click)="basis.set('GIA_TRI')">Giá trị hàng</button>
              <button type="button" [attr.aria-pressed]="basis() === 'SO_LUONG'" (click)="basis.set('SO_LUONG')">Số lượng hàng</button>
            </div>
          </div>
          <div class="field span-3"><label for="tk-desc">Diễn giải</label><input id="tk-desc" type="text" maxlength="300" [ngModel]="description()" (ngModelChange)="description.set($event)" /></div>
        </div>
        <p class="form-note">Tiền hàng vẫn theo đơn nhập và công nợ nhà cung cấp. Tờ khai chỉ ghi các khoản thuế phải nộp cho hải quan; bấm Nộp thuế ở danh sách khi đã nộp.</p>
      </section>
      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && issue()" role="status">{{ attempted() && issue() ? issue() : 'Phải nộp hải quan ' + money(intoPrice() + (vat() ?? vatDue())) }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="creating.set(false)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="save()"><app-nav-icon name="check" />Lưu tờ khai</button>
        </div>
      </div>
    } @else {
      <div class="filters-bar">
        <button type="button" class="filter-toggle" [attr.aria-pressed]="showCancelled()" (click)="showCancelled.set(!showCancelled())">Hiện tờ khai đã huỷ</button>
      </div>
      @if (live().length) {
        <dl class="list-totals">
          @for (t of totals(); track t.label) { <div><dt>{{ t.label }}</dt><dd class="num" [class.text-danger]="t.amount > 0">{{ money(t.amount) }}</dd></div> }
        </dl>
      }
      <app-data-table [columns]="columns" [rows]="visible()" [actions]="actions()" emptyTitle="Chưa có tờ khai nhập khẩu" emptyHint="Nhận hàng của đơn nhập trước, rồi lập tờ khai để ghi thuế nhập khẩu và thuế GTGT hàng nhập khẩu." />
    }

    <ng-template #actionsTpl let-b>
      @if (!b.isCancelled) {
        <span class="row-actions">
          @if (canPay && due(b).length) { <button type="button" class="btn row-act-btn" (click)="pay(b)">Nộp thuế</button> }
          @if (canCancelVoucher && paid(b).length) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="undoPay(b)">Huỷ nộp</button> }
          @if (canCancel && !paid(b).length) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="cancel(b)">Huỷ</button> }
        </span>
      }
    </ng-template>
  `,
  styles: [`.amount-input { text-align: right; }`],
})
export class ImportDeclarationsComponent {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly cash = inject(CashOpsService);
  private readonly dialogs = inject(ConfirmService);
  private readonly store = inject(DataStore);
  private readonly toast = inject(ToastService);
  readonly rows = input.required<PurchaseBillView[]>();
  /** Đơn nhập đã nhận hàng (trang cha đã lọc sẵn). */
  readonly orders = input.required<SearchOption[]>();
  readonly changed = output<void>();
  readonly money = formatVnd;
  readonly vatRates = VAT_RATES;
  readonly today = isoDay(new Date());
  readonly canPay = this.auth.can('voucher.create_payment');
  readonly canCancelVoucher = this.auth.can('voucher.cancel');
  readonly canCancel = this.auth.can('purchase.cancel');

  readonly showCancelled = signal(false);
  readonly live = computed(() => this.rows().filter((b) => !b.isCancelled));
  readonly visible = computed(() => (this.showCancelled() ? this.rows() : this.live()));
  readonly due = (b: PurchaseBillView): ImportTaxPart[] => PARTS.filter((p) => dueOf(b, p).amount && !dueOf(b, p).voucher);
  readonly paid = (b: PurchaseBillView): ImportTaxPart[] => PARTS.filter((p) => dueOf(b, p).voucher);
  /** Số còn phải nộp theo từng khoản; tiêu thụ đặc biệt và bảo vệ môi trường chỉ hiện khi có. */
  readonly totals = computed(() => PARTS.map((p) => ({ part: p, label: `${PART[p][0].toUpperCase()}${PART[p].slice(1)} chưa nộp`, amount: this.live().filter((b) => this.due(b).includes(p)).reduce((s, b) => s + dueOf(b, p).amount, 0) }))
    .filter((t) => t.amount || t.part === 'NHAP_KHAU' || t.part === 'GTGT'));

  private readonly actionsRef = viewChild<TemplateRef<{ $implicit: PurchaseBillView }>>('actionsTpl');
  readonly actions = computed(() => this.actionsRef());
  readonly columns: DataTableColumn<PurchaseBillView>[] = [
    { key: 'code', label: 'Số chứng từ', copy: true },
    { key: 'date', label: 'Ngày', format: (b) => formatDay(b.date), mono: true },
    { key: 'invoiceNo', label: 'Số tờ khai', mono: true },
    { key: 'purchaseOrderCode', label: 'Đơn nhập', mono: true },
    { key: 'supplier', label: 'Nhà cung cấp', format: (b) => b.supplierName },
    { key: 'customsValue', label: 'Trị giá tính thuế', align: 'right', format: (b) => formatVnd(b.customsValue ?? 0) },
    { key: 'duty', label: 'Thuế nhập khẩu', align: 'right', format: (b) => formatVnd(b.duty) },
    { key: 'other', label: 'TTĐB, BVMT', align: 'right', format: (b) => (b.exciseTax + b.envTax ? formatVnd(b.exciseTax + b.envTax) : '') },
    { key: 'vat', label: 'Thuế GTGT', align: 'right', format: (b) => formatVnd(b.vat) },
    { key: 'dutyPaid', label: 'Nộp thuế NK', format: (b) => (b.isCancelled ? 'Đã huỷ' : paidText(dueOf(b, 'NHAP_KHAU'))), badge: (b) => (b.isCancelled ? 'badge-muted' : paidBadge(dueOf(b, 'NHAP_KHAU'))) },
    { key: 'otherPaid', label: 'Nộp TTĐB, BVMT', format: (b) => (b.isCancelled ? '' : (['TTDB', 'BVMT'] as const).filter((p) => dueOf(b, p).amount).map((p) => paidText(dueOf(b, p))).join(', ')) },
    { key: 'vatPaid', label: 'Nộp thuế GTGT', format: (b) => (b.isCancelled ? 'Đã huỷ' : paidText(dueOf(b, 'GTGT'))), badge: (b) => (b.isCancelled ? 'badge-muted' : paidBadge(dueOf(b, 'GTGT'))) },
  ];

  readonly creating = signal(false);
  readonly attempted = signal(false);
  readonly busy = signal(false);
  readonly orderId = signal('');
  readonly date = signal(this.today);
  readonly no = signal('');
  readonly customsValue = signal<number | null>(null);
  readonly duty = signal<number | null>(null);
  readonly excise = signal<number | null>(null);
  readonly env = signal<number | null>(null);
  /** Các khoản thuế cộng vào giá nhập. */
  readonly intoPrice = computed(() => (this.duty() ?? 0) + (this.excise() ?? 0) + (this.env() ?? 0));
  readonly vatRate = signal(10);
  readonly vat = signal<number | null>(null);
  readonly basis = signal<AllocationBasis>('GIA_TRI');
  readonly description = signal('');
  readonly vatDue = computed(() => Math.round((((this.customsValue() ?? 0) + this.intoPrice()) * this.vatRate()) / 100));
  readonly issue = computed(() => {
    if (!this.orderId()) return 'Chọn đơn nhập hàng đã nhận.';
    if (!this.date()) return 'Chọn ngày tờ khai.';
    if (!this.no().trim()) return 'Nhập số tờ khai.';
    if (!this.customsValue()) return 'Nhập trị giá tính thuế lớn hơn 0.';
    if (!this.intoPrice() && !this.vatRate()) return 'Tờ khai phải có ít nhất một khoản thuế.';
    return '';
  });

  start() {
    this.orderId.set(''); this.date.set(this.today); this.no.set(''); this.customsValue.set(null); this.duty.set(null); this.excise.set(null); this.env.set(null); this.vatRate.set(10); this.vat.set(null); this.basis.set('GIA_TRI'); this.description.set('');
    this.attempted.set(false);
    this.creating.set(true);
  }

  async save() {
    this.attempted.set(true);
    if (this.issue() || this.busy()) return;
    this.busy.set(true);
    const dto: ImportDeclarationInput = {
      purchaseOrderId: this.orderId(), date: this.date(), declarationNo: this.no().trim(), customsValue: Math.round(this.customsValue()!), duty: Math.round(this.duty() ?? 0), exciseTax: this.excise() ?? undefined, envTax: this.env() ?? undefined, vatRate: this.vatRate(),
      vat: this.vatRate() && this.vat() !== null ? Math.round(this.vat()!) : undefined, allocationBasis: this.basis(), description: this.description().trim() || undefined,
    };
    try {
      const b = await this.api.post<PurchaseBillView>('/purchase-bills/import', dto);
      this.creating.set(false);
      this.toast.success(`Đã ghi tờ khai ${b.code}: ${PARTS.filter((p) => dueOf(b, p).amount).map((p) => `${PART[p]} ${formatVnd(dueOf(b, p).amount)}`).join(', ')}.`);
      this.changed.emit();
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  private partField(parts: ImportTaxPart[], amount: (p: ImportTaxPart) => string) {
    return { key: 'part', label: 'Khoản thuế', type: 'select' as const, required: true, value: parts[0], options: parts.map((p) => ({ value: p, label: `${PART[p][0].toUpperCase()}${PART[p].slice(1)}, ${amount(p)}` })) };
  }

  async pay(b: PurchaseBillView) {
    let voucher = '';
    const done = await this.dialogs.form({
      title: `Nộp thuế tờ khai ${b.invoiceNo}`, message: 'Mỗi khoản thuế là một phiếu chi. Thuế GTGT được khấu trừ trong tháng nộp.', confirmLabel: 'Lập phiếu chi', tone: 'primary',
      fields: [
        this.partField(this.due(b), (p) => formatVnd(dueOf(b, p).amount)),
        { key: 'date', label: 'Ngày nộp', type: 'date', required: true, value: this.today, min: b.date, max: this.today },
        { key: 'accountId', label: 'Chi từ quỹ', type: 'select', required: true, options: [{ value: '', label: '— Chọn —' }, ...this.store.cashAccounts().filter((a) => a.isActive !== false && !a.currency).map((a) => ({ value: a.id, label: `${a.name} (còn ${formatVnd(a.balance)})` }))] },
      ],
      run: async (v) => { voucher = (await this.api.post<{ voucherCode: string }>(`/import-declarations/${b.id}/pay`, { part: v['part'], date: v['date'], accountId: v['accountId'] })).voucherCode; },
    });
    if (!done) return;
    this.toast.success(`Đã nộp ${PART[done['part'] as ImportTaxPart]} bằng phiếu chi ${voucher}.`);
    this.changed.emit();
    await this.cash.refreshCount(voucher);
  }

  async undoPay(b: PurchaseBillView) {
    const code = (p: ImportTaxPart) => dueOf(b, p).voucher!;
    const done = await this.dialogs.form({
      title: `Huỷ nộp thuế tờ khai ${b.invoiceNo}?`, message: 'Phiếu chi huỷ theo, tiền trở lại quỹ và khoản thuế về chưa nộp.', confirmLabel: 'Huỷ nộp thuế', cancelLabel: 'Không huỷ', tone: 'danger',
      fields: [this.partField(this.paid(b), code), { key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }],
      run: (v) => this.api.post(`/import-declarations/${b.id}/pay/cancel`, { part: v['part'], reason: v['reason'] || undefined }),
    });
    if (!done) return;
    const voucher = code(done['part'] as ImportTaxPart);
    this.toast.success(`Đã huỷ phiếu chi ${voucher}.`);
    this.changed.emit();
    await this.cash.refreshCount(voucher);
  }

  async cancel(b: PurchaseBillView) {
    const done = await this.dialogs.form({
      title: `Huỷ tờ khai ${b.invoiceNo}?`, message: `Bút toán được đảo, giá nhập hàng của đơn ${b.purchaseOrderCode ?? ''} trả về như trước.`, confirmLabel: 'Huỷ tờ khai', cancelLabel: 'Không huỷ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }],
      run: (v) => this.api.post(`/purchase-bills/${b.id}/cancel`, { reason: v['reason'] || undefined }),
    });
    if (!done) return;
    this.toast.success(`Đã huỷ tờ khai ${b.invoiceNo}.`);
    this.changed.emit();
  }
}
