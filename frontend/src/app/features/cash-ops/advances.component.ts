/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { AdvanceSettlementView, AdvanceView } from '../../core/models/cash-ops.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { foldVi, formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { formatDay, isoDay } from '../../shared/period';
import { SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { newestFirst } from '../../shared/column-sort';
import { ToastService } from '../../core/services/toast.service';
import { PrintDocumentComponent, PrintSigner } from '../../shared/print/print-document.component';
import { PrintService } from '../../shared/print/print.service';
import { vndInWords } from '../../shared/vnd-words';
import { CashOpsService } from './cash-ops.service';

/** TK nhận khoản đã chi (khớp SPEND_ACCOUNTS ở server): hàng tồn kho đi qua phiếu nhập kho. */
const SPEND_ACCOUNTS = [
  { code: '642', label: '642 — Chi phí quản lý kinh doanh' },
  { code: '641', label: '641 — Chi phí bán hàng' },
  { code: '635', label: '635 — Chi phí tài chính' },
  { code: '811', label: '811 — Chi phí khác' },
  { code: '242', label: '242 — Chi phí trả trước' },
  { code: '153', label: '153 — Công cụ, dụng cụ' },
  { code: '211', label: '211 — Tài sản cố định' },
];
const VAT_RATES = [0, 5, 8, 10];

interface Row {
  accountCode: string; description: string; amount: number | null; vatRate: number;
  invoiceSeries: string; invoiceNo: string; invoiceDate: string; sellerName: string; sellerTaxCode: string;
}
const blankRow = (): Row => ({ accountCode: '642', description: '', amount: null, vatRate: 0, invoiceSeries: '', invoiceNo: '', invoiceDate: '', sellerName: '', sellerTaxCode: '' });
const lineVat = (r: Row) => Math.round((Math.round(r.amount ?? 0) * r.vatRate) / 100);

/**
 * /thu-chi/tam-ung — tạm ứng nhân viên (TK 141): chi tạm ứng bằng phiếu chi, sau đó quyết toán chứng từ đã chi; thừa thì hoàn lại bằng
 * phiếu thu, thiếu thì chi thêm bằng phiếu chi. Quyết toán được nhiều lần.
 */
@Component({
  selector: 'app-advances',
  standalone: true,
  imports: [DateInputDirective, FormsModule, NavIconComponent, DataTableComponent, MoneyInputDirective, SearchSelectComponent, PrintDocumentComponent],
  template: `
    <div class="screen-only">
    <div class="page-header">
      <div>
        <h1>{{ current() ? 'Tạm ứng ' + current()!.code : 'Tạm ứng nhân viên' }}</h1>
        <p class="subtitle">{{ current() ? current()!.employeeName + ': ' + current()!.purpose : 'Chi tiền cho nhân viên đi mua hàng, công tác (Nợ 141), rồi quyết toán theo chứng từ mang về. Thừa thì hoàn lại, thiếu thì chi thêm.' }}</p>
      </div>
      @if (!creating() && !settling()) {
        <div class="toolbar">
          @if (current(); as a) {
            <button type="button" class="btn" (click)="openId.set('')"><app-nav-icon name="arrow-left" />Về danh sách</button>
            @if (canSettle() && a.remaining > 0) { <button type="button" class="btn btn-primary" (click)="startSettle()"><app-nav-icon name="plus" />Quyết toán</button> }
          } @else if (canCreate()) {
            <button type="button" class="btn btn-primary" (click)="startCreate()"><app-nav-icon name="plus" />Lập tạm ứng</button>
          }
        </div>
      }
    </div>

    @if (creating()) {
      <section class="card section-block" aria-labelledby="tu-new">
        <h2 id="tu-new" class="form-section-title">Tạm ứng mới</h2>
        <div class="form-grid-3">
          <div class="field span-2">
            <label for="tu-employee">Nhân viên <span class="required-mark">*</span></label>
            <app-search-select inputId="tu-employee" ariaLabel="Nhân viên" [options]="employeeOptions()" [(value)]="employeeId" placeholder="Chọn nhân viên…" />
            @if (loaded() && !employees().length) { <span class="hint text-warning">Chưa có nhân viên nào. Thêm ở Kế toán › Nhân viên trước.</span> }
          </div>
          <div class="field">
            <label for="tu-date">Ngày chi <span class="required-mark">*</span></label>
            <input id="tu-date" appDate [max]="today" [ngModel]="date()" (ngModelChange)="date.set($event)" />
          </div>
          <div class="field">
            <label for="tu-amount">Số tiền <span class="required-mark">*</span></label>
            <input id="tu-amount" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="amount()" (ngModelChange)="amount.set($event)" />
          </div>
          <div class="field">
            <label for="tu-account">Chi từ <span class="required-mark">*</span></label>
            <select id="tu-account" [ngModel]="accountId()" (ngModelChange)="accountId.set($event)">
              <option value="">— Chọn —</option>
              @for (a of accounts(); track a.id) { <option [value]="a.id">{{ a.name }} (còn {{ money(a.balance) }})</option> }
            </select>
          </div>
          <div class="field">
            <label for="tu-due">Hạn quyết toán</label>
            <input id="tu-due" appDate [min]="date()" [ngModel]="dueDate()" (ngModelChange)="dueDate.set($event)" />
          </div>
          <div class="field span-3">
            <label for="tu-purpose">Lý do tạm ứng <span class="required-mark">*</span></label>
            <input id="tu-purpose" type="text" maxlength="300" placeholder="VD: Đi công tác Đà Nẵng" [ngModel]="purpose()" (ngModelChange)="purpose.set($event)" />
          </div>
        </div>
      </section>
      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && createIssue()" role="status">{{ attempted() && createIssue() ? createIssue() : 'Lưu sẽ lập một phiếu chi' }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="creating.set(false)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="create()"><app-nav-icon name="check" />Lưu tạm ứng</button>
        </div>
      </div>
    } @else if (current(); as a) {
      <dl class="list-totals">
        <div><dt>Số tạm ứng</dt><dd class="num">{{ money(a.amount) }}</dd></div>
        <div><dt>Đã chi có chứng từ</dt><dd class="num">{{ money(sum(a, 'spent')) }}</dd></div>
        <div><dt>Đã hoàn lại</dt><dd class="num">{{ money(sum(a, 'refund')) }}</dd></div>
        <div><dt>Đã chi thêm</dt><dd class="num">{{ money(sum(a, 'topUp')) }}</dd></div>
        <div><dt>Còn phải quyết toán</dt><dd class="num" [class.text-warning]="a.remaining > 0">{{ money(a.remaining) }}</dd></div>
      </dl>

      @if (settling()) {
        <section class="card section-block" aria-labelledby="qt-new">
          <h2 id="qt-new" class="form-section-title">Quyết toán</h2>
          <div class="form-grid-3">
            <div class="field">
              <label for="qt-date">Ngày quyết toán <span class="required-mark">*</span></label>
              <input id="qt-date" appDate [min]="a.date" [max]="today" [ngModel]="date()" (ngModelChange)="date.set($event)" />
            </div>
            <div class="field span-2">
              <label for="qt-note">Diễn giải</label>
              <input id="qt-note" type="text" maxlength="300" placeholder="VD: Chi phí đi công tác" [ngModel]="note()" (ngModelChange)="note.set($event)" />
            </div>
          </div>
          <div class="rp-surface book-wrap">
            <table class="line-table book-table">
              <thead><tr>
                <th scope="col">Tài khoản</th><th scope="col">Nội dung chi</th><th scope="col" class="r">Tiền chưa thuế</th><th scope="col" class="r">Thuế suất</th><th scope="col" class="r">Tiền thuế</th>
                <th scope="col">Ký hiệu HĐ</th><th scope="col">Số HĐ</th><th scope="col">Ngày HĐ</th><th scope="col">Người bán</th><th scope="col">MST người bán</th><th scope="col" aria-label="Xoá dòng"></th>
              </tr></thead>
              <tbody>
                @for (r of rows(); track $index; let i = $index) {
                  <tr>
                    <td><select class="account-cell" [ngModel]="r.accountCode" (ngModelChange)="patch(i, { accountCode: $event })" [attr.aria-label]="'Tài khoản dòng ' + (i + 1)">
                      @for (x of spendAccounts; track x.code) { <option [value]="x.code">{{ x.label }}</option> }
                    </select></td>
                    <td><input type="text" maxlength="200" [ngModel]="r.description" (ngModelChange)="patch(i, { description: $event })" [attr.aria-label]="'Nội dung dòng ' + (i + 1)" /></td>
                    <td class="r"><input type="text" appMoney class="num money-cell" placeholder="0" [ngModel]="r.amount" (ngModelChange)="patch(i, { amount: $event })" [attr.aria-label]="'Tiền chưa thuế dòng ' + (i + 1)" /></td>
                    <td class="r"><select [ngModel]="r.vatRate" (ngModelChange)="patch(i, { vatRate: +$event })" [attr.aria-label]="'Thuế suất dòng ' + (i + 1)">
                      @for (v of vatRates; track v) { <option [ngValue]="v">{{ v }}%</option> }
                    </select></td>
                    <td class="r num">{{ money(vatOf(r)) }}</td>
                    <td><input type="text" class="num invoice-cell" maxlength="20" [ngModel]="r.invoiceSeries" (ngModelChange)="patch(i, { invoiceSeries: $event })" [attr.aria-label]="'Ký hiệu hoá đơn dòng ' + (i + 1)" /></td>
                    <td><input type="text" class="num invoice-cell" maxlength="30" [ngModel]="r.invoiceNo" (ngModelChange)="patch(i, { invoiceNo: $event })" [attr.aria-label]="'Số hoá đơn dòng ' + (i + 1)" /></td>
                    <td><input appDate [max]="today" [ngModel]="r.invoiceDate" (ngModelChange)="patch(i, { invoiceDate: $event })" [attr.aria-label]="'Ngày hoá đơn dòng ' + (i + 1)" /></td>
                    <td><input type="text" maxlength="200" [ngModel]="r.sellerName" (ngModelChange)="patch(i, { sellerName: $event })" [attr.aria-label]="'Người bán dòng ' + (i + 1)" /></td>
                    <td><input type="text" class="num tax-cell" maxlength="20" [ngModel]="r.sellerTaxCode" (ngModelChange)="patch(i, { sellerTaxCode: $event })" [attr.aria-label]="'Mã số thuế người bán dòng ' + (i + 1)" /></td>
                    <td><button type="button" class="icon-action" (click)="removeRow(i)" [attr.aria-label]="'Xoá dòng ' + (i + 1)" title="Xoá dòng"><app-nav-icon name="trash" /></button></td>
                  </tr>
                } @empty { <tr><td colspan="11">Không có khoản chi: chỉ hoàn lại tiền tạm ứng.</td></tr> }
              </tbody>
              <tfoot><tr><td colspan="2">Tổng đã chi (gồm thuế)</td><td class="r num" colspan="3">{{ money(spent()) }}</td><td colspan="6"></td></tr></tfoot>
            </table>
          </div>
          <div class="toolbar tu-add"><button type="button" class="btn" (click)="addRow()"><app-nav-icon name="plus" />Thêm dòng</button></div>

          <div class="form-grid-3 tu-cash">
            @if (topUp() > 0) {
              <div class="field">
                <span class="field-label">Chi thêm cho nhân viên</span>
                <p class="field-value num">{{ money(topUp()) }}</p>
              </div>
            } @else {
              <div class="field">
                <label for="qt-refund">Nhân viên hoàn lại lần này</label>
                <input id="qt-refund" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="refund()" (ngModelChange)="refund.set($event)" />
                <span class="hint">Còn thừa {{ money(a.remaining - spent()) }}. Chưa hoàn hết thì phần còn lại vẫn treo ở tạm ứng này.</span>
              </div>
            }
            @if (cash() > 0) {
              <div class="field span-2">
                <label for="qt-account">{{ topUp() > 0 ? 'Chi từ' : 'Nhận tiền vào' }} <span class="required-mark">*</span></label>
                <select id="qt-account" [ngModel]="accountId()" (ngModelChange)="accountId.set($event)">
                  <option value="">— Chọn —</option>
                  @for (x of accounts(); track x.id) { <option [value]="x.id">{{ x.name }} (còn {{ money(x.balance) }})</option> }
                </select>
                <span class="hint">Lập một phiếu {{ topUp() > 0 ? 'chi' : 'thu' }} {{ money(cash()) }}.</span>
              </div>
            }
          </div>
        </section>
        <div class="form-actions-bar">
          <span class="hint" [class.text-danger]="attempted() && settleIssue()" role="status">{{ attempted() && settleIssue() ? settleIssue() : 'Sau lần này còn ' + money(after()) }}</span>
          <div class="form-actions">
            <button type="button" class="btn" (click)="settling.set(false)">Huỷ</button>
            <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="settle()"><app-nav-icon name="check" />Lưu quyết toán</button>
          </div>
        </div>
      } @else {
        <app-data-table [columns]="settlementColumns" [rows]="a.settlements" [actions]="settlementActions()" emptyTitle="Chưa quyết toán" emptyHint="Bấm Quyết toán khi nhân viên mang chứng từ về hoặc hoàn lại tiền." />
      }
    } @else {
      <div class="filters-bar">
        <input type="search" class="filter-search" placeholder="Tìm số tạm ứng, nhân viên, lý do…" aria-label="Tìm tạm ứng" [value]="search()" (input)="search.set($any($event.target).value)" />
        <button type="button" class="filter-toggle" [attr.aria-pressed]="openOnly()" (click)="openOnly.set(!openOnly())">Chỉ chưa quyết toán xong</button>
        <button type="button" class="filter-toggle" [attr.aria-pressed]="showCancelled()" (click)="showCancelled.set(!showCancelled())">Hiện tạm ứng đã huỷ</button>
      </div>
      @if (advances().length) {
        <dl class="list-totals">
          <div><dt>Chưa quyết toán xong</dt><dd class="num">{{ open().length }}</dd></div>
          <div><dt>Còn phải quyết toán</dt><dd class="num" [class.text-warning]="openTotal() > 0">{{ money(openTotal()) }}</dd></div>
          <div><dt>Quá hạn quyết toán</dt><dd class="num" [class.text-danger]="overdueCount() > 0">{{ overdueCount() }}</dd></div>
        </dl>
      }
      <app-data-table [columns]="columns" [rows]="visible()" [actions]="rowActions()" emptyTitle="Chưa có tạm ứng"
        [emptyHint]="advances().length ? 'Không có tạm ứng nào khớp bộ lọc.' : 'Lập tạm ứng khi đưa tiền trước cho nhân viên.'" />
    }

    <ng-template #rowActionsTpl let-a>
      <span class="row-actions">
        <button type="button" class="btn row-act-btn" (click)="openId.set(a.id)">{{ canSettle() && a.remaining > 0 ? 'Quyết toán' : 'Xem' }}</button>
        @if (canCancel() && !a.isCancelled && !live(a).length) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="askCancel(a)">Huỷ</button> }
      </span>
    </ng-template>
    <ng-template #settlementActionsTpl let-s>
      @if (!s.isCancelled) {
        <span class="row-actions">
          <button type="button" class="btn row-act-btn" (click)="print(s)">In 04-TT</button>
          @if (canCancel()) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="askCancelSettlement(s)">Huỷ</button> }
        </span>
      }
    </ng-template>
    </div>

    @if (printing(); as p) {
      <app-print-document title="GIẤY THANH TOÁN TIỀN TẠM ỨNG" formNo="04-TT" [no]="p.a.code" [date]="p.s.date" [signers]="signers(p.a)">
        <dl pdMeta class="pd-meta">
          <div><dt>Họ và tên người thanh toán</dt><dd>{{ p.a.employeeName }} ({{ p.a.employeeCode }})</dd></div>
          <div><dt>Lý do tạm ứng</dt><dd>{{ p.a.purpose }}</dd></div>
        </dl>
        <table class="pd-table">
          <thead><tr><th>Diễn giải</th><th class="r">Số tiền</th></tr></thead>
          <tbody>
            <tr><td><strong>I. Số tiền tạm ứng còn đến lần thanh toán này</strong></td><td class="r num">{{ money(p.before) }}</td></tr>
            <tr><td>Phiếu chi {{ p.a.voucherCode }} ngày {{ day(p.a.date) }}: tạm ứng ban đầu {{ money(p.a.amount) }}</td><td></td></tr>
            <tr><td><strong>II. Số tiền đã chi</strong></td><td class="r num">{{ money(p.s.spent) }}</td></tr>
            @for (l of p.s.lines; track $index) {
              <tr><td>{{ $index + 1 }}. {{ l.description || 'Khoản chi' }}{{ l.invoiceNo ? ' · HĐ ' + (l.invoiceSeries ? l.invoiceSeries + ' ' : '') + l.invoiceNo + (l.sellerName ? ', ' + l.sellerName : '') : '' }}</td><td class="r num">{{ money(l.amount + l.vat) }}</td></tr>
            }
            <tr><td><strong>III. Chênh lệch</strong></td><td></td></tr>
            <tr><td>1. Số tạm ứng chi không hết hoàn lại{{ p.s.refund ? ' (phiếu thu ' + p.s.voucherCode + ')' : '' }}</td><td class="r num">{{ money(p.s.refund) }}</td></tr>
            <tr><td>2. Chi bổ sung số chi quá tạm ứng{{ p.s.topUp ? ' (phiếu chi ' + p.s.voucherCode + ')' : '' }}</td><td class="r num">{{ money(p.s.topUp) }}</td></tr>
            <tr><td>3. Còn phải thanh toán tiếp</td><td class="r num">{{ money(p.before + p.s.topUp - p.s.spent - p.s.refund) }}</td></tr>
          </tbody>
        </table>
        <p class="pd-words">Số tiền đã chi bằng chữ: {{ words(p.s.spent) }}</p>
      </app-print-document>
    }
  `,
  styles: [`.amount-input, .money-cell { text-align: right; } .money-cell { width: 8.5rem; } .account-cell { min-width: 11rem; } .invoice-cell { width: 6rem; } .tax-cell { width: 8rem; } .tu-add { margin-top: var(--space-xs); } .tu-cash { margin-top: var(--space-sm); }`],
})
export class AdvancesComponent {
  protected readonly toast = inject(ToastService);
  private readonly dialogs = inject(ConfirmService);
  private readonly svc = inject(CashOpsService);
  private readonly auth = inject(AuthService);
  private readonly store = inject(DataStore);
  private readonly printer = inject(PrintService);
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly words = vndInWords;
  readonly vatOf = lineVat;
  readonly spendAccounts = SPEND_ACCOUNTS;
  readonly vatRates = VAT_RATES;
  readonly today = isoDay(new Date());
  private readonly rowActionsRef = viewChild<TemplateRef<{ $implicit: AdvanceView }>>('rowActionsTpl');
  readonly rowActions = computed(() => this.rowActionsRef());
  private readonly settlementActionsRef = viewChild<TemplateRef<{ $implicit: AdvanceSettlementView }>>('settlementActionsTpl');
  readonly settlementActions = computed(() => this.settlementActionsRef());

  readonly live = (a: AdvanceView) => a.settlements.filter((s) => !s.isCancelled);
  readonly sum = (a: AdvanceView, key: 'spent' | 'refund' | 'topUp') => this.live(a).reduce((t, s) => t + s[key], 0);
  private readonly overdue = (a: AdvanceView) => !a.isCancelled && a.remaining > 0 && !!a.dueDate && a.dueDate < this.today;

  readonly columns: DataTableColumn<AdvanceView>[] = [
    { key: 'code', label: 'Số tạm ứng', copy: true },
    { key: 'date', label: 'Ngày', format: (a) => formatDay(a.date), mono: true },
    { key: 'employeeName', label: 'Nhân viên' },
    { key: 'purpose', label: 'Lý do' },
    { key: 'amount', label: 'Đã tạm ứng', align: 'right', format: (a) => formatVnd(a.amount) },
    { key: 'remaining', label: 'Còn phải quyết toán', align: 'right', format: (a) => formatVnd(a.remaining) },
    { key: 'status', label: 'Trạng thái', format: (a) => this.status(a)[0], badge: (a) => this.status(a)[1] },
    { key: 'dueDate', label: 'Hạn quyết toán', format: (a) => (a.dueDate ? formatDay(a.dueDate) : ''), mono: true },
    { key: 'voucherCode', label: 'Phiếu chi', mono: true },
  ];
  readonly settlementColumns: DataTableColumn<AdvanceSettlementView>[] = [
    { key: 'date', label: 'Ngày', format: (s) => formatDay(s.date), mono: true },
    { key: 'lines', label: 'Chứng từ đã chi', format: (s) => s.lines.map((l) => [l.description || `TK ${l.accountCode}`, l.invoiceNo && `HĐ ${l.invoiceNo}`].filter(Boolean).join(' · ')).join('; ') },
    { key: 'spent', label: 'Đã chi', align: 'right', format: (s) => formatVnd(s.spent) },
    { key: 'refund', label: 'Hoàn lại', align: 'right', format: (s) => formatVnd(s.refund) },
    { key: 'topUp', label: 'Chi thêm', align: 'right', format: (s) => formatVnd(s.topUp) },
    { key: 'voucherCode', label: 'Phiếu thu, chi', format: (s) => s.voucherCode ?? '', mono: true },
    { key: 'note', label: 'Diễn giải', format: (s) => s.note ?? '' },
    { key: 'status', label: 'Trạng thái', format: (s) => (s.isCancelled ? 'Đã huỷ' : 'Đã ghi'), badge: (s) => (s.isCancelled ? 'badge-muted' : 'badge-success') },
  ];

  readonly advances = signal<AdvanceView[]>([]);
  readonly employees = signal<{ id: string; code: string; name: string }[]>([]);
  readonly loaded = signal(false);
  readonly busy = signal(false);
  readonly creating = signal(false);
  readonly settling = signal(false);
  readonly attempted = signal(false);
  readonly openId = signal('');
  readonly current = computed(() => this.advances().find((a) => a.id === this.openId()));
  readonly printing = signal<{ a: AdvanceView; s: AdvanceSettlementView; before: number } | null>(null);
  readonly search = signal('');
  readonly openOnly = signal(false);
  readonly showCancelled = signal(false);
  readonly canCreate = computed(() => this.auth.can('voucher.create_payment'));
  readonly canSettle = computed(() => this.auth.can('voucher.create_payment') && this.auth.can('voucher.create_receipt'));
  readonly canCancel = computed(() => this.auth.can('voucher.cancel'));
  readonly accounts = computed(() => this.store.cashAccounts().filter((a) => a.isActive !== false && !a.currency));
  readonly employeeOptions = computed(() => this.employees().map((e) => ({ value: e.id, label: `${e.code} — ${e.name}` })));

  readonly open = computed(() => this.advances().filter((a) => !a.isCancelled && a.remaining > 0));
  readonly openTotal = computed(() => this.open().reduce((s, a) => s + a.remaining, 0));
  readonly overdueCount = computed(() => this.open().filter(this.overdue).length);
  readonly visible = computed(() => {
    const q = foldVi(this.search().trim());
    return this.advances().filter((a) => (this.showCancelled() || !a.isCancelled) && (!this.openOnly() || a.remaining > 0)
      && (!q || foldVi([a.code, a.employeeCode, a.employeeName, a.purpose, a.voucherCode].join(' ')).includes(q)));
  });

  readonly employeeId = signal('');
  readonly date = signal(this.today);
  readonly amount = signal<number | null>(null);
  readonly accountId = signal('');
  readonly dueDate = signal('');
  readonly purpose = signal('');
  readonly createIssue = computed(() => {
    if (!this.employeeId()) return 'Chọn nhân viên.';
    if (!this.date()) return 'Chọn ngày chi.';
    if (!this.amount()) return 'Nhập số tiền tạm ứng.';
    if (!this.accountId()) return 'Chọn quỹ hoặc tài khoản chi tiền.';
    if (!this.purpose().trim()) return 'Nhập lý do tạm ứng.';
    return '';
  });

  readonly rows = signal<Row[]>([]);
  readonly refund = signal<number | null>(null);
  readonly note = signal('');
  readonly spent = computed(() => this.rows().reduce((s, r) => s + Math.round(r.amount ?? 0) + lineVat(r), 0));
  readonly topUp = computed(() => Math.max(0, this.spent() - (this.current()?.remaining ?? 0)));
  readonly cash = computed(() => this.topUp() || Math.round(this.refund() ?? 0));
  readonly after = computed(() => (this.current()?.remaining ?? 0) + this.topUp() - this.spent() - (this.topUp() ? 0 : Math.round(this.refund() ?? 0)));
  readonly settleIssue = computed(() => {
    if (!this.date()) return 'Chọn ngày quyết toán.';
    const bad = this.rows().findIndex((r) => !r.amount);
    if (bad >= 0) return `Dòng ${bad + 1}: nhập số tiền, hoặc xoá dòng.`;
    const noInvoice = this.rows().findIndex((r) => (r.vatRate > 0 && !r.invoiceNo.trim()) || (!!r.invoiceNo.trim() && !r.sellerName.trim()));
    if (noInvoice >= 0) return `Dòng ${noInvoice + 1}: nhập đủ số hoá đơn và người bán.`;
    if (!this.spent() && !this.refund()) return 'Nhập khoản đã chi hoặc số tiền hoàn lại.';
    if (this.after() < 0) return 'Số tiền hoàn lại vượt phần còn thừa.';
    if (this.cash() && !this.accountId()) return this.topUp() ? 'Chọn quỹ chi thêm.' : 'Chọn quỹ nhận tiền hoàn lại.';
    return '';
  });

  constructor() { void this.load(); }

  private status(a: AdvanceView): [string, string] {
    if (a.isCancelled) return ['Đã huỷ', 'badge-muted'];
    if (!a.remaining) return ['Đã quyết toán', 'badge-success'];
    if (this.overdue(a)) return ['Quá hạn quyết toán', 'badge-danger'];
    return this.live(a).length ? ['Quyết toán một phần', 'badge-warning'] : ['Chưa quyết toán', 'badge-warning'];
  }

  async load() {
    try { this.advances.set((await this.svc.advances()).sort(newestFirst)); } catch (e) { this.toast.error(errorText(e)); }
  }

  async startCreate() {
    this.employeeId.set(''); this.date.set(isoDay(new Date())); this.amount.set(null); this.accountId.set(''); this.dueDate.set(''); this.purpose.set('');
    this.attempted.set(false);
    this.creating.set(true);
    try { this.employees.set(await this.svc.advanceEmployees()); this.loaded.set(true); } catch (e) { this.toast.error(errorText(e)); }
  }

  async create() {
    this.attempted.set(true);
    if (this.busy() || this.createIssue()) return;
    this.busy.set(true);
    try {
      const a = await this.svc.createAdvance({
        employeeId: this.employeeId(), date: this.date(), accountId: this.accountId(), amount: Math.round(this.amount() ?? 0), purpose: this.purpose().trim(), dueDate: this.dueDate() || undefined,
      });
      this.creating.set(false);
      this.toast.success(`Đã tạm ứng ${formatVnd(a.amount)} cho ${a.employeeName} (${a.code}, phiếu chi ${a.voucherCode}).`);
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  startSettle() {
    this.date.set(isoDay(new Date())); this.rows.set([blankRow()]); this.refund.set(null); this.note.set(''); this.accountId.set('');
    this.attempted.set(false);
    this.settling.set(true);
  }

  patch(i: number, p: Partial<Row>) { this.rows.update((l) => l.map((r, x) => (x === i ? { ...r, ...p } : r))); }
  addRow() { this.rows.update((l) => [...l, blankRow()]); }
  removeRow(i: number) { this.rows.update((l) => l.filter((_, x) => x !== i)); }

  async settle() {
    const a = this.current();
    this.attempted.set(true);
    if (!a || this.busy() || this.settleIssue()) return;
    this.busy.set(true);
    try {
      const text = (s: string) => s.trim() || undefined;
      const out = await this.svc.settleAdvance(a.id, {
        date: this.date(), note: text(this.note()), refund: this.topUp() ? 0 : Math.round(this.refund() ?? 0), accountId: this.cash() ? this.accountId() : undefined,
        lines: this.rows().map((r) => ({
          accountCode: r.accountCode, description: text(r.description), amount: Math.round(r.amount ?? 0), vatRate: r.vatRate, invoiceSeries: text(r.invoiceSeries), invoiceNo: text(r.invoiceNo),
          invoiceDate: r.invoiceDate || undefined, sellerName: text(r.sellerName), sellerTaxCode: text(r.sellerTaxCode),
        })),
      });
      this.settling.set(false);
      this.toast.success(out.remaining ? `Đã ghi quyết toán ${a.code}, còn ${formatVnd(out.remaining)}.` : `Đã quyết toán xong ${a.code}.`);
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async askCancel(a: AdvanceView) {
    const done = await this.dialogs.form({
      title: `Huỷ tạm ứng ${a.code}?`, message: `Phiếu chi ${a.voucherCode} huỷ theo, ${formatVnd(a.amount)} trở lại quỹ.`,
      confirmLabel: 'Huỷ tạm ứng', cancelLabel: 'Không huỷ', tone: 'danger', fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }],
      run: (v) => this.svc.cancelAdvance(a.id, v['reason'] || undefined),
    });
    if (!done) return;
    this.toast.success(`Đã huỷ ${a.code}.`);
    await this.load();
  }

  async askCancelSettlement(s: AdvanceSettlementView) {
    const done = await this.dialogs.form({
      title: `Huỷ quyết toán ngày ${formatDay(s.date)}?`, message: `Bút toán chi phí được đảo${s.voucherCode ? `, phiếu ${s.voucherCode} huỷ theo` : ''}; số tiền trở lại phần còn phải quyết toán.`,
      confirmLabel: 'Huỷ quyết toán', cancelLabel: 'Không huỷ', tone: 'danger', fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }],
      run: (v) => this.svc.cancelSettlement(s.id, v['reason'] || undefined),
    });
    if (!done) return;
    this.toast.success('Đã huỷ lần quyết toán.');
    await this.load();
  }

  readonly signers = (a: AdvanceView): PrintSigner[] => [{ role: 'Giám đốc' }, { role: 'Kế toán trưởng' }, { role: 'Kế toán thanh toán' }, { role: 'Người đề nghị thanh toán', name: a.employeeName }];

  /** Mẫu 04-TT cho một lần quyết toán; số còn lại tính đến ngay trước lần đó. */
  async print(s: AdvanceSettlementView) {
    const a = this.current();
    if (!a) return;
    const list = this.live(a);
    const before = list.slice(0, list.findIndex((x) => x.id === s.id)).reduce((t, x) => t + x.topUp - x.spent - x.refund, a.amount);
    await this.printer.print('tt133-04tt', 'A4', () => this.printing.set({ a, s, before }), () => this.printing.set(null));
  }
}
