/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { CashForecastView, ForecastItemView, ForecastStep, PlannedCashInput, PlannedCashView } from '../../core/models/cash-ops.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { formatDay, isoDay } from '../../shared/period';
import { CashOpsService } from './cash-ops.service';

const HORIZONS = [{ days: 30, label: '30 ngày' }, { days: 90, label: '3 tháng' }, { days: 180, label: '6 tháng' }, { days: 365, label: '1 năm' }];
const STEPS: { value: ForecastStep; label: string }[] = [{ value: 'day', label: 'Ngày' }, { value: 'week', label: 'Tuần' }, { value: 'month', label: 'Tháng' }];
const BASIS: Record<ForecastItemView['basis'], string> = { HAN: 'Đến hạn', HEN: 'Khách hẹn', KE_HOACH: 'Kế hoạch thu nợ', QUA_HAN: 'Quá hạn, trả ngay', TU_NHAP: 'Khoản dự kiến', DON_HANG: 'Đơn chưa giao, chưa nhận' };
const GROUP: Record<ForecastItemView['group'], string> = { PHAI_THU: 'Thu nợ khách hàng', PHAI_TRA: 'Trả nhà cung cấp', KHAC: 'Thu, chi khác' };
/** Nợ quá hạn chưa có ngày thu: chỉ hiện các khách nợ nhiều nhất, xem đủ ở Phân tích tuổi nợ. */
const OVERDUE_SHOWN = 10;

const blank = (): PlannedCashInput => ({ kind: 'CHI', date: isoDay(new Date()), amount: 0, description: '', monthly: false, untilDate: '' });

/** /thu-chi/du-bao — dự báo dòng tiền: số dư các quỹ hôm nay, cộng trừ công nợ theo ngày đến hạn và các khoản dự kiến tự nhập. Chỉ xem, không ghi sổ. */
@Component({
  selector: 'app-cash-forecast',
  standalone: true,
  imports: [DateInputDirective, FormsModule, MoneyInputDirective, NavIconComponent, RouterLink],
  template: `
    <div class="page-header">
      <div>
        <h1>Dự báo dòng tiền</h1>
        <p class="subtitle">Tiền đang có, cộng nợ khách sắp trả, trừ nợ phải trả và các khoản dự kiến.</p>
      </div>
      @if (!form()) {
        <div class="toolbar">
          <button type="button" class="btn" [disabled]="!data() || exporting()" (click)="exportExcel()"><app-nav-icon name="download" />Xuất Excel</button>
          @if (canEdit()) { <button type="button" class="btn btn-primary" (click)="edit()"><app-nav-icon name="plus" />Thêm khoản dự kiến</button> }
        </div>
      }
    </div>

    @if (form(); as f) {
      <section class="card section-block" aria-labelledby="dk-form">
        <h2 id="dk-form" class="form-section-title">{{ editing() ? 'Sửa khoản dự kiến' : 'Khoản dự kiến mới' }}</h2>
        <div class="form-grid-3">
          <div class="field">
            <label for="dk-kind">Loại</label>
            <select id="dk-kind" [ngModel]="f.kind" (ngModelChange)="patch({ kind: $event })">
              <option value="CHI">Chi ra</option>
              <option value="THU">Thu vào</option>
            </select>
          </div>
          <div class="field span-2">
            <label for="dk-name">Nội dung <span class="required-mark">*</span></label>
            <input id="dk-name" type="text" maxlength="200" placeholder="VD: Lương nhân viên, tiền thuê kho" [ngModel]="f.description" (ngModelChange)="patch({ description: $event })" />
          </div>
          <div class="field">
            <label for="dk-amount">Số tiền <span class="required-mark">*</span></label>
            <input id="dk-amount" type="text" appMoney class="num amount-input" placeholder="0" [ngModel]="f.amount || null" (ngModelChange)="patch({ amount: $event ?? 0 })" />
          </div>
          <div class="field">
            <label for="dk-date">{{ f.monthly ? 'Ngày của tháng đầu' : 'Ngày' }} <span class="required-mark">*</span></label>
            <input id="dk-date" appDate [ngModel]="f.date" (ngModelChange)="patch({ date: $event })" />
          </div>
          <div class="field">
            <label for="dk-repeat">Lặp lại</label>
            <select id="dk-repeat" [ngModel]="f.monthly" (ngModelChange)="patch({ monthly: $event })">
              <option [ngValue]="false">Một lần</option>
              <option [ngValue]="true">Hằng tháng</option>
            </select>
          </div>
          @if (f.monthly) {
            <div class="field">
              <label for="dk-until">Lặp đến ngày</label>
              <input id="dk-until" appDate [min]="f.date" [ngModel]="f.untilDate" (ngModelChange)="patch({ untilDate: $event })" />
              <span class="hint">Bỏ trống nếu chưa biết khi nào dừng.</span>
            </div>
          }
        </div>
      </section>
      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && issue()" role="status">{{ attempted() && issue() ? issue() : 'Chỉ dùng để dự báo, không lập phiếu và không ghi sổ' }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="form.set(null)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="save()"><app-nav-icon name="check" />Lưu khoản dự kiến</button>
        </div>
      </div>
    } @else {
      <div class="filters-bar">
        <div class="segmented" role="group" aria-label="Dự báo trong">
          @for (h of horizons; track h.days) { <button type="button" [attr.aria-pressed]="days() === h.days" (click)="setDays(h.days)">{{ h.label }}</button> }
        </div>
        <div class="segmented" role="group" aria-label="Gộp theo">
          @for (s of steps; track s.value) { <button type="button" [attr.aria-pressed]="step() === s.value" (click)="setStep(s.value)">{{ s.label }}</button> }
        </div>
        <button type="button" class="filter-toggle" [attr.aria-pressed]="detail()" (click)="detail.set(!detail())">Xem từng khoản</button>
        <button type="button" class="filter-toggle" [attr.aria-pressed]="orders()" (click)="toggleOrders()">Tính cả đơn chưa giao, chưa nhận</button>
      </div>

      @if (data(); as d) {
        <p class="rp-range">Từ {{ day(d.today) }} đến {{ day(d.to) }}</p>
        <dl class="list-totals">
          <div><dt>Tiền đang có</dt><dd class="num">{{ money(d.opening) }}</dd></div>
          <div><dt>Dự kiến thu</dt><dd class="num">{{ money(totalIn()) }}</dd></div>
          <div><dt>Dự kiến chi</dt><dd class="num">{{ money(totalOut()) }}</dd></div>
          <div><dt>Còn lại cuối kỳ</dt><dd class="num" [class.text-danger]="d.closing < 0">{{ money(d.closing) }}</dd></div>
          <div><dt>Thấp nhất, ngày {{ day(d.lowest.date) }}</dt><dd class="num" [class.text-danger]="d.lowest.balance < 0">{{ money(d.lowest.balance) }}</dd></div>
        </dl>
        @if (d.firstNegative) {
          <p class="form-note text-danger" role="status">Theo dự báo, từ ngày {{ day(d.firstNegative) }} tiền không đủ chi. Thu nợ sớm hơn hoặc hẹn lại ngày trả nhà cung cấp.</p>
        }

        @if (d.orders) {
          <p class="hint">Đơn bán: thu vào ngày khách cần hàng cộng số ngày được nợ. Đơn mua: coi như nhận hàng hôm nay, trả sau số ngày được nợ. Tiền trả trước đã trừ ra.</p>
        }

        @if (detail()) {
          <div class="rp-surface rp-grid">
            <table class="book-table">
              <thead><tr><th scope="col">Ngày</th><th scope="col">Loại</th><th scope="col">Đối tượng, nội dung</th><th scope="col">Chứng từ</th><th scope="col">Căn cứ</th><th scope="col" class="r">Thu</th><th scope="col" class="r">Chi</th><th scope="col" class="r">Còn lại</th></tr></thead>
              <tbody>
                <tr class="book-open"><td colspan="7">Tiền đang có</td><td class="r num" [class.amt-neg]="d.opening < 0">{{ money(d.opening) }}</td></tr>
                @for (r of ledger(); track $index) {
                  <tr>
                    <td class="num">{{ day(r.date) }}</td><td>{{ group[r.group] }}</td><td>{{ r.name }}</td><td class="code">{{ r.ref }}</td><td>{{ basis[r.basis] }}</td>
                    <td class="r num">{{ r.amount > 0 ? money(r.amount) : '' }}</td><td class="r num">{{ r.amount < 0 ? money(-r.amount) : '' }}</td><td class="r num" [class.amt-neg]="r.balance < 0">{{ money(r.balance) }}</td>
                  </tr>
                } @empty { <tr><td colspan="8" class="book-none">Không có khoản nào trong thời gian này.</td></tr> }
              </tbody>
            </table>
          </div>
        } @else {
          <div class="rp-surface rp-grid">
            <table class="book-table">
              <thead><tr><th scope="col">Kỳ</th><th scope="col" class="r">Thu nợ khách</th><th scope="col" class="r">Thu khác</th><th scope="col" class="r">Trả nhà cung cấp</th><th scope="col" class="r">Chi khác</th><th scope="col" class="r">Chênh lệch</th><th scope="col" class="r">Còn lại</th></tr></thead>
              <tbody>
                <tr class="book-open"><td colspan="6">Tiền đang có</td><td class="r num" [class.amt-neg]="d.opening < 0">{{ money(d.opening) }}</td></tr>
                @for (b of d.buckets; track b.from) {
                  <tr>
                    <td class="num">{{ label(b) }}</td>
                    @for (v of [b.receivable, b.otherIn, b.payable, b.otherOut]; track $index) { <td class="r num" [class.is-zero]="!v">{{ v ? money(v) : '—' }}</td> }
                    <td class="r num" [class.is-zero]="!b.net" [class.amt-neg]="b.net < 0">{{ b.net ? money(b.net) : '—' }}</td>
                    <td class="r num" [class.amt-neg]="b.closing < 0">{{ money(b.closing) }}</td>
                  </tr>
                }
              </tbody>
              <tfoot><tr>
                <td>Cộng</td><td class="r num">{{ money(sum('receivable')) }}</td><td class="r num">{{ money(sum('otherIn')) }}</td><td class="r num">{{ money(sum('payable')) }}</td><td class="r num">{{ money(sum('otherOut')) }}</td>
                <td class="r num">{{ money(totalIn() - totalOut()) }}</td><td class="r num">{{ money(d.closing) }}</td>
              </tr></tfoot>
            </table>
          </div>
        }

        @if (d.unscheduled.total > 0) {
          <section class="section-bare" aria-labelledby="qh-title">
            <h2 id="qh-title">Nợ quá hạn chưa có ngày thu: {{ money(d.unscheduled.total) }}</h2>
            <p class="hint">Không cộng vào dự báo vì chưa biết khi nào thu được. Ghi ngày khách hẹn ở <a class="code-link" routerLink="/cong-no/nhac-no">Nhắc nợ</a> hoặc đưa vào <a class="code-link" routerLink="/cong-no/ke-hoach-thu">Kế hoạch thu nợ</a> thì khoản đó được tính.</p>
            <div class="rp-surface book-wrap">
              <table class="book-table">
                <thead><tr><th scope="col">Mã khách</th><th scope="col">Khách hàng</th><th scope="col" class="r">Quá hạn</th></tr></thead>
                <tbody>
                  @for (c of d.unscheduled.customers.slice(0, shown); track c.code) { <tr><td class="code">{{ c.code }}</td><td>{{ c.name }}</td><td class="r num">{{ money(c.amount) }}</td></tr> }
                  @if (d.unscheduled.customers.length > shown) {
                    <tr><td colspan="3">Còn {{ d.unscheduled.customers.length - shown }} khách khác, xem ở <a class="code-link" routerLink="/cong-no/tuoi-no" [queryParams]="{ loai: 'phai-thu' }">Phân tích tuổi nợ</a>.</td></tr>
                  }
                </tbody>
              </table>
            </div>
          </section>
        }

        <section class="section-bare" aria-labelledby="dk-title">
          <h2 id="dk-title">Khoản dự kiến ngoài công nợ</h2>
          <div class="rp-surface book-wrap">
            <table class="book-table">
              <thead><tr><th scope="col">Nội dung</th><th scope="col">Loại</th><th scope="col">Ngày</th><th scope="col">Lặp lại</th><th scope="col" class="r">Số tiền</th>@if (canEdit()) { <th scope="col" aria-label="Thao tác"></th> }</tr></thead>
              <tbody>
                @for (p of d.planned; track p.id) {
                  <tr>
                    <td>{{ p.description }}</td><td>{{ p.kind === 'THU' ? 'Thu' : 'Chi' }}</td><td class="num">{{ day(p.date) }}</td>
                    <td>{{ p.monthly ? 'Hằng tháng' + (p.untilDate ? ' đến ' + day(p.untilDate) : '') : 'Một lần' }}</td><td class="r num">{{ money(p.amount) }}</td>
                    @if (canEdit()) {
                      <td class="r"><span class="row-actions">
                        <button type="button" class="btn row-act-btn" (click)="edit(p)">Sửa</button>
                        <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="remove(p)">Xoá</button>
                      </span></td>
                    }
                  </tr>
                } @empty { <tr><td [attr.colspan]="canEdit() ? 6 : 5" class="book-none">Chưa có khoản nào. Thêm lương, tiền thuê, trả nợ vay để dự báo sát hơn.</td></tr> }
              </tbody>
            </table>
          </div>
        </section>
      }
    }
  `,
  styles: [`.amount-input { text-align: right; }`],
})
export class CashForecastComponent {
  private readonly svc = inject(CashOpsService);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly basis = BASIS;
  readonly group = GROUP;
  readonly horizons = HORIZONS;
  readonly steps = STEPS;
  readonly shown = OVERDUE_SHOWN;
  readonly canEdit = computed(() => this.auth.can('voucher.create_payment'));

  readonly days = signal(30);
  readonly step = signal<ForecastStep>('week');
  readonly detail = signal(false);
  readonly orders = signal(true);
  readonly data = signal<CashForecastView | null>(null);
  readonly exporting = signal(false);
  private seq = 0;

  readonly sum = (key: 'receivable' | 'payable' | 'otherIn' | 'otherOut') => this.data()?.buckets.reduce((s, b) => s + b[key], 0) ?? 0;
  readonly totalIn = computed(() => this.sum('receivable') + this.sum('otherIn'));
  readonly totalOut = computed(() => this.sum('payable') + this.sum('otherOut'));
  /** Từng khoản kèm số tiền còn lại sau khoản đó. */
  readonly ledger = computed(() => {
    let balance = this.data()?.opening ?? 0;
    return (this.data()?.items ?? []).map((i) => ({ ...i, balance: (balance += i.amount) }));
  });

  readonly form = signal<PlannedCashInput | null>(null);
  readonly editing = signal('');
  readonly attempted = signal(false);
  readonly busy = signal(false);
  readonly issue = computed(() => {
    const f = this.form();
    if (!f) return '';
    if (!f.description.trim()) return 'Nhập nội dung khoản dự kiến.';
    if (!f.amount) return 'Nhập số tiền.';
    if (!f.date) return 'Chọn ngày.';
    if (f.monthly && f.untilDate && f.untilDate < f.date) return 'Ngày lặp cuối không được trước ngày đầu.';
    return '';
  });

  constructor() { void this.load(); }

  label(b: { from: string; to: string }): string {
    return b.from === b.to ? formatDay(b.from) : `${formatDay(b.from)} – ${formatDay(b.to)}`;
  }

  setDays(days: number) {
    this.days.set(days);
    // Khoảng dài mà chia theo tuần hay ngày thì bảng quá dài: chọn sẵn kỳ hợp với khoảng, vẫn đổi lại được.
    this.step.set(days <= 90 ? 'week' : 'month');
    void this.load();
  }

  setStep(step: ForecastStep) {
    this.step.set(step);
    void this.load();
  }

  toggleOrders() {
    this.orders.set(!this.orders());
    void this.load();
  }

  async load() {
    const seq = ++this.seq;
    const end = new Date();
    end.setDate(end.getDate() + this.days());
    try {
      const d = await this.svc.forecast(isoDay(end), this.step(), this.orders());
      if (seq === this.seq) this.data.set(d);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  edit(p?: PlannedCashView) {
    this.editing.set(p?.id ?? '');
    this.attempted.set(false);
    this.form.set(p ? { kind: p.kind, date: p.date, amount: p.amount, description: p.description, monthly: p.monthly, untilDate: p.untilDate ?? '' } : blank());
  }

  patch(p: Partial<PlannedCashInput>) { this.form.update((f) => f && { ...f, ...p }); }

  async save() {
    const f = this.form();
    this.attempted.set(true);
    if (!f || this.issue() || this.busy()) return;
    this.busy.set(true);
    try {
      await this.svc.savePlanned({ ...f, amount: Math.round(f.amount), description: f.description.trim(), untilDate: (f.monthly && f.untilDate) || undefined }, this.editing() || undefined);
      this.form.set(null);
      this.toast.success(`Đã lưu khoản dự kiến ${f.description.trim()}.`);
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async remove(p: PlannedCashView) {
    const done = await this.dialogs.form({
      title: `Xoá khoản dự kiến ${p.description}?`, message: 'Khoản này không còn trong dự báo. Phiếu thu chi và sổ sách không đổi.', confirmLabel: 'Xoá', cancelLabel: 'Không xoá', tone: 'danger', fields: [],
      run: () => this.svc.removePlanned(p.id),
    });
    if (!done) return;
    this.toast.success('Đã xoá khoản dự kiến.');
    await this.load();
  }

  async exportExcel() {
    const d = this.data();
    if (!d) return;
    this.exporting.set(true);
    const vnd = (header: string) => ({ header, width: 18, numFmt: '#,##0' });
    try {
      await downloadWorkbook(exportFileName('Dự báo dòng tiền'), [
        {
          name: 'Theo kỳ', columns: [{ header: 'Kỳ', width: 26 }, vnd('Thu nợ khách'), vnd('Thu khác'), vnd('Trả nhà cung cấp'), vnd('Chi khác'), vnd('Chênh lệch'), vnd('Còn lại')],
          rows: [['Tiền đang có', null, null, null, null, null, d.opening], ...d.buckets.map((b) => [this.label(b), b.receivable, b.otherIn, b.payable, b.otherOut, b.net, b.closing])],
        },
        {
          name: 'Từng khoản', columns: [{ header: 'Ngày', width: 13 }, { header: 'Loại', width: 20 }, { header: 'Đối tượng, nội dung', width: 38 }, { header: 'Chứng từ', width: 14 }, { header: 'Căn cứ', width: 18 }, vnd('Thu'), vnd('Chi'), vnd('Còn lại')],
          rows: this.ledger().map((i) => [formatDay(i.date), GROUP[i.group], i.name, i.ref, BASIS[i.basis], i.amount > 0 ? i.amount : null, i.amount < 0 ? -i.amount : null, i.balance]),
        },
        { name: 'Quá hạn chưa có ngày thu', columns: [{ header: 'Mã khách', width: 13 }, { header: 'Khách hàng', width: 38 }, vnd('Quá hạn')], rows: d.unscheduled.customers.map((c) => [c.code, c.name, c.amount]) },
      ]);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.exporting.set(false); }
  }
}
