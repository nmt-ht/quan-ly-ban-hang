/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { PayrollRowView, PayrollRunSummary } from '../../core/models/domain.models';
import { PayrollDue, PayrollPaymentInput, PayrollPaymentKind, PayrollPaymentView } from '../../core/models/payroll.models';
import { AccountingService } from '../../core/services/accounting.service';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { formatDay, isoDay } from '../../shared/period';
import { CashOpsService } from '../cash-ops/cash-ops.service';

const KIND: Record<PayrollPaymentKind, string> = { LUONG: 'Chi lương', BAO_HIEM: 'Nộp bảo hiểm', THUE_TNCN: 'Nộp thuế TNCN' };
const INSURANCE = [{ key: 'bhxh', label: 'BHXH (3383)' }, { key: 'bhyt', label: 'BHYT (3384)' }, { key: 'bhtn', label: 'BHTN (3385)' }, { key: 'kpcd', label: 'Kinh phí công đoàn (3382)' }] as const;
type InsuranceKey = (typeof INSURANCE)[number]['key'];
const monthText = (p: string) => p.split('-').reverse().join('/');
interface PayRow extends PayrollRowView { left: number; pay: number | null }

/** Phần "Chi lương, nộp bảo hiểm" của trang Bảng lương: mỗi lần chi là một phiếu chi. */
@Component({
  selector: 'app-payroll-payments',
  standalone: true,
  imports: [DataTableComponent, DateInputDirective, FormsModule, MoneyInputDirective, NavIconComponent],
  template: `
    @if (due(); as d) {
      <dl class="list-totals">
        <div><dt>Lương còn phải trả</dt><dd class="num" [class.text-danger]="salaryLeft() > 0">{{ money(salaryLeft()) }}</dd></div>
        <div><dt>Bảo hiểm, công đoàn còn phải nộp</dt><dd class="num" [class.text-danger]="insuranceDue() > 0">{{ money(insuranceDue()) }}</dd></div>
        <div><dt>Thuế TNCN còn phải nộp</dt><dd class="num" [class.text-danger]="d.pit > 0">{{ money(d.pit) }}</dd></div>
      </dl>
    }

    @if (kind(); as k) {
      <section class="card section-block" aria-labelledby="tl-form">
        <h2 id="tl-form" class="form-section-title">{{ kindLabel[k] }}</h2>
        <div class="form-grid-3">
          @if (k === 'LUONG') {
            <div class="field"><label for="tl-period">Kỳ lương</label>
              <select id="tl-period" [ngModel]="period()" (ngModelChange)="setPeriod($event)">@for (r of openRuns(); track r.period) { <option [value]="r.period">{{ month(r.period) }}, còn {{ money(r.net - r.paid) }}</option> }</select></div>
          }
          <div class="field"><label for="tl-date">Ngày chi <span class="required-mark">*</span></label><input id="tl-date" appDate [max]="today" [ngModel]="date()" (ngModelChange)="date.set($event)" /></div>
          <div class="field"><label for="tl-account">Chi từ <span class="required-mark">*</span></label>
            <select id="tl-account" [ngModel]="accountId()" (ngModelChange)="accountId.set($event)"><option value="">— Chọn —</option>@for (a of accounts(); track a.id) { <option [value]="a.id">{{ a.name }} (còn {{ money(a.balance) }})</option> }</select></div>
          @if (k === 'BAO_HIEM') {
            @for (i of insurance; track i.key) {
              <div class="field"><label [for]="'tl-' + i.key">{{ i.label }}</label><input [id]="'tl-' + i.key" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="split()[i.key]" (ngModelChange)="setSplit(i.key, $event)" /><span class="hint">Còn phải nộp {{ money(due()?.[i.key] ?? 0) }}</span></div>
            }
          }
          @if (k === 'THUE_TNCN') {
            <div class="field"><label for="tl-pit">Số thuế nộp</label><input id="tl-pit" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="pit()" (ngModelChange)="pit.set($event)" /><span class="hint">Còn phải nộp {{ money(due()?.pit ?? 0) }}</span></div>
          }
        </div>
        @if (k === 'LUONG') {
          <div class="rp-surface book-wrap">
            <table class="line-table book-table">
              <thead><tr><th scope="col">Mã</th><th scope="col">Họ tên</th><th scope="col">Tài khoản nhận</th><th scope="col" class="r">Thực lĩnh</th><th scope="col" class="r">Còn phải trả</th><th scope="col" class="r">Chi lần này</th></tr></thead>
              <tbody>
                @for (r of rows(); track r.employeeId; let i = $index) {
                  <tr><td class="code">{{ r.code }}</td><td>{{ r.name }}</td><td>{{ r.bankAccount ? r.bankAccount + ' ' + (r.bankName ?? '') : 'Tiền mặt' }}</td><td class="r num">{{ money(r.net) }}</td><td class="r num">{{ money(r.left) }}</td>
                    <td class="r"><input type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="r.pay" (ngModelChange)="setPay(i, $event)" [attr.aria-label]="'Chi cho ' + r.name" /></td></tr>
                } @empty { <tr><td class="book-none" colspan="6">{{ openRuns().length ? 'Đang tải…' : 'Không còn kỳ lương nào phải trả.' }}</td></tr> }
              </tbody>
            </table>
          </div>
          <div class="toolbar">
            <button type="button" class="btn" (click)="fill('all')">Chi hết</button>
            <button type="button" class="btn" (click)="fill('bank')">Chỉ người nhận qua ngân hàng</button>
            <button type="button" class="btn" (click)="fill('cash')">Chỉ người nhận tiền mặt</button>
            <button type="button" class="btn" [disabled]="!total()" (click)="exportBank()"><app-nav-icon name="download" />Danh sách chuyển khoản</button>
          </div>
        }
      </section>
      <div class="form-actions-bar">
        <span class="hint" role="status">Lập một phiếu chi {{ money(total()) }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="kind.set(null)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy() || !total() || !date() || !accountId()" (click)="save()"><app-nav-icon name="check" />Lập phiếu chi</button>
        </div>
      </div>
    } @else {
      <div class="filters-bar">
        <button type="button" class="filter-toggle" [attr.aria-pressed]="showCancelled()" (click)="showCancelled.set(!showCancelled())">Hiện lần chi đã huỷ</button>
        @if (canPay) {
          <button type="button" class="btn btn-primary" [disabled]="!openRuns().length" (click)="open('LUONG')"><app-nav-icon name="money-out" />Chi lương</button>
          <button type="button" class="btn" (click)="open('BAO_HIEM')">Nộp bảo hiểm</button>
          <button type="button" class="btn" (click)="open('THUE_TNCN')">Nộp thuế TNCN</button>
        }
      </div>
      <app-data-table [columns]="columns" [rows]="visible()" [actions]="canCancel ? actions() : undefined" emptyTitle="Chưa chi lương lần nào" emptyHint="Chốt bảng lương rồi bấm Chi lương để lập phiếu chi." />
    }

    <ng-template #actionsTpl let-p>
      @if (!p.isCancelled) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="cancel(p)">Huỷ</button> }
    </ng-template>
  `,
  styles: [`.amount-input { text-align: right; }`],
})
export class PayrollPaymentsComponent {
  private readonly svc = inject(AccountingService);
  private readonly cash = inject(CashOpsService);
  private readonly store = inject(DataStore);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  /** Đã chi hoặc huỷ: bảng lương cần đọc lại số đã chi. */
  readonly changed = output<void>();
  readonly money = formatVnd;
  readonly month = monthText;
  readonly kindLabel = KIND;
  readonly insurance = INSURANCE;
  readonly today = isoDay(new Date());
  readonly canPay = this.auth.can('voucher.create_payment');
  readonly canCancel = this.auth.can('voucher.cancel');

  readonly due = signal<PayrollDue | null>(null);
  readonly payments = signal<PayrollPaymentView[]>([]);
  readonly runs = signal<PayrollRunSummary[]>([]);
  readonly showCancelled = signal(false);
  readonly visible = computed(() => this.payments().filter((p) => this.showCancelled() || !p.isCancelled));
  readonly openRuns = computed(() => this.runs().filter((r) => r.net - r.paid > 0).sort((a, b) => b.period.localeCompare(a.period)));
  readonly salaryLeft = computed(() => this.runs().reduce((s, r) => s + r.net - r.paid, 0));
  readonly insuranceDue = computed(() => { const d = this.due(); return d ? d.bhxh + d.bhyt + d.bhtn + d.kpcd : 0; });
  readonly accounts = computed(() => this.store.cashAccounts().filter((a) => a.isActive !== false && !a.currency));

  readonly kind = signal<PayrollPaymentKind | null>(null);
  readonly period = signal('');
  readonly date = signal(this.today);
  readonly accountId = signal('');
  readonly rows = signal<PayRow[]>([]);
  readonly split = signal<Record<InsuranceKey, number | null>>({ bhxh: 0, bhyt: 0, bhtn: 0, kpcd: 0 });
  readonly pit = signal<number | null>(0);
  readonly busy = signal(false);
  readonly total = computed(() => {
    const s = this.split();
    return this.kind() === 'LUONG' ? this.rows().reduce((t, r) => t + (r.pay ?? 0), 0) : this.kind() === 'BAO_HIEM' ? INSURANCE.reduce((t, i) => t + (s[i.key] ?? 0), 0) : (this.pit() ?? 0);
  });

  private readonly actionsRef = viewChild<TemplateRef<{ $implicit: PayrollPaymentView }>>('actionsTpl');
  readonly actions = computed(() => this.actionsRef());
  readonly columns: DataTableColumn<PayrollPaymentView>[] = [
    { key: 'date', label: 'Ngày', format: (p) => formatDay(p.date), mono: true },
    { key: 'kind', label: 'Nội dung', format: (p) => KIND[p.kind] + (p.period ? ` ${monthText(p.period)}, ${p.lines.length} người` : '') },
    { key: 'voucherCode', label: 'Phiếu chi', copy: true },
    { key: 'amount', label: 'Số tiền', align: 'right', format: (p) => formatVnd(p.amount) },
    { key: 'createdBy', label: 'Người lập' },
    { key: 'status', label: 'Trạng thái', format: (p) => (p.isCancelled ? 'Đã huỷ' : 'Đã chi'), badge: (p) => (p.isCancelled ? 'badge-muted' : 'badge-success') },
  ];

  constructor() { void this.load(); }

  async load() {
    try {
      const [p, runs] = await Promise.all([this.svc.payrollPayments(), this.svc.payrollRuns()]);
      this.due.set(p.due); this.payments.set(p.payments); this.runs.set(runs);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  open(kind: PayrollPaymentKind) {
    const d = this.due();
    const left = (n?: number) => Math.max(0, n ?? 0);
    this.date.set(this.today);
    this.accountId.set('');
    this.split.set({ bhxh: left(d?.bhxh), bhyt: left(d?.bhyt), bhtn: left(d?.bhtn), kpcd: left(d?.kpcd) });
    this.pit.set(left(d?.pit));
    this.kind.set(kind);
    if (kind === 'LUONG') void this.setPeriod(this.openRuns()[0].period);
  }

  async setPeriod(period: string) {
    this.period.set(period);
    this.rows.set([]);
    try {
      const run = await this.svc.payrollRunDetail(period);
      if (this.period() !== period) return;
      this.rows.set(run.rows.map((r) => ({ ...r, left: r.net - (r.paid ?? 0) })).filter((r) => r.left > 0).map((r) => ({ ...r, pay: r.left })));
    } catch (e) { this.toast.error(errorText(e)); }
  }

  setPay(i: number, pay: number | null) { this.rows.update((l) => l.map((r, x) => (x === i ? { ...r, pay } : r))); }
  setSplit(key: InsuranceKey, v: number | null) { this.split.update((s) => ({ ...s, [key]: v })); }
  fill(who: 'all' | 'bank' | 'cash') { this.rows.update((l) => l.map((r) => ({ ...r, pay: who === 'all' || !!r.bankAccount === (who === 'bank') ? r.left : null }))); }

  async save() {
    const kind = this.kind();
    if (!kind || this.busy()) return;
    this.busy.set(true);
    const s = this.split();
    const dto: PayrollPaymentInput = {
      kind, date: this.date(), accountId: this.accountId(),
      ...(kind === 'LUONG' ? { period: this.period(), lines: this.rows().filter((r) => r.pay).map((r) => ({ employeeId: r.employeeId, amount: r.pay! })) }
        : kind === 'BAO_HIEM' ? { bhxh: s.bhxh ?? 0, bhyt: s.bhyt ?? 0, bhtn: s.bhtn ?? 0, kpcd: s.kpcd ?? 0 } : { amount: this.pit() ?? 0 }),
    };
    try {
      const p = await this.svc.payPayroll(dto);
      this.toast.success(`${KIND[kind]}: đã lập phiếu chi ${p.voucherCode}.`);
      this.kind.set(null);
      await this.after(p.voucherCode);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  private async after(voucherCode: string) {
    await Promise.all([this.load(), this.cash.refreshCount(voucherCode)]);
    this.changed.emit();
  }

  async cancel(p: PayrollPaymentView) {
    const done = await this.dialogs.form({
      title: `Huỷ ${KIND[p.kind].toLowerCase()} ${formatVnd(p.amount)}?`, message: `Phiếu chi ${p.voucherCode} huỷ theo, tiền trở lại quỹ và bút toán được đảo.`, confirmLabel: 'Huỷ lần chi', cancelLabel: 'Không huỷ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }], run: (v) => this.svc.cancelPayrollPayment(p.id, v['reason'] || undefined),
    });
    if (!done) return;
    this.toast.success(`Đã huỷ, phiếu chi ${p.voucherCode} không còn tính vào quỹ.`);
    await this.after(p.voucherCode);
  }

  async exportBank() {
    const period = monthText(this.period());
    try {
      await downloadWorkbook(exportFileName(`Chuyển lương ${this.period()}`), [{
        name: 'Chuyển lương', columns: [{ header: 'STT', width: 6 }, { header: 'Người nhận', width: 30 }, { header: 'Số tài khoản', width: 20 }, { header: 'Ngân hàng', width: 26 }, { header: 'Số tiền', width: 16, numFmt: '#,##0' }, { header: 'Nội dung', width: 30 }],
        rows: this.rows().filter((r) => r.pay && r.bankAccount).map((r, i) => [i + 1, r.name, r.bankAccount!, r.bankName ?? '', r.pay, `Lương tháng ${period}`]),
      }]);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
