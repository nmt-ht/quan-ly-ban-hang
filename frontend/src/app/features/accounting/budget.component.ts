/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { Account } from '../../core/models/domain.models';
import { BudgetRow, BudgetView } from '../../core/models/finance.models';
import { AccountingService } from '../../core/services/accounting.service';
import { AuthService } from '../../core/services/auth.service';
import { FinanceService } from '../../core/services/finance.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { isoDay } from '../../shared/period';

const MONTHS = Array.from({ length: 12 }, (_, i) => i);
interface Line { accountCode: string; name: string; months: (number | null)[] }
const sum = (list: (number | null)[], to = 12) => list.slice(0, to).reduce<number>((s, x) => s + (x ?? 0), 0);

/** /ke-toan/ngan-sach — dự toán từng tháng theo tài khoản doanh thu, chi phí, so với phát sinh trên sổ cái. */
@Component({
  selector: 'app-accounting-budget',
  standalone: true,
  imports: [FormsModule, MoneyInputDirective, NavIconComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Ngân sách</h1>
        <p class="subtitle">Dự toán doanh thu, chi phí từng tháng và so với số đã ghi sổ. Khoản chi vượt dự toán luỹ kế năm nay sẽ hiện trong Thông báo.</p>
      </div>
      @if (canEdit && !editing() && data()) {
        <div class="toolbar"><button type="button" class="btn btn-primary" (click)="edit()"><app-nav-icon name="pencil" />{{ planned().length ? 'Sửa dự toán' : 'Lập dự toán' }}</button></div>
      }
    </div>

    @if (editing()) {
      <section class="card section-block" aria-labelledby="ns-form">
        <h2 id="ns-form" class="form-section-title">Dự toán năm {{ year() }}</h2>
        <div class="filters-bar">
          <select aria-label="Tài khoản thêm vào dự toán" [ngModel]="''" (ngModelChange)="add($event)">
            <option value="">Thêm tài khoản…</option>
            @for (a of addable(); track a.code) { <option [value]="a.code">{{ a.code }} {{ a.name }}</option> }
          </select>
          <button type="button" class="btn" [disabled]="busy()" (click)="fromLastYear()"><app-nav-icon name="history" />Lấy số thực hiện năm {{ year() - 1 }}</button>
        </div>
        <div class="rp-surface book-wrap">
          <table class="line-table book-table">
            <thead><tr><th scope="col">Tài khoản</th>@for (m of months; track m) { <th scope="col" class="r">T{{ m + 1 }}</th> }<th scope="col" class="r">Cả năm</th><th scope="col"><span class="visually-hidden">Thao tác</span></th></tr></thead>
            <tbody>
              @for (l of lines(); track l.accountCode; let i = $index) {
                <tr>
                  <td class="account-col"><span class="code">{{ l.accountCode }}</span> {{ l.name }}</td>
                  @for (m of months; track m) { <td class="r"><input type="text" appMoney class="num month-input" placeholder="0" [ngModel]="l.months[m]" (ngModelChange)="set(i, m, $event)" [attr.aria-label]="l.accountCode + ' tháng ' + (m + 1)" /></td> }
                  <td class="r num">{{ money(total(l.months)) }}</td>
                  <td><span class="row-actions">
                    <button type="button" class="btn row-act-btn" [disabled]="!l.months[0]" (click)="spread(i)">Như tháng 1</button>
                    <button type="button" class="icon-action" (click)="remove(i)" [attr.aria-label]="'Bỏ ' + l.accountCode" title="Bỏ dòng"><app-nav-icon name="trash" /></button>
                  </span></td>
                </tr>
              } @empty { <tr><td class="book-none" [attr.colspan]="15">Chọn tài khoản để thêm dòng, hoặc lấy số thực hiện năm trước.</td></tr> }
            </tbody>
          </table>
        </div>
        <p class="form-note">Dự toán ở tài khoản tổng hợp (VD: 642) so với phát sinh của cả các tài khoản chi tiết bên dưới.</p>
      </section>
      <div class="form-actions-bar">
        <span class="hint" role="status">{{ lines().length }} khoản. Lưu sẽ thay toàn bộ dự toán năm {{ year() }}.</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="editing.set(false)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="save()"><app-nav-icon name="check" />Lưu dự toán</button>
        </div>
      </div>
    } @else {
      <div class="filters-bar">
        <input type="number" class="year-input" aria-label="Năm" min="2000" max="2100" [value]="year()" (change)="setYear(+$any($event.target).value)" />
        <div class="segmented" role="group" aria-label="Khoảng so sánh">
          <button type="button" [attr.aria-pressed]="scope() === 'to'" (click)="scope.set('to')">{{ toLabel() }}</button>
          <button type="button" [attr.aria-pressed]="scope() === 'month'" (click)="scope.set('month')">Từng tháng</button>
        </div>
        @if (scope() === 'month') {
          <select aria-label="Tháng" [ngModel]="at()" (ngModelChange)="at.set(+$event)">@for (m of months; track m) { <option [ngValue]="m">Tháng {{ m + 1 }}</option> }</select>
        }
      </div>

      @if (data(); as d) {
        @if (d.overspent.length) {
          <div class="notice is-error" role="status">Vượt dự toán luỹ kế: {{ overspentText() }}.</div>
        }
        @for (side of sides; track side.key) {
          @if (rowsOf(side.key); as rows) {
            @if (rows.length) {
              <section [attr.aria-labelledby]="'ns-' + side.key">
                <h2 [id]="'ns-' + side.key" class="form-section-title">{{ side.label }}</h2>
                <div class="rp-surface book-wrap">
                  <table class="book-table">
                    <thead><tr><th scope="col">Tài khoản</th><th scope="col" class="r">Dự toán</th><th scope="col" class="r">Thực hiện</th><th scope="col" class="r">{{ side.key === 'CHI' ? 'Còn được chi' : 'Còn thiếu' }}</th><th scope="col" class="r">Đạt</th><th scope="col" class="r">Dự toán cả năm</th></tr></thead>
                    <tbody>
                      @for (r of rows; track r.accountCode) {
                        <tr>
                          <td class="account-col"><span class="code">{{ r.accountCode }}</span> {{ r.name }}</td>
                          <td class="r num" [class.is-zero]="!r.planned">{{ r.planned ? money(r.plan) : 'Không lập' }}</td><td class="r num">{{ money(r.actual) }}</td>
                          <td class="r num" [class.amt-neg]="side.key === 'CHI' && r.planned && r.plan < r.actual">{{ r.planned ? money(r.plan - r.actual) : '—' }}</td>
                          <td class="r num" [class.text-danger]="side.key === 'CHI' && r.planned && r.actual > r.plan">{{ r.plan > 0 ? percent(r.actual / r.plan) : '—' }}</td>
                          <td class="r num" [class.is-zero]="!r.year">{{ r.year ? money(r.year) : '—' }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </section>
            }
          }
        }
        @if (!d.rows.length) {
          <div class="rp-surface book-wrap"><table class="book-table"><tbody><tr><td class="book-none">Năm {{ year() }} chưa có dự toán và chưa có doanh thu, chi phí trên sổ.</td></tr></tbody></table></div>
        }
      }
    }
  `,
  styles: [`.account-col { min-width: 13rem; } .month-input { width: 7.25rem; text-align: right; }`],
})
export class AccountingBudgetComponent {
  private readonly svc = inject(FinanceService);
  private readonly accounting = inject(AccountingService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  readonly canEdit = inject(AuthService).can('accounting.manual');
  readonly money = formatVnd;
  readonly months = MONTHS;
  readonly total = sum;
  readonly percent = (v: number) => `${Math.round(v * 100).toLocaleString('vi-VN')}%`;
  readonly sides = [{ key: 'THU', label: 'Doanh thu, thu nhập' }, { key: 'CHI', label: 'Chi phí' }] as const;
  private readonly thisMonth = Number(isoDay(new Date()).slice(5, 7)) - 1;

  readonly year = signal(new Date().getFullYear());
  readonly data = signal<BudgetView | null>(null);
  readonly scope = signal<'to' | 'month'>('to');
  readonly at = signal(this.thisMonth);
  readonly planned = computed(() => this.data()?.rows.filter((r) => r.planned) ?? []);
  readonly toLabel = computed(() => { const m = this.data()?.month ?? 12; return m > 0 && m < 12 ? `Luỹ kế đến tháng ${m}` : 'Cả năm'; });
  readonly overspentText = computed(() => this.data()?.overspent.map((r) => `${r.name} vượt ${formatVnd(r.actual - r.plan)}`).join('; ') ?? '');
  readonly shown = computed(() => {
    const d = this.data();
    const pick = (list: number[]) => (this.scope() === 'month' ? list[this.at()] : sum(list, d?.month || 12));
    return (d?.rows ?? []).map((r: BudgetRow) => ({ ...r, plan: pick(r.plan), actual: pick(r.actual), year: sum(r.plan) }));
  });
  readonly rowsOf = (side: 'THU' | 'CHI') => this.shown().filter((r) => r.side === side);

  readonly editing = signal(false);
  readonly busy = signal(false);
  readonly lines = signal<Line[]>([]);
  readonly accounts = signal<Account[]>([]);
  /** Tài khoản còn thêm được: chưa có dòng, và không trùng cha/con với dòng đã có. */
  readonly addable = computed(() => {
    const used = this.lines().map((l) => l.accountCode);
    return this.accounts().filter((a) => (a.kind === 'DOANH_THU' || a.kind === 'CHI_PHI') && !used.some((u) => a.code.startsWith(u) || u.startsWith(a.code)));
  });
  private seq = 0;

  constructor() {
    void this.load();
    if (this.canEdit) void this.accounting.accounts().then((a) => this.accounts.set(a)).catch((e) => this.toast.error(errorText(e)));
  }

  async load() {
    const seq = ++this.seq;
    try {
      const d = await this.svc.budget(this.year());
      if (seq === this.seq) this.data.set(d);
    } catch (e) { if (seq === this.seq) { this.data.set(null); this.toast.error(errorText(e)); } }
  }

  setYear(y: number) { this.year.set(y); void this.load(); }

  edit() {
    this.lines.set(this.planned().map((r) => ({ accountCode: r.accountCode, name: r.name, months: r.plan.map((x) => x || null) })));
    this.editing.set(true);
  }

  add(code: string) {
    const a = this.accounts().find((x) => x.code === code);
    if (a) this.lines.update((l) => [...l, { accountCode: a.code, name: a.name, months: MONTHS.map(() => null) }].sort((x, y) => x.accountCode.localeCompare(y.accountCode)));
  }

  private change(i: number, months: (number | null)[]) { this.lines.update((l) => l.map((r, x) => (x === i ? { ...r, months } : r))); }
  set(i: number, m: number, v: number | null) { this.change(i, this.lines()[i].months.map((x, k) => (k === m ? v : x))); }
  spread(i: number) { this.change(i, MONTHS.map(() => this.lines()[i].months[0])); }
  remove(i: number) { this.lines.update((l) => l.filter((_, x) => x !== i)); }

  /** Lấy phát sinh từng tháng của năm trước làm dự toán; khoản có số âm (ghi giảm) thì về 0. */
  async fromLastYear() {
    if (this.lines().length && !(await this.dialogs.ask({ title: `Thay dự toán đang nhập bằng số thực hiện năm ${this.year() - 1}?`, message: 'Các dòng đang nhập bị thay hết. Chưa lưu cho tới khi bấm Lưu dự toán.', confirmLabel: 'Thay', cancelLabel: 'Không' }))) return;
    this.busy.set(true);
    try {
      const rows = (await this.svc.budget(this.year() - 1)).rows.filter((r) => r.actual.some((x) => x > 0));
      if (!rows.length) { this.toast.error(`Năm ${this.year() - 1} chưa có doanh thu, chi phí trên sổ.`); return; }
      this.lines.set(rows.map((r) => ({ accountCode: r.accountCode, name: r.name, months: r.actual.map((x) => (x > 0 ? Math.round(x) : null)) })));
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async save() {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      this.data.set(await this.svc.saveBudget(this.year(), this.lines().map((l) => ({ accountCode: l.accountCode, months: l.months.map((x) => x ?? 0) }))));
      this.editing.set(false);
      this.toast.success(`Đã lưu dự toán năm ${this.year()}.`);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }
}
