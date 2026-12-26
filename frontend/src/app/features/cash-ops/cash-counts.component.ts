/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { CashCountView, CountResolution, CountSettlementKind, CountSettlementView } from '../../core/models/cash-ops.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { formatVnd } from '../../shared/format.util';
import { formatDay, isoDay } from '../../shared/period';
import { CashOpsService } from './cash-ops.service';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { newestFirst } from '../../shared/column-sort';
import { ToastService } from '../../core/services/toast.service';

/** Mệnh giá tiền Việt Nam đang lưu hành, từ cao xuống thấp. */
const NOTES = [500_000, 200_000, 100_000, 50_000, 20_000, 10_000, 5_000, 2_000, 1_000, 500];

interface SettleForm { id: string; kind: CountSettlementKind; date: string; amount: number | null; personName: string; note: string }

/** Xử lý tiếp phần thừa, thiếu đang treo (khớp SETTLEMENT_PLANS ở máy chủ). */
const SETTLE: Record<CountSettlementKind, { short: boolean; option: string; done: string; person?: string; hint: string }> = {
  BOI_THUONG: { short: true, option: 'Người làm mất bồi thường', done: 'Bồi thường', person: 'Người bồi thường', hint: 'Lập phiếu thu vào quỹ này (Nợ 1111 / Có 1381).' },
  CHI_PHI: { short: true, option: 'Không tìm ra, tính vào chi phí khác', done: 'Vào chi phí khác', hint: 'Ghi bút toán Nợ 811 / Có 1381, tiền trong quỹ không đổi.' },
  TRA_LAI: { short: false, option: 'Trả lại người nộp thừa', done: 'Trả lại', person: 'Người nhận lại tiền', hint: 'Lập phiếu chi từ quỹ này (Nợ 3381 / Có 1111).' },
  THU_NHAP: { short: false, option: 'Không rõ của ai, tính vào thu nhập khác', done: 'Vào thu nhập khác', hint: 'Ghi bút toán Nợ 3381 / Có 711, tiền trong quỹ không đổi.' },
};

/**
 * /thu-chi/kiem-ke-quy — kiểm kê quỹ tiền mặt: đếm tiền theo mệnh giá, so với số dư sổ sách cuối ngày, ghi biên bản thừa / thiếu quỹ.
 * Chênh lệch ghi trên biên bản; "Xử lý chênh lệch" lập phiếu chi (thiếu) hoặc phiếu thu (thừa) để sổ quỹ và sổ cái khớp số đếm.
 * Phần để chờ (1381, 3381) xử lý tiếp được từng phần: bồi thường, trả lại, hoặc vào chi phí, thu nhập khác.
 */
@Component({
  selector: 'app-cash-counts',
  standalone: true,
  imports: [DateInputDirective, FormsModule, MoneyInputDirective, NavIconComponent, DataTableComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Kiểm kê quỹ</h1>
        <p class="subtitle">Đếm tiền mặt theo mệnh giá và so với số dư sổ sách cuối ngày kiểm kê.</p>
      </div>
      @if (canCreate() && !creating() && !settling()) {
        <div class="toolbar">
          <button type="button" class="btn btn-primary" (click)="start()"><app-nav-icon name="plus" />Lập biên bản kiểm kê</button>
        </div>
      }
    </div>

    @if (creating()) {
      <section class="card section-block" aria-labelledby="kk-new">
        <h2 id="kk-new" class="form-section-title">Biên bản kiểm kê mới</h2>
        <div class="form-grid-3">
          <div class="field">
            <label for="kk-acc">Quỹ tiền mặt <span class="required-mark">*</span></label>
            <select id="kk-acc" [ngModel]="accountId()" (ngModelChange)="accountId.set($event)">
              <option value="">— Chọn —</option>
              @for (a of accounts(); track a.id) { <option [value]="a.id">{{ a.name }}</option> }
            </select>
          </div>
          <div class="field">
            <label for="kk-date">Ngày kiểm kê <span class="required-mark">*</span></label>
            <input id="kk-date" appDate [max]="today" [ngModel]="date()" (ngModelChange)="date.set($event)" />
          </div>
          <div class="field">
            <label for="kk-by">Người kiểm kê</label>
            <input id="kk-by" type="text" maxlength="100" [ngModel]="countedBy()" (ngModelChange)="countedBy.set($event)" />
          </div>
        </div>

        <div class="book-wrap rp-surface">
          <table class="line-table book-table">
            <thead><tr><th scope="col">Mệnh giá</th><th scope="col" class="r">Số tờ</th><th scope="col" class="r">Thành tiền</th></tr></thead>
            <tbody>
              @for (n of notes; track n) {
                <tr>
                  <td class="num">{{ money(n) }}</td>
                  <td class="r"><input type="number" min="0" step="1" class="num count-input" [ngModel]="counts()[n] ?? null" (ngModelChange)="setCount(n, $event)" [attr.aria-label]="'Số tờ ' + money(n)" /></td>
                  <td class="r num" [class.is-zero]="!(counts()[n] ?? 0)">{{ (counts()[n] ?? 0) ? money(n * (counts()[n] ?? 0)) : '—' }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>

        <dl class="list-totals">
          <div><dt>Tổng tiền đếm được</dt><dd class="num">{{ money(counted()) }}</dd></div>
          <div><dt>Số dư sổ sách cuối ngày {{ date() ? formatDay(date()) : '' }}</dt><dd class="num">{{ book() === null ? '…' : money(book()!) }}</dd></div>
          @if (book() !== null) {
            <div><dt>Chênh lệch</dt><dd class="num" [class.text-danger]="counted() - book()! !== 0">{{ diffText(counted() - book()!) }}</dd></div>
          }
        </dl>

        <div class="field">
          <label for="kk-note">Ghi chú</label>
          <input id="kk-note" type="text" maxlength="500" [ngModel]="note()" (ngModelChange)="note.set($event)" />
        </div>
      </section>

      <div class="form-actions-bar">
        <span class="hint" role="status">{{ issue() || 'Có thể lưu biên bản' }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="creating.set(false)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="save()"><app-nav-icon name="check" />Lưu biên bản</button>
        </div>
      </div>
    } @else if (resolveRow(); as c) {
      <section class="card section-block" aria-labelledby="kk-res">
        <h2 id="kk-res" class="form-section-title">Xử lý chênh lệch của {{ c.code }}: {{ diffText(c.difference) }}</h2>
        <div class="form-grid">
          <div class="field">
            <label for="kk-opt">Cách xử lý</label>
            <select id="kk-opt" [ngModel]="resolving()!.option" (ngModelChange)="resolving.set({ id: c.id, option: $event })">
              @for (o of options(c.difference); track o.option) { <option [value]="o.option">{{ o.label }}</option> }
            </select>
            <span class="hint">Lập một phiếu {{ c.difference < 0 ? 'chi' : 'thu' }} {{ money(c.difference < 0 ? -c.difference : c.difference) }} ngày kiểm kê; huỷ biên bản thì phiếu huỷ theo.</span>
          </div>
        </div>
      </section>

      <div class="form-actions-bar">
        <span class="hint" role="status">Điền thông tin rồi bấm Lưu</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="resolving.set(null)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="resolve(c)"><app-nav-icon name="check" />Lập phiếu {{ c.difference < 0 ? 'chi' : 'thu' }}</button>
        </div>
      </div>
    } @else if (settleRow(); as c) {
      <section class="card section-block" aria-labelledby="kk-set">
        <h2 id="kk-set" class="form-section-title">Xử lý tiếp {{ c.code }}: {{ diffText(c.difference) }}</h2>
        <dl class="list-totals">
          <div><dt>Quỹ</dt><dd>{{ c.accountName }}</dd></div>
          <div><dt>Ngày kiểm kê</dt><dd class="num">{{ formatDay(c.date) }}</dd></div>
          <div><dt>Đang treo ở TK {{ c.difference < 0 ? '1381' : '3381' }}</dt><dd class="num" [class.text-warning]="c.pending > 0">{{ money(c.pending) }}</dd></div>
        </dl>
        @if (c.pending > 0) {
          @let f = settling()!;
          <div class="form-grid-3">
            <div class="field span-2">
              <label for="kk-skind">Cách xử lý</label>
              <select id="kk-skind" [ngModel]="f.kind" (ngModelChange)="patchSettle({ kind: $event })">
                @for (o of settleOptions(c); track o.kind) { <option [value]="o.kind">{{ o.label }}</option> }
              </select>
              <span class="hint">{{ settle[f.kind].hint }}</span>
            </div>
            <div class="field">
              <label for="kk-sdate">Ngày <span class="required-mark">*</span></label>
              <input id="kk-sdate" appDate [min]="c.date" [max]="today" [ngModel]="f.date" (ngModelChange)="patchSettle({ date: $event })" />
            </div>
            <div class="field">
              <label for="kk-samount">Số tiền <span class="required-mark">*</span></label>
              <input id="kk-samount" type="text" appMoney class="num" [ngModel]="f.amount" (ngModelChange)="patchSettle({ amount: $event })" />
              <span class="hint">Xử lý một phần cũng được, phần còn lại vẫn treo.</span>
            </div>
            @if (settle[f.kind].person; as person) {
              <div class="field span-2">
                <label for="kk-sperson">{{ person }} <span class="required-mark">*</span></label>
                <input id="kk-sperson" type="text" maxlength="100" [ngModel]="f.personName" (ngModelChange)="patchSettle({ personName: $event })" />
              </div>
            }
            <div class="field span-2">
              <label for="kk-snote">Ghi chú</label>
              <input id="kk-snote" type="text" maxlength="300" [ngModel]="f.note" (ngModelChange)="patchSettle({ note: $event })" />
            </div>
          </div>
        }
        @if (c.settlements.length) {
          <h3 class="form-section-title">Các lần đã xử lý</h3>
          <div class="rp-surface book-wrap">
            <table class="book-table">
              <thead><tr><th scope="col">Ngày</th><th scope="col">Cách xử lý</th><th scope="col">Người</th><th scope="col">Phiếu</th><th scope="col" class="r">Số tiền</th><th scope="col">Ghi chú</th><th scope="col" aria-label="Thao tác"></th></tr></thead>
              <tbody>
                @for (s of c.settlements; track s.id) {
                  <tr>
                    <td class="num">{{ formatDay(s.date) }}</td><td>{{ settle[s.kind].done }}</td><td>{{ s.personName ?? '' }}</td><td class="num">{{ s.voucherCode ?? 'Bút toán' }}</td>
                    <td class="r num">{{ money(s.amount) }}</td><td>{{ s.isCancelled ? 'Đã huỷ' + (s.cancelReason ? ': ' + s.cancelReason : '') : (s.note ?? '') }}</td>
                    <td class="r">@if (!s.isCancelled) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="cancelSettlement(c, s)">Huỷ</button> }</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </section>

      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && settleIssue()" role="status">{{ c.pending <= 0 ? 'Đã xử lý hết' : attempted() && settleIssue() ? settleIssue() : 'Điền thông tin rồi bấm Lưu' }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="settling.set(null)">Đóng</button>
          @if (c.pending > 0) { <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="saveSettle(c)"><app-nav-icon name="check" />Lưu xử lý</button> }
        </div>
      </div>
    } @else {
    <div class="filters-bar">
      <button type="button" class="filter-toggle" [attr.aria-pressed]="pendingOnly()" (click)="pendingOnly.set(!pendingOnly())">Chỉ chênh lệch chưa xử lý</button>
      <button type="button" class="filter-toggle" [attr.aria-pressed]="showCancelled()" (click)="showCancelled.set(!showCancelled())">Hiện biên bản đã huỷ</button>
    </div>

    @if (rows().length) {
      <dl class="list-totals">
        <div><dt>Biên bản</dt><dd class="num">{{ liveCount() }}</dd></div>
        <div><dt>Chênh lệch chưa xử lý</dt><dd class="num" [class.text-warning]="pendingCount() > 0">{{ pendingCount() }}</dd></div>
        <div><dt>Thiếu quỹ đang treo (1381)</dt><dd class="num" [class.text-warning]="hanging().short > 0">{{ money(hanging().short) }}</dd></div>
        <div><dt>Thừa quỹ đang treo (3381)</dt><dd class="num" [class.text-warning]="hanging().over > 0">{{ money(hanging().over) }}</dd></div>
      </dl>
    }

    <app-data-table
      [columns]="columns" [rows]="visible()" [actions]="rowActions()" emptyTitle="Chưa có biên bản kiểm kê quỹ"
      [emptyHint]="rows().length ? 'Không có biên bản nào khớp bộ lọc.' : 'Lập biên bản đầu tiên để so số tiền thực tế với sổ sách.'" />
    }

    <ng-template #rowActionsTpl let-c>
      @if (!c.isCancelled && canCreate()) {
        <span class="row-actions">
          @if (c.difference !== 0 && !c.resolutionVoucherCode) {
            <button type="button" class="btn row-act-btn" (click)="resolving.set({ id: c.id, option: 'CHO_XU_LY' })">Xử lý chênh lệch</button>
          }
          @if (c.pending > 0 || c.settlements.length) {
            <button type="button" class="btn row-act-btn" (click)="startSettle(c)">{{ c.pending > 0 ? 'Xử lý tiếp' : 'Xem xử lý' }}</button>
          }
          @if (c.resolutionVoucherCode && !hasSettled(c)) {
            <button type="button" class="btn row-act-btn" (click)="unresolve(c)">Huỷ xử lý</button>
          }
          @if (!hasSettled(c)) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="cancel(c)">Huỷ</button> }
        </span>
      }
    </ng-template>
  `,
  styles: [`.count-input { width: 6rem; text-align: right; }`],
})
export class CashCountsComponent {
  protected readonly toast = inject(ToastService);
  private readonly svc = inject(CashOpsService);
  private readonly auth = inject(AuthService);
  private readonly store = inject(DataStore);
  private readonly dialogs = inject(ConfirmService);
  readonly money = formatVnd;
  readonly formatDay = formatDay;
  readonly notes = NOTES;
  readonly settle = SETTLE;
  readonly today = isoDay(new Date());
  private readonly rowActionsRef = viewChild<TemplateRef<{ $implicit: CashCountView }>>('rowActionsTpl');
  readonly rowActions = computed(() => this.rowActionsRef());

  readonly columns: DataTableColumn<CashCountView>[] = [
    { key: 'code', label: 'Số biên bản', copy: true },
    { key: 'date', label: 'Ngày', format: (c) => formatDay(c.date), mono: true },
    { key: 'accountName', label: 'Quỹ' },
    { key: 'bookAmount', label: 'Sổ sách', align: 'right', format: (c) => formatVnd(c.bookAmount) },
    { key: 'countedAmount', label: 'Thực tế', align: 'right', format: (c) => formatVnd(c.countedAmount) },
    { key: 'difference', label: 'Chênh lệch', align: 'right', format: (c) => this.diffText(c.difference), tone: (c) => c.difference, toneFlow: false },
    { key: 'pending', label: 'Còn treo', align: 'right', format: (c) => (c.pending > 0 ? formatVnd(c.pending) : ''), filterValue: (c) => c.pending },
    { key: 'countedBy', label: 'Người kiểm kê' },
    { key: 'status', label: 'Trạng thái', format: (c) => this.statusText(c), badge: (c) => this.statusClass(c) },
  ];

  readonly rows = signal<CashCountView[]>([]);
  readonly busy = signal(false);
  readonly creating = signal(false);
  readonly pendingOnly = signal(false);
  readonly showCancelled = signal(false);
  /** Biên bản đang chọn cách xử lý chênh lệch. */
  readonly resolving = signal<{ id: string; option: CountResolution } | null>(null);
  readonly resolveRow = computed(() => this.rows().find((c) => c.id === this.resolving()?.id) ?? null);
  /** Biên bản đang xử lý tiếp phần treo. */
  readonly settling = signal<SettleForm | null>(null);
  readonly attempted = signal(false);
  readonly settleRow = computed(() => this.rows().find((c) => c.id === this.settling()?.id) ?? null);
  readonly settleIssue = computed(() => {
    const f = this.settling(), c = this.settleRow();
    if (!f || !c) return '';
    if (!f.date) return 'Chọn ngày.';
    if (!((f.amount ?? 0) > 0)) return 'Nhập số tiền.';
    if (f.amount! > c.pending) return `Số tiền không được quá ${formatVnd(c.pending)} đang treo.`;
    return SETTLE[f.kind].person && !f.personName.trim() ? `Nhập ${SETTLE[f.kind].person!.toLowerCase()}.` : '';
  });
  readonly hanging = computed(() => {
    const live = this.rows().filter((c) => !c.isCancelled);
    return { short: live.filter((c) => c.difference < 0).reduce((s, c) => s + c.pending, 0), over: live.filter((c) => c.difference > 0).reduce((s, c) => s + c.pending, 0) };
  });
  readonly hasSettled = (c: CashCountView) => c.settlements.some((s) => !s.isCancelled);
  readonly canCreate = computed(() => this.auth.can('voucher.manage_account'));
  readonly accounts = computed(() => this.store.cashAccounts().filter((a) => a.type === 'TIEN_MAT' && a.isActive !== false && !a.currency));

  private readonly needsResolve = (c: CashCountView) => !c.isCancelled && ((c.difference !== 0 && !c.resolutionVoucherCode) || c.pending > 0);
  readonly liveCount = computed(() => this.rows().filter((c) => !c.isCancelled).length);
  readonly pendingCount = computed(() => this.rows().filter(this.needsResolve).length);
  readonly visible = computed(() =>
    this.rows().filter((c) => (this.showCancelled() || !c.isCancelled) && (!this.pendingOnly() || this.needsResolve(c))),
  );

  readonly accountId = signal('');
  readonly date = signal(isoDay(new Date()));
  readonly countedBy = signal('');
  readonly note = signal('');
  readonly counts = signal<Record<number, number>>({});
  readonly book = signal<number | null>(null);
  readonly counted = computed(() => NOTES.reduce((s, n) => s + n * (this.counts()[n] ?? 0), 0));
  readonly issue = computed(() => {
    if (!this.accountId()) return 'Chọn quỹ tiền mặt.';
    if (!this.date()) return 'Chọn ngày kiểm kê.';
    if (this.date() > isoDay(new Date())) return 'Ngày kiểm kê không được sau hôm nay.';
    return '';
  });

  constructor() {
    this.load();
    // Số dư sổ sách theo quỹ và ngày đang chọn.
    effect(() => {
      const id = this.accountId(), d = this.date();
      this.book.set(null);
      if (!id || !d || d > isoDay(new Date())) return;
      this.svc.bookAmount(id, d).then((r) => this.book.set(r.bookAmount)).catch(() => undefined);
    });
  }

  async load() {
    try { this.rows.set((await this.svc.counts()).sort(newestFirst)); } catch (e) { this.toast.error(errorText(e)); }
  }

  private statusText(c: CashCountView): string {
    if (c.isCancelled) return 'Đã huỷ';
    if (c.difference === 0) return 'Khớp';
    if (c.pending > 0) return `Chờ xử lý tiếp · ${c.resolutionVoucherCode}`;
    if (c.resolutionVoucherCode) return `Đã xử lý · ${c.resolutionVoucherCode}`;
    return c.difference > 0 ? 'Thừa quỹ' : 'Thiếu quỹ';
  }

  private statusClass(c: CashCountView): string {
    if (c.isCancelled) return 'badge-muted';
    if (c.difference === 0 || (c.resolutionVoucherCode && !c.pending)) return 'badge-success';
    return 'badge-warning';
  }

  start() {
    this.accountId.set(this.accounts()[0]?.id ?? ''); this.date.set(isoDay(new Date())); this.countedBy.set(''); this.note.set(''); this.counts.set({});
    this.resolving.set(null);
    this.creating.set(true);
  }

  setCount(n: number, v: number | null) {
    this.counts.update((c) => ({ ...c, [n]: Math.max(0, Math.floor(Number(v) || 0)) }));
  }

  diffText(d: number): string {
    return d === 0 ? 'Khớp' : d > 0 ? `Thừa ${formatVnd(d)}` : `Thiếu ${formatVnd(-d)}`;
  }

  async save() {
    if (this.busy()) return;
    if (this.issue()) { this.toast.error(this.issue()); return; }
    this.busy.set(true);
    try {
      const c = await this.svc.createCount({
        accountId: this.accountId(), date: this.date(), countedBy: this.countedBy().trim() || undefined, note: this.note().trim() || undefined,
        denominations: NOTES.filter((n) => (this.counts()[n] ?? 0) > 0).map((n) => ({ value: n, count: this.counts()[n] })),
      });
      this.creating.set(false);
      this.toast.success(`Đã lập biên bản ${c.code}: ${this.diffText(c.difference)}.`);
      await this.load();
    } catch (e) {
      this.toast.error(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }

  /** Các cách xử lý chọn được (khớp CashCountsService.resolve): thiếu → phiếu chi, thừa → phiếu thu. */
  options(diff: number): { option: CountResolution; label: string }[] {
    return diff < 0
      ? [{ option: 'CHO_XU_LY', label: 'Thiếu quỹ chờ xử lý (Nợ 1381 / Có tiền)' }, { option: 'TINH_VAO_KET_QUA', label: 'Tính vào chi phí khác (Nợ 811 / Có tiền)' }]
      : [{ option: 'CHO_XU_LY', label: 'Thừa quỹ chờ giải quyết (Nợ tiền / Có 3381)' }, { option: 'TINH_VAO_KET_QUA', label: 'Tính vào thu nhập khác (Nợ tiền / Có 711)' }];
  }

  async resolve(c: CashCountView) {
    const r = this.resolving();
    if (!r || this.busy()) return;
    this.busy.set(true);
    try {
      const out = await this.svc.resolveCount(c, r.option);
      this.resolving.set(null);
      this.toast.success(`Đã lập phiếu ${out.resolutionVoucherCode} xử lý chênh lệch của ${c.code}.`);
      await this.load();
    } catch (e) {
      this.toast.error(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }

  settleOptions(c: CashCountView) {
    return (Object.keys(SETTLE) as CountSettlementKind[]).filter((k) => SETTLE[k].short === c.difference < 0).map((kind) => ({ kind, label: SETTLE[kind].option }));
  }

  startSettle(c: CashCountView) {
    this.attempted.set(false);
    this.settling.set({ id: c.id, kind: this.settleOptions(c)[0].kind, date: this.today, amount: c.pending, personName: '', note: '' });
  }

  patchSettle(p: Partial<SettleForm>) { this.settling.update((f) => f && { ...f, ...p }); }

  async saveSettle(c: CashCountView) {
    const f = this.settling();
    this.attempted.set(true);
    if (!f || this.settleIssue() || this.busy()) return;
    this.busy.set(true);
    try {
      const out = await this.svc.settleCount(c, { kind: f.kind, date: f.date, amount: f.amount!, personName: SETTLE[f.kind].person ? f.personName.trim() : undefined, note: f.note.trim() || undefined });
      this.toast.success(`Đã xử lý ${formatVnd(f.amount!)} của ${c.code}${out.pending > 0 ? `, còn treo ${formatVnd(out.pending)}` : ''}.`);
      await this.load();
      if (out.pending > 0) this.startSettle(out);
      else this.settling.set(null);
    } catch (e) {
      this.toast.error(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }

  async cancelSettlement(c: CashCountView, s: CountSettlementView) {
    const ok = await this.dialogs.form({
      title: `Huỷ lần xử lý ${formatVnd(s.amount)}?`, message: `Số tiền này trở lại treo ở ${c.code}${s.voucherCode ? `, phiếu ${s.voucherCode} huỷ theo` : ', bút toán được đảo'}.`,
      confirmLabel: 'Huỷ lần xử lý', cancelLabel: 'Không huỷ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }], run: (v) => this.svc.cancelCountSettlement(c, s, v['reason'] || undefined),
    });
    if (!ok) return;
    this.toast.success(`Đã huỷ lần xử lý ${formatVnd(s.amount)} của ${c.code}.`);
    await this.load();
    const now = this.settleRow();
    if (now) this.startSettle(now);
  }

  async unresolve(c: CashCountView) {
    try {
      await this.svc.unresolveCount(c);
      this.toast.success(`Đã huỷ phiếu xử lý chênh lệch của ${c.code}.`);
      await this.load();
    } catch (e) {
      this.toast.error(errorText(e));
    }
  }

  async cancel(c: CashCountView) {
    try {
      await this.svc.cancelCount(c);
      this.toast.success(`Đã huỷ biên bản ${c.code}${c.resolutionVoucherCode ? ` và phiếu xử lý ${c.resolutionVoucherCode}` : ''}.`);
      await this.load();
    } catch (e) {
      this.toast.error(errorText(e));
    }
  }
}
