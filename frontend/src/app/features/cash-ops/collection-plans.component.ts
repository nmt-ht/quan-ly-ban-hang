/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { CollectionLineView, CollectionPlanView, CollectionSuggestion } from '../../core/models/cash-ops.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { foldVi, formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { formatDay, isoDay } from '../../shared/period';
import { SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { CashOpsService } from './cash-ops.service';

interface Row { customerId: string; code: string; name: string; due: number; oldestDue: string; amount: number | null; planDate: string; assigneeId: string; note: string }

const inDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return isoDay(d); };

/** /cong-no/ke-hoach-thu — kế hoạch thu nợ: chọn khách cần thu, số tiền, ngày và người phụ trách; số đã thu do máy chủ tính từ phiếu thu. */
@Component({
  selector: 'app-collection-plans',
  standalone: true,
  imports: [DataTableComponent, DateInputDirective, FormsModule, MoneyInputDirective, NavIconComponent, SearchSelectComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>{{ current() && !editing() ? 'Kế hoạch thu nợ ' + current()!.code : 'Kế hoạch thu nợ' }}</h1>
        <p class="subtitle">{{ current() && !editing() ? day(current()!.fromDate) + ' – ' + day(current()!.toDate) + (current()!.note ? ' · ' + current()!.note : '') : 'Chọn khách cần thu, giao người phụ trách và ngày thu. Số đã thu tự lấy từ phiếu thu lập sau khi đưa khách vào kế hoạch.' }}</p>
      </div>
      @if (!editing()) {
        <div class="toolbar">
          @if (current(); as p) {
            <button type="button" class="btn" (click)="openId.set('')"><app-nav-icon name="arrow-left" />Về danh sách</button>
            <button type="button" class="btn" (click)="exportExcel(p)"><app-nav-icon name="download" />Xuất Excel</button>
            @if (canEdit() && !p.isCancelled) { <button type="button" class="btn btn-primary" (click)="startEdit(p)"><app-nav-icon name="pencil" />Sửa kế hoạch</button> }
          } @else if (canEdit()) {
            <button type="button" class="btn btn-primary" (click)="startEdit()"><app-nav-icon name="plus" />Lập kế hoạch</button>
          }
        </div>
      }
    </div>

    @if (editing()) {
      <section class="card section-block" aria-labelledby="kt-form">
        <h2 id="kt-form" class="form-section-title">{{ openId() ? 'Sửa kế hoạch ' + current()?.code : 'Kế hoạch mới' }}</h2>
        <div class="form-grid-3">
          <div class="field">
            <label for="kt-from">Từ ngày <span class="required-mark">*</span></label>
            <input id="kt-from" appDate [ngModel]="fromDate()" (ngModelChange)="fromDate.set($event)" />
          </div>
          <div class="field">
            <label for="kt-to">Đến ngày <span class="required-mark">*</span></label>
            <input id="kt-to" appDate [min]="fromDate()" [ngModel]="toDate()" (ngModelChange)="toDate.set($event)" />
          </div>
          <div class="field">
            <label for="kt-note">Diễn giải</label>
            <input id="kt-note" type="text" maxlength="300" placeholder="VD: Thu nợ cuối tháng" [ngModel]="note()" (ngModelChange)="note.set($event)" />
          </div>
        </div>

        <div class="toolbar kt-tools">
          <button type="button" class="btn" [disabled]="busy() || !toDate()" (click)="fillDue()"><app-nav-icon name="refresh" />Lấy khách có nợ đến hạn{{ toDate() ? ' đến ' + day(toDate()) : '' }}</button>
          <app-search-select class="kt-add" ariaLabel="Thêm khách vào kế hoạch" [options]="customerOptions()" [value]="''" (valueChange)="addCustomer($event)" placeholder="Thêm khách khác…" />
        </div>
        <div class="rp-surface book-wrap">
          <table class="line-table book-table">
            <thead><tr>
              <th scope="col">Khách hàng</th><th scope="col" class="r">Nợ đến hạn</th><th scope="col" class="r">Số cần thu</th><th scope="col">Ngày thu</th><th scope="col">Người phụ trách</th><th scope="col">Ghi chú</th><th scope="col" aria-label="Bỏ khách"></th>
            </tr></thead>
            <tbody>
              @for (r of rows(); track r.customerId; let i = $index) {
                <tr>
                  <td class="who-cell"><span class="code">{{ r.code }}</span><br />{{ r.name }}</td>
                  <td class="r num" [class.is-zero]="!r.due">{{ r.due ? money(r.due) : '—' }}@if (r.oldestDue) {<br /><span class="hint">từ {{ day(r.oldestDue) }}</span>}</td>
                  <td class="r"><input type="text" appMoney class="num money-cell" placeholder="0" [ngModel]="r.amount" (ngModelChange)="patch(i, { amount: $event })" [attr.aria-label]="'Số cần thu của ' + r.name" /></td>
                  <td><input appDate class="date-cell" [min]="fromDate()" [max]="toDate()" [ngModel]="r.planDate" (ngModelChange)="patch(i, { planDate: $event })" [attr.aria-label]="'Ngày thu của ' + r.name" /></td>
                  <td><select class="user-cell" [ngModel]="r.assigneeId" (ngModelChange)="patch(i, { assigneeId: $event })" [attr.aria-label]="'Người phụ trách ' + r.name">
                    <option value="">— Chưa giao —</option>
                    @for (u of users(); track u.id) { <option [value]="u.id">{{ u.name }}</option> }
                  </select></td>
                  <td><input type="text" class="note-cell" maxlength="300" [ngModel]="r.note" (ngModelChange)="patch(i, { note: $event })" [attr.aria-label]="'Ghi chú cho ' + r.name" /></td>
                  <td><button type="button" class="icon-action" (click)="removeRow(i)" [attr.aria-label]="'Bỏ ' + r.name + ' khỏi kế hoạch'" title="Bỏ khỏi kế hoạch"><app-nav-icon name="trash" /></button></td>
                </tr>
              } @empty { <tr><td colspan="7" class="book-none">Chưa có khách nào. Lấy khách có nợ đến hạn, hoặc thêm từng khách.</td></tr> }
            </tbody>
            @if (rows().length) { <tfoot><tr><td>{{ rows().length }} khách</td><td class="r num">{{ money(total('due')) }}</td><td class="r num">{{ money(total('amount')) }}</td><td colspan="4"></td></tr></tfoot> }
          </table>
        </div>
      </section>
      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && issue()" role="status">{{ attempted() && issue() ? issue() : 'Điền thông tin rồi bấm Lưu' }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="editing.set(false)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="save()"><app-nav-icon name="check" />Lưu kế hoạch</button>
        </div>
      </div>
    } @else if (current(); as p) {
      <dl class="list-totals">
        <div><dt>Khách cần thu</dt><dd class="num">{{ p.lines.length }}</dd></div>
        <div><dt>Cần thu</dt><dd class="num">{{ money(target(p)) }}</dd></div>
        <div><dt>Đã thu</dt><dd class="num">{{ money(collected(p)) }}</dd></div>
        <div><dt>Còn phải thu</dt><dd class="num" [class.text-warning]="left(p) > 0">{{ money(left(p)) }}</dd></div>
      </dl>
      <app-data-table [columns]="lineColumns" [rows]="p.lines" emptyTitle="Chưa có khách nào" emptyHint="Sửa kế hoạch để thêm khách." />
    } @else {
      <div class="filters-bar">
        <input type="search" class="filter-search" placeholder="Tìm số kế hoạch, khách, người phụ trách…" aria-label="Tìm kế hoạch" [value]="search()" (input)="search.set($any($event.target).value)" />
        <button type="button" class="filter-toggle" [attr.aria-pressed]="showCancelled()" (click)="showCancelled.set(!showCancelled())">Hiện kế hoạch đã huỷ</button>
      </div>
      <app-data-table [columns]="columns" [rows]="visible()" [actions]="rowActions()" emptyTitle="Chưa có kế hoạch thu nợ"
        [emptyHint]="plans().length ? 'Không có kế hoạch nào khớp bộ lọc.' : 'Lập kế hoạch để giao việc thu nợ trong tuần hoặc trong tháng.'" />
    }

    <ng-template #rowActionsTpl let-p>
      <span class="row-actions">
        <button type="button" class="btn row-act-btn" (click)="openId.set(p.id)">Xem</button>
        @if (canEdit() && !p.isCancelled) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="askCancel(p)">Huỷ</button> }
      </span>
    </ng-template>
  `,
  styles: [`.money-cell { width: 8.5rem; text-align: right; } .who-cell { min-width: 9rem; } .user-cell { width: 10rem; } .date-cell { width: 7.5rem; } .note-cell { width: 8rem; } .kt-tools { margin-block: var(--space-sm) var(--space-xs); flex-wrap: wrap; } .kt-add { display: block; width: min(18rem, 100%); }`],
})
export class CollectionPlansComponent {
  private readonly svc = inject(CashOpsService);
  private readonly auth = inject(AuthService);
  private readonly store = inject(DataStore);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly today = isoDay(new Date());
  readonly canEdit = computed(() => this.auth.can('debt.remind'));
  private readonly rowActionsRef = viewChild<TemplateRef<{ $implicit: CollectionPlanView }>>('rowActionsTpl');
  readonly rowActions = computed(() => this.rowActionsRef());

  readonly target = (p: CollectionPlanView) => p.lines.reduce((s, l) => s + l.amount, 0);
  readonly collected = (p: CollectionPlanView) => p.lines.reduce((s, l) => s + l.collected, 0);
  /** Từng khách một: khách trả dư không bù cho khách chưa trả. */
  readonly left = (p: CollectionPlanView) => p.lines.reduce((s, l) => s + Math.max(0, l.amount - l.collected), 0);

  readonly columns: DataTableColumn<CollectionPlanView>[] = [
    { key: 'code', label: 'Số kế hoạch', copy: true },
    { key: 'fromDate', label: 'Từ ngày', format: (p) => formatDay(p.fromDate), mono: true },
    { key: 'toDate', label: 'Đến ngày', format: (p) => formatDay(p.toDate), mono: true },
    { key: 'customers', label: 'Khách', align: 'right', format: (p) => String(p.lines.length) },
    { key: 'target', label: 'Cần thu', align: 'right', format: (p) => formatVnd(this.target(p)) },
    { key: 'collected', label: 'Đã thu', align: 'right', format: (p) => formatVnd(this.collected(p)) },
    { key: 'left', label: 'Còn phải thu', align: 'right', format: (p) => formatVnd(this.left(p)) },
    { key: 'status', label: 'Trạng thái', format: (p) => this.status(p)[0], badge: (p) => this.status(p)[1] },
    { key: 'note', label: 'Diễn giải', format: (p) => p.note ?? '' },
  ];
  readonly lineColumns: DataTableColumn<CollectionLineView>[] = [
    { key: 'code', label: 'Mã khách', link: () => ['/cong-no/khach-hang'], linkQuery: (l) => ({ partnerId: l.customerId }) },
    { key: 'name', label: 'Khách hàng' },
    { key: 'phone', label: 'Điện thoại', format: (l) => l.phone ?? '', mono: true },
    { key: 'planDate', label: 'Ngày thu', format: (l) => formatDay(l.planDate), mono: true },
    { key: 'assigneeName', label: 'Người phụ trách', format: (l) => l.assigneeName ?? 'Chưa giao' },
    { key: 'amount', label: 'Cần thu', align: 'right', format: (l) => formatVnd(l.amount) },
    { key: 'collected', label: 'Đã thu', align: 'right', format: (l) => formatVnd(l.collected) },
    { key: 'status', label: 'Trạng thái', format: (l) => this.lineStatus(l)[0], badge: (l) => this.lineStatus(l)[1] },
    { key: 'note', label: 'Ghi chú', format: (l) => l.note ?? '' },
  ];

  readonly plans = signal<CollectionPlanView[]>([]);
  readonly openId = signal('');
  readonly current = computed(() => this.plans().find((p) => p.id === this.openId()));
  readonly search = signal('');
  readonly showCancelled = signal(false);
  readonly visible = computed(() => {
    const q = foldVi(this.search().trim());
    return this.plans().filter((p) => (this.showCancelled() || !p.isCancelled)
      && (!q || foldVi([p.code, p.note, ...p.lines.flatMap((l) => [l.code, l.name, l.assigneeName])].join(' ')).includes(q)));
  });

  readonly editing = signal(false);
  readonly busy = signal(false);
  readonly attempted = signal(false);
  readonly fromDate = signal('');
  readonly toDate = signal('');
  readonly note = signal('');
  readonly rows = signal<Row[]>([]);
  /** Người còn dùng được, kèm người đã giao trước đó dù tài khoản đã khoá (để sửa kế hoạch cũ không mất tên). */
  readonly users = computed(() => {
    const assigned = new Set(this.rows().map((r) => r.assigneeId));
    return this.store.users().filter((u) => u.status === 'ACTIVE' || assigned.has(u.id));
  });
  readonly customerOptions = computed(() => {
    const used = new Set(this.rows().map((r) => r.customerId));
    return this.store.customers().filter((c) => !used.has(c.id)).map((c) => ({ value: c.id, code: c.code, label: c.name, search: `${c.companyName ?? ''} ${c.phone ?? ''}` }));
  });
  readonly total = (key: 'due' | 'amount') => this.rows().reduce((s, r) => s + (r[key] ?? 0), 0);
  readonly issue = computed(() => {
    if (!this.fromDate() || !this.toDate()) return 'Chọn khoảng ngày của kế hoạch.';
    if (this.toDate() < this.fromDate()) return 'Đến ngày không được trước từ ngày.';
    if (!this.rows().length) return 'Thêm ít nhất một khách cần thu.';
    const noAmount = this.rows().find((r) => !r.amount);
    if (noAmount) return `${noAmount.name}: nhập số cần thu, hoặc bỏ khách này.`;
    const badDate = this.rows().find((r) => !r.planDate || r.planDate < this.fromDate() || r.planDate > this.toDate());
    if (badDate) return `${badDate.name}: ngày thu phải trong khoảng ngày của kế hoạch.`;
    return '';
  });

  constructor() { void this.load(); }

  private status(p: CollectionPlanView): [string, string] {
    if (p.isCancelled) return ['Đã huỷ', 'badge-muted'];
    if (!this.left(p)) return ['Thu đủ', 'badge-success'];
    if (p.toDate < this.today) return ['Hết hạn, chưa thu đủ', 'badge-danger'];
    return p.fromDate > this.today ? ['Chưa bắt đầu', 'badge-muted'] : ['Đang thu', 'badge-warning'];
  }

  private lineStatus(l: CollectionLineView): [string, string] {
    if (l.collected >= l.amount) return ['Thu đủ', 'badge-success'];
    if (l.planDate < this.today) return [l.collected ? 'Trễ, thu một phần' : 'Trễ', 'badge-danger'];
    return l.collected ? ['Thu một phần', 'badge-warning'] : ['Chưa đến ngày', 'badge-muted'];
  }

  async load() {
    try { this.plans.set(await this.svc.collectionPlans()); } catch (e) { this.toast.error(errorText(e)); }
  }

  async startEdit(p?: CollectionPlanView) {
    this.openId.set(p?.id ?? '');
    this.fromDate.set(p?.fromDate ?? this.today);
    this.toDate.set(p?.toDate ?? inDays(7));
    this.note.set(p?.note ?? '');
    this.attempted.set(false);
    this.rows.set((p?.lines ?? []).map((l) => ({ customerId: l.customerId, code: l.code, name: l.name, due: 0, oldestDue: '', amount: l.amount, planDate: l.planDate, assigneeId: l.assigneeId ?? '', note: l.note ?? '' })));
    this.editing.set(true);
    if (!p) await this.fillDue();
    else await this.withDue((list) => this.showDue(list));
  }

  private async withDue(use: (list: CollectionSuggestion[]) => void) {
    this.busy.set(true);
    try { use(await this.svc.collectionSuggestions(this.toDate())); } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  /** Cập nhật cột nợ đến hạn của các khách đã có; không đổi số cần thu đã nhập. */
  private showDue(list: CollectionSuggestion[]) {
    const due = new Map(list.map((s) => [s.customerId, s]));
    this.rows.update((rows) => rows.map((r) => ({ ...r, due: due.get(r.customerId)?.due ?? 0, oldestDue: due.get(r.customerId)?.oldestDue ?? '' })));
  }

  /** Thêm mọi khách có nợ đến hạn chưa có trong bảng; ngày thu là ngày đến hạn, nợ đã quá hạn thì ngày đầu của kế hoạch. */
  async fillDue() {
    await this.withDue((list) => {
      this.showDue(list);
      const used = new Set(this.rows().map((r) => r.customerId));
      const start = this.fromDate() > this.today ? this.fromDate() : this.today;
      const from = start > this.toDate() ? this.toDate() : start;
      const added = list.filter((s) => !used.has(s.customerId));
      this.rows.update((rows) => [...rows, ...added.map((s) => ({
        customerId: s.customerId, code: s.code, name: s.name, due: s.due, oldestDue: s.oldestDue, amount: s.due, planDate: s.oldestDue < from ? from : s.oldestDue, assigneeId: '', note: '',
      }))]);
      if (!list.length) this.toast.success(`Không khách nào có nợ đến hạn đến ${formatDay(this.toDate())}.`);
    });
  }

  addCustomer(id: string) {
    const c = this.store.customers().find((x) => x.id === id);
    if (!c) return;
    this.rows.update((rows) => [...rows, { customerId: c.id, code: c.code, name: c.name, due: 0, oldestDue: '', amount: null, planDate: this.fromDate(), assigneeId: '', note: '' }]);
    void this.withDue((list) => this.showDue(list));
  }

  patch(i: number, p: Partial<Row>) { this.rows.update((l) => l.map((r, x) => (x === i ? { ...r, ...p } : r))); }
  removeRow(i: number) { this.rows.update((l) => l.filter((_, x) => x !== i)); }

  async save() {
    this.attempted.set(true);
    if (this.busy() || this.issue()) return;
    this.busy.set(true);
    try {
      const p = await this.svc.saveCollectionPlan({
        fromDate: this.fromDate(), toDate: this.toDate(), note: this.note().trim() || undefined,
        lines: this.rows().map((r) => ({ customerId: r.customerId, amount: Math.round(r.amount ?? 0), planDate: r.planDate, assigneeId: r.assigneeId || undefined, note: r.note.trim() || undefined })),
      }, this.openId() || undefined);
      this.toast.success(`Đã lưu kế hoạch ${p.code}: ${p.lines.length} khách, ${formatVnd(this.target(p))}.`);
      await this.load();
      this.openId.set(p.id);
      this.editing.set(false);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async askCancel(p: CollectionPlanView) {
    const done = await this.dialogs.form({
      title: `Huỷ kế hoạch ${p.code}?`, message: 'Phiếu thu đã lập và công nợ không đổi.', confirmLabel: 'Huỷ kế hoạch', cancelLabel: 'Không huỷ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }], run: (v) => this.svc.cancelCollectionPlan(p.id, v['reason'] || undefined),
    });
    if (!done) return;
    this.toast.success(`Đã huỷ ${p.code}.`);
    await this.load();
  }

  async exportExcel(p: CollectionPlanView) {
    const vnd = (header: string) => ({ header, width: 16, numFmt: '#,##0' });
    try {
      await downloadWorkbook(exportFileName(`Kế hoạch thu nợ ${p.code}`), [{
        name: p.code,
        columns: [{ header: 'Mã khách', width: 13 }, { header: 'Khách hàng', width: 34 }, { header: 'Điện thoại', width: 14 }, { header: 'Ngày thu', width: 13 }, { header: 'Người phụ trách', width: 22 }, vnd('Cần thu'), vnd('Đã thu'), { header: 'Trạng thái', width: 18 }, { header: 'Ghi chú', width: 30 }],
        rows: p.lines.map((l) => [l.code, l.name, l.phone ?? '', formatDay(l.planDate), l.assigneeName ?? '', l.amount, l.collected, this.lineStatus(l)[0], l.note ?? '']),
      }]);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
