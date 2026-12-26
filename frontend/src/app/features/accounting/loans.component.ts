/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { LoanEntryView, LoanState, LoanView } from '../../core/models/finance.models';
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
import { CashOpsService } from '../cash-ops/cash-ops.service';

const STATE: Record<LoanState, { label: string; badge: string }> = {
  CHUA_GIAI_NGAN: { label: 'Chưa giải ngân', badge: 'badge-muted' }, DANG_VAY: { label: 'Đang vay', badge: 'badge-success' }, QUA_HAN: { label: 'Quá hạn', badge: 'badge-danger' },
  DA_TAT_TOAN: { label: 'Đã tất toán', badge: 'badge-muted' }, DA_HUY: { label: 'Đã huỷ', badge: 'badge-muted' },
};
interface TermsForm {
  lender: string; contractNo: string; startDate: string; dueDate: string; limitAmount: number | null; annualRate: number | null; dayBasis: 365 | 360; interestDay: number | null;
  openingPrincipal: number | null; openingDate: string; note: string;
}
interface MoveForm { kind: 'draw' | 'pay'; date: string; accountId: string; principal: number | null; interest: number | null; note: string }

/** /ke-toan/khe-uoc-vay — khế ước vay (TK 341): giải ngân, trả gốc, trả lãi, dư nợ và lãi tạm tính. */
@Component({
  selector: 'app-accounting-loans',
  standalone: true,
  imports: [DataTableComponent, DateInputDirective, FormsModule, MoneyInputDirective, MonthPickerComponent, NavIconComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>{{ current() && !terms() ? 'Khế ước vay ' + current()!.code : 'Khế ước vay' }}</h1>
        <p class="subtitle">{{ current() && !terms() ? current()!.lender + (current()!.contractNo ? ' · số ' + current()!.contractNo : '') : 'Theo dõi từng khoản vay: giải ngân lập phiếu thu, trả gốc và trả lãi lập phiếu chi. Lãi tính theo dư nợ từng ngày, cuối tháng trích vào chi phí được.' }}</p>
      </div>
      @if (!terms() && !move()) {
        <div class="toolbar">
          @if (current(); as l) {
            <button type="button" class="btn" (click)="openId.set('')"><app-nav-icon name="arrow-left" />Về danh sách</button>
            @if (l.state !== 'DA_HUY') {
              @if (canManage) { <button type="button" class="btn" (click)="edit(l)"><app-nav-icon name="pencil" />Sửa điều khoản</button> }
              @if (canReceive) { <button type="button" class="btn" (click)="startMove('draw')"><app-nav-icon name="money-in" />Giải ngân</button> }
              @if (canPay) { <button type="button" class="btn btn-primary" [disabled]="!l.balance" (click)="startMove('pay')"><app-nav-icon name="money-out" />Trả nợ</button> }
            }
          } @else if (canManage) {
            <button type="button" class="btn btn-primary" (click)="edit(null)"><app-nav-icon name="plus" />Thêm khế ước</button>
          }
        </div>
      }
    </div>

    @if (terms(); as f) {
      <section class="card section-block" aria-labelledby="kuv-form">
        <h2 id="kuv-form" class="form-section-title">{{ current() ? 'Sửa điều khoản ' + current()!.code : 'Khế ước mới' }}</h2>
        <div class="form-grid-3">
          <div class="field span-2"><label for="kuv-lender">Bên cho vay <span class="required-mark">*</span></label><input id="kuv-lender" type="text" maxlength="200" placeholder="VD: Ngân hàng ABC, chi nhánh Hà Tĩnh" [ngModel]="f.lender" (ngModelChange)="patchTerms({ lender: $event })" /></div>
          <div class="field"><label for="kuv-no">Số hợp đồng, khế ước</label><input id="kuv-no" type="text" class="num" maxlength="60" [ngModel]="f.contractNo" (ngModelChange)="patchTerms({ contractNo: $event })" /></div>
          <div class="field"><label for="kuv-start">Ngày vay <span class="required-mark">*</span></label><input id="kuv-start" appDate [disabled]="locked()" [ngModel]="f.startDate" (ngModelChange)="patchTerms({ startDate: $event })" /></div>
          <div class="field"><label for="kuv-due">Ngày đáo hạn <span class="required-mark">*</span></label><input id="kuv-due" appDate [min]="f.startDate" [ngModel]="f.dueDate" (ngModelChange)="patchTerms({ dueDate: $event })" /></div>
          <div class="field"><label for="kuv-limit">Hạn mức <span class="required-mark">*</span></label><input id="kuv-limit" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="f.limitAmount" (ngModelChange)="patchTerms({ limitAmount: $event })" /></div>
          <div class="field"><label for="kuv-rate">Lãi suất (% một năm) <span class="required-mark">*</span></label><input id="kuv-rate" type="number" class="num" min="0" max="100" step="0.01" [ngModel]="f.annualRate" (ngModelChange)="patchTerms({ annualRate: $event })" /><span class="hint">Đổi lãi suất thì áp dụng cho phần lãi chưa trả.</span></div>
          <div class="field">
            <span class="field-label" id="kuv-basis">Số ngày tính lãi một năm</span>
            <div class="segmented" role="group" aria-labelledby="kuv-basis">
              <button type="button" [attr.aria-pressed]="f.dayBasis === 365" (click)="patchTerms({ dayBasis: 365 })">365 ngày</button>
              <button type="button" [attr.aria-pressed]="f.dayBasis === 360" (click)="patchTerms({ dayBasis: 360 })">360 ngày</button>
            </div>
          </div>
          <div class="field"><label for="kuv-iday">Ngày trả lãi hằng tháng</label><input id="kuv-iday" type="number" class="num" min="1" max="31" step="1" placeholder="VD: 25" [ngModel]="f.interestDay" (ngModelChange)="patchTerms({ interestDay: $event })" /><span class="hint">Dùng cho dự báo dòng tiền. Bỏ trống nếu trả lãi cùng gốc khi đáo hạn.</span></div>
          <div class="field"><label for="kuv-note">Ghi chú</label><input id="kuv-note" type="text" maxlength="500" placeholder="VD: Tài sản thế chấp" [ngModel]="f.note" (ngModelChange)="patchTerms({ note: $event })" /></div>
        </div>
        <h3 class="form-section-title">Khoản vay có từ trước khi dùng phần mềm</h3>
        <div class="form-grid-3">
          <div class="field"><label for="kuv-open">Gốc còn nợ mang sang</label><input id="kuv-open" type="text" appMoney [disabled]="locked()" class="num amount-input" placeholder="0" [ngModel]="f.openingPrincipal" (ngModelChange)="patchTerms({ openingPrincipal: $event })" /></div>
          <div class="field"><label for="kuv-open-date">Đã trả lãi đến ngày</label><input id="kuv-open-date" appDate [disabled]="locked()" [max]="today" [ngModel]="f.openingDate" (ngModelChange)="patchTerms({ openingDate: $event })" /></div>
        </div>
        <p class="form-note">{{ locked() ? 'Đã có giải ngân, trả nợ hoặc trích lãi nên ngày vay và phần này không đổi được. ' : '' }}Số gốc mang sang chỉ để tính dư nợ và lãi, không lập phiếu và không ghi sổ. Số dư TK 341 nhập ở Số dư đầu kỳ.</p>
      </section>
      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && termsIssue()" role="status">{{ attempted() && termsIssue() ? termsIssue() : 'Điền thông tin rồi bấm Lưu' }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="terms.set(null)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="saveTerms()"><app-nav-icon name="check" />Lưu khế ước</button>
        </div>
      </div>
    } @else if (current(); as l) {
      <dl class="list-totals">
        <div><dt>Còn nợ gốc</dt><dd class="num" [class.text-danger]="l.state === 'QUA_HAN'">{{ money(l.balance) }}</dd></div>
        <div><dt>Lãi tạm tính đến hôm nay</dt><dd class="num">{{ money(l.accrued) }}</dd></div>
        @if (l.accruedUnpaid) { <div><dt>Lãi đã trích, chưa trả</dt><dd class="num">{{ money(l.accruedUnpaid) }}</dd></div> }
        <div><dt>Lãi đã trả</dt><dd class="num">{{ money(l.interestPaid) }}</dd></div>
        <div><dt>Đáo hạn</dt><dd class="num">{{ day(l.dueDate) }}</dd></div>
        <div><dt>Lãi suất</dt><dd class="num">{{ rate(l.annualRate) }}%/năm</dd></div>
        <div><dt>Hạn mức</dt><dd class="num">{{ money(l.limitAmount) }}</dd></div>
        <div><dt>Trả lãi</dt><dd class="num">{{ l.interestDay ? 'Ngày ' + l.interestDay + ' hằng tháng' : 'Khi đáo hạn' }}</dd></div>
      </dl>
      @if (l.note) { <p class="form-note">{{ l.note }}</p> }

      @if (move(); as m) {
        <section class="card section-block" aria-labelledby="kuv-move">
          <h2 id="kuv-move" class="form-section-title">{{ m.kind === 'draw' ? 'Giải ngân' : 'Trả nợ vay' }}</h2>
          <div class="form-grid-3">
            <div class="field"><label for="kuv-date">Ngày <span class="required-mark">*</span></label><input id="kuv-date" appDate [max]="today" [ngModel]="m.date" (ngModelChange)="setMoveDate($event)" /></div>
            <div class="field span-2"><label for="kuv-account">{{ m.kind === 'draw' ? 'Tiền vào quỹ' : 'Trả từ quỹ' }} <span class="required-mark">*</span></label>
              <select id="kuv-account" [ngModel]="m.accountId" (ngModelChange)="patchMove({ accountId: $event })"><option value="">— Chọn —</option>@for (a of accounts(); track a.id) { <option [value]="a.id">{{ a.name }} (còn {{ money(a.balance) }})</option> }</select></div>
            <div class="field"><label for="kuv-principal">{{ m.kind === 'draw' ? 'Số tiền giải ngân' : 'Trả gốc' }}</label><input id="kuv-principal" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="m.principal" (ngModelChange)="patchMove({ principal: $event })" />
              <span class="hint">{{ m.kind === 'draw' ? 'Còn vay thêm được ' + money(l.limitAmount - l.balance) : 'Còn nợ gốc ' + money(l.balance) }}</span></div>
            @if (m.kind === 'pay') {
              <div class="field"><label for="kuv-interest">Trả lãi</label><input id="kuv-interest" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="m.interest" (ngModelChange)="patchMove({ interest: $event })" />
                <span class="hint">{{ interestHint() }}</span></div>
            }
            <div class="field"><label for="kuv-mnote">Ghi chú</label><input id="kuv-mnote" type="text" maxlength="300" [ngModel]="m.note" (ngModelChange)="patchMove({ note: $event })" /></div>
          </div>
        </section>
        <div class="form-actions-bar">
          <span class="hint" role="status">{{ m.kind === 'draw' ? 'Lập một phiếu thu ' + money(m.principal ?? 0) : 'Tổng trả ' + money((m.principal ?? 0) + (m.interest ?? 0)) + ', gốc và lãi là hai phiếu chi riêng' }}</span>
          <div class="form-actions">
            <button type="button" class="btn" (click)="move.set(null)">Huỷ</button>
            <button type="button" class="btn btn-primary" [disabled]="busy() || !m.date || !m.accountId || !((m.principal ?? 0) + (m.interest ?? 0))" (click)="saveMove()"><app-nav-icon name="check" />{{ m.kind === 'draw' ? 'Lập phiếu thu' : 'Lập phiếu chi' }}</button>
          </div>
        </div>
      } @else {
        @if (l.accruals.length) { <p class="form-note">Đã trích lãi vào chi phí đến hết ngày {{ day(l.accruals.at(-1)!.to) }}. Giải ngân, trả nợ từ ngày đó trở đi; muốn ghi ngày sớm hơn thì huỷ trích lãi trước.</p> }
        <app-data-table [columns]="entryColumns" [rows]="l.entries" [actions]="canCancel ? entryActions() : undefined" emptyTitle="Chưa có lần giải ngân, trả nợ nào" emptyHint="Bấm Giải ngân khi tiền vay về tài khoản." />
      }
    } @else {
      <div class="filters-bar">
        <button type="button" class="filter-toggle" [attr.aria-pressed]="showClosed()" (click)="showClosed.set(!showClosed())">Hiện khoản đã tất toán, đã huỷ</button>
        @if (canManage && open().length) {
          <label class="filter-label" for="kuv-period">Trích lãi tháng</label>
          <app-month-picker inputId="kuv-period" ariaLabel="Tháng trích lãi" [(value)]="period" />
          <button type="button" class="btn" [disabled]="busy()" (click)="accrue()">Trích lãi</button>
          @if (lastAccrued()) { <button type="button" class="btn btn-danger-ghost" (click)="undoAccrual()">Huỷ trích tháng {{ monthText(lastAccrued()) }}</button> }
        }
      </div>
      @if (open().length) {
        <dl class="list-totals">
          <div><dt>Còn nợ gốc</dt><dd class="num">{{ money(total('balance')) }}</dd></div>
          <div><dt>Lãi tạm tính đến hôm nay</dt><dd class="num">{{ money(total('accrued')) }}</dd></div>
          @if (total('accruedUnpaid')) { <div><dt>Lãi đã trích, chưa trả</dt><dd class="num">{{ money(total('accruedUnpaid')) }}</dd></div> }
          @if (overdue()) { <div><dt>Quá hạn</dt><dd class="num text-danger">{{ money(overdue()) }}</dd></div> }
        </dl>
      }
      <app-data-table [columns]="columns" [rows]="visible()" [actions]="actions()" emptyTitle="Chưa có khế ước vay" [emptyHint]="loans().length ? 'Các khoản vay đều đã tất toán hoặc đã huỷ.' : 'Thêm khế ước để theo dõi dư nợ, lãi và ngày đáo hạn.'" />
    }

    <ng-template #actionsTpl let-l>
      <span class="row-actions">
        <button type="button" class="btn row-act-btn" (click)="openId.set(l.id)">Mở</button>
        @if (canManage && l.state !== 'DA_HUY' && !started(l)) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="cancelLoan(l)">Huỷ</button> }
      </span>
    </ng-template>
    <ng-template #entryActionsTpl let-e>
      @if (!e.isCancelled) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="cancelEntry(e)">Huỷ</button> }
    </ng-template>
  `,
  styles: [`.amount-input { text-align: right; } .filter-label { font-size: var(--text-sm); color: var(--color-muted); }`],
})
export class AccountingLoansComponent {
  private readonly svc = inject(FinanceService);
  private readonly cash = inject(CashOpsService);
  private readonly store = inject(DataStore);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly rate = (r: number) => r.toLocaleString('vi-VN', { maximumFractionDigits: 3 });
  readonly today = isoDay(new Date());
  readonly canManage = this.auth.can('accounting.manual');
  readonly canReceive = this.canManage && this.auth.can('voucher.create_receipt');
  readonly canPay = this.canManage && this.auth.can('voucher.create_payment');
  readonly canCancel = this.canManage && this.auth.can('voucher.cancel');

  readonly loans = signal<LoanView[]>([]);
  readonly showClosed = signal(false);
  readonly open = computed(() => this.loans().filter((l) => l.state !== 'DA_TAT_TOAN' && l.state !== 'DA_HUY'));
  readonly visible = computed(() => (this.showClosed() ? this.loans() : this.open()));
  readonly total = (key: 'balance' | 'accrued' | 'accruedUnpaid') => this.open().reduce((s, l) => s + l[key], 0);
  readonly overdue = computed(() => this.open().filter((l) => l.state === 'QUA_HAN').reduce((s, l) => s + l.balance, 0));
  readonly openId = signal('');
  /** Tháng trích lãi: mặc định tháng trước, vì tháng này chưa hết. */
  period = isoDay(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)).slice(0, 7);
  readonly monthText = (p: string) => p.split('-').reverse().join('/');
  readonly lastAccrued = computed(() => this.loans().reduce((m, l) => { const p = l.accruals.at(-1)?.period ?? ''; return p > m ? p : m; }, ''));
  readonly current = computed(() => this.loans().find((l) => l.id === this.openId()));
  readonly accounts = computed(() => this.store.cashAccounts().filter((a) => a.isActive !== false && !a.currency));

  readonly started = (l: LoanView) => l.entries.some((e) => !e.isCancelled) || l.accruals.length > 0;
  readonly locked = computed(() => { const l = this.current(); return !!l && this.started(l); });
  readonly terms = signal<TermsForm | null>(null);
  readonly move = signal<MoveForm | null>(null);
  readonly interestHint = signal('');
  readonly attempted = signal(false);
  readonly busy = signal(false);
  private seq = 0;

  private readonly actionsRef = viewChild<TemplateRef<{ $implicit: LoanView }>>('actionsTpl');
  private readonly entryRef = viewChild<TemplateRef<{ $implicit: LoanEntryView }>>('entryActionsTpl');
  readonly actions = computed(() => this.actionsRef());
  readonly entryActions = computed(() => this.entryRef());
  readonly columns: DataTableColumn<LoanView>[] = [
    { key: 'code', label: 'Mã', copy: true },
    { key: 'lender', label: 'Bên cho vay' },
    { key: 'contractNo', label: 'Số khế ước', mono: true },
    { key: 'dueDate', label: 'Đáo hạn', format: (l) => formatDay(l.dueDate), mono: true },
    { key: 'annualRate', label: 'Lãi suất', align: 'right', format: (l) => `${this.rate(l.annualRate)}%` },
    { key: 'balance', label: 'Còn nợ gốc', align: 'right', format: (l) => formatVnd(l.balance) },
    { key: 'accrued', label: 'Lãi tạm tính', align: 'right', format: (l) => formatVnd(l.accrued) },
    { key: 'state', label: 'Trạng thái', format: (l) => STATE[l.state].label, badge: (l) => STATE[l.state].badge },
  ];
  readonly entryColumns: DataTableColumn<LoanEntryView>[] = [
    { key: 'date', label: 'Ngày', format: (e) => formatDay(e.date), mono: true },
    { key: 'kind', label: 'Nội dung', format: (e) => (e.kind === 'GIAI_NGAN' ? 'Giải ngân' : e.principal && e.interest ? 'Trả gốc và lãi' : e.principal ? 'Trả gốc' : 'Trả lãi') },
    { key: 'principal', label: 'Gốc', align: 'right', format: (e) => (e.principal ? formatVnd(e.principal) : '') },
    { key: 'interest', label: 'Lãi', align: 'right', format: (e) => (e.interest ? formatVnd(e.interest) : '') },
    { key: 'balance', label: 'Còn nợ gốc', align: 'right', format: (e) => (e.isCancelled || e.balance == null ? '' : formatVnd(e.balance)) },
    { key: 'vouchers', label: 'Phiếu', format: (e) => [e.voucherCode, e.interestVoucherCode].filter(Boolean).join(', '), mono: true },
    { key: 'note', label: 'Ghi chú', format: (e) => e.note ?? '' },
    { key: 'status', label: 'Trạng thái', format: (e) => (e.isCancelled ? 'Đã huỷ' : 'Đã ghi'), badge: (e) => (e.isCancelled ? 'badge-muted' : 'badge-success') },
  ];
  readonly termsIssue = computed(() => {
    const f = this.terms();
    if (!f) return '';
    if (!f.lender.trim()) return 'Nhập bên cho vay.';
    if (!f.startDate || !f.dueDate) return 'Nhập ngày vay và ngày đáo hạn.';
    if (f.dueDate < f.startDate) return 'Ngày đáo hạn không được trước ngày vay.';
    if (!((f.limitAmount ?? 0) > 0)) return 'Nhập hạn mức lớn hơn 0.';
    if (f.annualRate === null || f.annualRate < 0 || f.annualRate > 100) return 'Nhập lãi suất từ 0 đến 100.';
    if (f.interestDay !== null && !(Number.isInteger(f.interestDay) && f.interestDay >= 1 && f.interestDay <= 31)) return 'Ngày trả lãi hằng tháng từ 1 đến 31.';
    if ((f.openingPrincipal ?? 0) > 0 && !f.openingDate) return 'Nhập ngày đã trả lãi đến cho khoản gốc mang sang.';
    return '';
  });

  constructor() { void this.load(); }

  async load() {
    try { this.loans.set(await this.svc.loans()); } catch (e) { this.toast.error(errorText(e)); }
  }

  edit(l: LoanView | null) {
    this.attempted.set(false);
    this.openId.set(l?.id ?? '');
    this.terms.set({
      lender: l?.lender ?? '', contractNo: l?.contractNo ?? '', startDate: l?.startDate ?? this.today, dueDate: l?.dueDate ?? '', limitAmount: l?.limitAmount ?? null,
      annualRate: l?.annualRate ?? null, dayBasis: l?.dayBasis === 360 ? 360 : 365, interestDay: l?.interestDay ?? null, openingPrincipal: l?.openingPrincipal || null, openingDate: l?.openingDate ?? '', note: l?.note ?? '',
    });
  }

  patchTerms(p: Partial<TermsForm>) { this.terms.update((f) => f && { ...f, ...p }); }
  patchMove(p: Partial<MoveForm>) { this.move.update((m) => m && { ...m, ...p }); }

  async saveTerms() {
    this.attempted.set(true);
    const f = this.terms();
    if (!f || this.termsIssue() || this.busy()) return;
    this.busy.set(true);
    const opening = f.openingPrincipal ?? 0;
    const dto = {
      lender: f.lender.trim(), contractNo: f.contractNo.trim() || undefined, startDate: f.startDate, dueDate: f.dueDate, limitAmount: f.limitAmount!, annualRate: Number(f.annualRate), dayBasis: f.dayBasis, interestDay: f.interestDay ?? undefined,
      openingPrincipal: opening, openingDate: opening ? f.openingDate : undefined, note: f.note.trim() || undefined,
    };
    const old = this.current();
    try {
      const l = await (old ? this.svc.updateLoan(old.id, dto) : this.svc.createLoan(dto));
      this.toast.success(old ? `Đã lưu điều khoản ${l.code}.` : `Đã thêm khế ước ${l.code}.`);
      await this.load();
      this.openId.set(l.id);
      this.terms.set(null);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  startMove(kind: 'draw' | 'pay') {
    this.move.set({ kind, date: '', accountId: '', principal: null, interest: null, note: '' });
    void this.setMoveDate(this.today);
  }

  /** Đổi ngày trả thì gợi ý lại tiền lãi tính đến ngày đó. */
  async setMoveDate(date: string) {
    this.patchMove({ date });
    const l = this.current();
    if (!l || this.move()?.kind !== 'pay' || !date) return;
    const seq = ++this.seq;
    this.interestHint.set('Đang tính lãi…');
    try {
      const i = await this.svc.loanInterest(l.id, date);
      if (seq !== this.seq) return;
      this.patchMove({ interest: i.amount || null });
      this.interestHint.set(i.from ? `Lãi từ ${formatDay(i.from)} đến ${formatDay(i.to)}: ${formatVnd(i.amount)}` : 'Chưa có dư nợ để tính lãi');
    } catch (e) { if (seq === this.seq) this.interestHint.set(errorText(e)); }
  }

  async saveMove() {
    const l = this.current(), m = this.move();
    if (!l || !m || this.busy()) return;
    this.busy.set(true);
    const base = { date: m.date, accountId: m.accountId, note: m.note.trim() || undefined };
    try {
      const r = await (m.kind === 'draw' ? this.svc.drawLoan(l.id, { ...base, amount: m.principal ?? 0 }) : this.svc.payLoan(l.id, { ...base, principal: m.principal ?? 0, interest: m.interest ?? 0 }));
      const had = new Set(l.entries.map((e) => e.id)), made = r.entries.find((e) => !had.has(e.id));
      this.move.set(null);
      this.toast.success(`${m.kind === 'draw' ? 'Đã giải ngân' : 'Đã trả nợ'}, còn nợ gốc ${formatVnd(r.balance)}.`);
      await Promise.all([this.load(), this.cash.refreshCount(made?.voucherCode, made?.interestVoucherCode)]);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async accrue() {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const r = await this.svc.accrueInterest(this.period);
      this.toast.success(`Đã trích lãi tháng ${this.monthText(this.period)} của ${r.count} khế ước: ${formatVnd(r.total)} vào chi phí.`);
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async undoAccrual() {
    const period = this.lastAccrued(), month = this.monthText(period);
    const done = await this.dialogs.form({
      title: `Huỷ trích lãi tháng ${month}?`, message: 'Bút toán trích lãi được đảo. Sau đó trích lại được.', confirmLabel: 'Huỷ trích lãi', cancelLabel: 'Không huỷ', tone: 'danger', fields: [], run: () => this.svc.undoAccrual(period),
    });
    if (!done) return;
    this.toast.success(`Đã huỷ trích lãi tháng ${month}.`);
    await this.load();
  }

  async cancelEntry(e: LoanEntryView) {
    const codes = [e.voucherCode, e.interestVoucherCode].filter(Boolean).join(', ');
    const done = await this.dialogs.form({
      title: `Huỷ ${e.kind === 'GIAI_NGAN' ? 'lần giải ngân' : 'lần trả nợ'} ngày ${formatDay(e.date)}?`, message: `Phiếu ${codes} huỷ theo, bút toán được đảo, dư nợ và lãi tính lại.`,
      confirmLabel: 'Huỷ lần này', cancelLabel: 'Không huỷ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }], run: (v) => this.svc.cancelLoanEntry(e.id, v['reason'] || undefined),
    });
    if (!done) return;
    this.toast.success(`Đã huỷ phiếu ${codes}.`);
    await Promise.all([this.load(), this.cash.refreshCount(e.voucherCode, e.interestVoucherCode)]);
  }

  async cancelLoan(l: LoanView) {
    const done = await this.dialogs.form({
      title: `Huỷ khế ước ${l.code}?`, message: 'Khế ước chưa có phiếu nào nên sổ sách không đổi.', confirmLabel: 'Huỷ khế ước', cancelLabel: 'Không huỷ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }], run: (v) => this.svc.cancelLoan(l.id, v['reason'] || undefined),
    });
    if (!done) return;
    this.toast.success(`Đã huỷ khế ước ${l.code}.`);
    await this.load();
  }
}
