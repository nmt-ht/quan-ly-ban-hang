/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { AttendanceMark, PieceworkRow, PieceworkView, TimesheetLineView, TimesheetView } from '../../core/models/payroll.models';
import { AccountingService } from '../../core/services/accounting.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { MonthPickerComponent } from '../../shared/month-picker/month-picker.component';
import { formatDay, isoDay } from '../../shared/period';

const MARKS: { value: AttendanceMark; key: string; label: string }[] = [
  { value: 'X', key: 'X', label: 'Đủ công' }, { value: 'N', key: 'N', label: 'Nửa công' }, { value: 'P', key: 'P', label: 'Nghỉ phép' },
  { value: 'L', key: 'L', label: 'Nghỉ lễ' }, { value: 'O', key: 'O', label: 'Nghỉ ốm' }, { value: 'K', key: 'K', label: 'Không lương' }, { value: '', key: '·', label: 'Ngày nghỉ' },
];
const PAID: Partial<Record<AttendanceMark, number>> = { X: 1, N: 0.5, P: 1, L: 1 };
const WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const blankPiece = (date: string) => ({ employeeId: '', date, description: '', quantity: null as number | null, unitPrice: null as number | null, productionOrderId: '' });

/** Tổng ngày hưởng lương của một dòng công (khớp backend timesheet.rules.ts). */
export const paidDays = (marks: AttendanceMark[]): number => marks.reduce((s, m) => s + (PAID[m] ?? 0), 0);

/** /ke-toan/cham-cong — bảng chấm công tháng và lương khoán theo sản lượng; cả hai là đầu vào của bảng lương. */
@Component({
  selector: 'app-accounting-timesheets',
  standalone: true,
  imports: [DataTableComponent, DateInputDirective, FormsModule, MoneyInputDirective, MonthPickerComponent, NavIconComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Chấm công, lương khoán</h1>
        <p class="subtitle">Tháng có bảng công thì lương tính theo ngày công. Tháng không chấm công thì mọi người hưởng đủ lương tháng.</p>
      </div>
      @if (tab() === 'days' && sheet()?.saved) {
        <div class="toolbar"><button type="button" class="btn" (click)="exportSheet()"><app-nav-icon name="download" />Xuất Excel</button></div>
      }
    </div>

    <div class="filters-bar">
      <app-month-picker ariaLabel="Tháng chấm công" [value]="period()" (valueChange)="setPeriod($event)" />
      <div class="segmented" role="group" aria-label="Xem">
        <button type="button" [attr.aria-pressed]="tab() === 'days'" (click)="tab.set('days')">Chấm công</button>
        <button type="button" [attr.aria-pressed]="tab() === 'pieces'" (click)="tab.set('pieces')">Lương khoán</button>
      </div>
    </div>

    @if (locked()) { <p class="form-note">Tháng này đã chốt bảng lương nên chỉ xem. Muốn sửa thì huỷ bảng lương trước.</p> }

    @if (tab() === 'days') {
      @if (sheet(); as s) {
        @if (!s.locked && s.lines.length) {
          <div class="filters-bar">
            <div class="segmented" role="group" aria-label="Ký hiệu để chấm">
              @for (m of marks; track m.value) {
                <button type="button" [attr.aria-pressed]="brush() === m.value" (click)="brush.set(m.value)"><b class="num">{{ m.key }}</b>{{ m.label }}</button>
              }
            </div>
            <label class="ts-standard" for="ts-std">Công chuẩn <input id="ts-std" type="number" min="1" max="31" step="0.5" class="num ts-num" [ngModel]="s.standardDays" (ngModelChange)="patch({ standardDays: $event })" /></label>
          </div>
          <p class="hint">Chọn ký hiệu rồi bấm vào ô. Bấm số ngày ở đầu cột để chấm cả công ty. Dùng bàn phím thì gõ thẳng X, N, P, L, O, K và phím mũi tên.</p>
        }
        <div class="rp-surface rp-grid">
          <table class="line-table book-table ts-table">
            <thead><tr>
              <th scope="col" class="ts-name">Nhân viên</th>
              @for (d of days(); track d.n) {
                <th scope="col" class="c" [class.ts-sunday]="d.sunday">
                  <button type="button" class="ts-day" [disabled]="s.locked" [attr.aria-label]="'Chấm cả cột ngày ' + d.n" (click)="fillDay(d.n - 1)"><span>{{ d.weekday }}</span>{{ d.n }}</button>
                </th>
              }
              <th scope="col" class="r">Hưởng lương</th><th scope="col" class="r" title="Giờ làm thêm ngày thường">Thêm 150%</th><th scope="col" class="r" title="Giờ làm thêm ngày nghỉ">Thêm 200%</th><th scope="col" class="r" title="Giờ làm thêm ngày lễ">Thêm 300%</th>
            </tr></thead>
            <tbody (keydown)="onKey($event)">
              @for (l of s.lines; track l.employeeId; let row = $index) {
                <tr>
                  <td class="ts-name">{{ l.name }}<small>{{ l.code }}{{ l.payType === 'KHOAN' ? ', khoán' : '' }}{{ l.isNew ? ', chưa lưu công' : '' }}</small></td>
                  @for (d of days(); track d.n) {
                    <td class="ts-cell" [class.ts-sunday]="d.sunday">
                      <button type="button" class="ts-mark num" [attr.data-mark]="l.marks[d.n - 1]" [attr.data-at]="row + ':' + (d.n - 1)" [disabled]="s.locked"
                        [attr.aria-label]="l.name + ', ngày ' + d.n + ': ' + labelOf(l.marks[d.n - 1])" (click)="mark(row, d.n - 1, brush())">{{ l.marks[d.n - 1] || '·' }}</button>
                    </td>
                  }
                  <td class="r num"><b>{{ paid(l) }}</b></td>
                  @for (k of otKeys; track k.key) {
                    <td class="r"><input type="number" min="0" step="0.5" class="num ts-num" [disabled]="s.locked" [attr.aria-label]="k.label + ' của ' + l.name" [ngModel]="l[k.key] || null" (ngModelChange)="patchLine(row, k.key, $event)" placeholder="0" /></td>
                  }
                </tr>
              } @empty { <tr><td class="book-none" [attr.colspan]="days().length + 5">Chưa có nhân viên đang làm việc.</td></tr> }
            </tbody>
          </table>
        </div>
        @if (!s.locked && s.lines.length) {
          <div class="form-actions-bar">
            <span class="hint" role="status">{{ dirty() ? 'Có thay đổi chưa lưu' : s.saved ? 'Đã lưu' + (s.updatedBy ? ', ' + s.updatedBy : '') : 'Bảng gợi ý, chưa lưu nên chưa tính vào lương' }}</span>
            <div class="form-actions">
              @if (s.saved) { <button type="button" class="btn btn-danger-ghost" [disabled]="busy()" (click)="clear()">Bỏ bảng công</button> }
              <button type="button" class="btn btn-primary" [disabled]="busy() || (s.saved && !dirty())" (click)="save()"><app-nav-icon name="check" />Lưu bảng công</button>
            </div>
          </div>
        }
      }
    } @else {
      @if (pieces(); as p) {
        @if (!p.locked) {
          <section class="card section-block" aria-labelledby="lk-form">
            <h2 id="lk-form" class="form-section-title">Ghi sản lượng</h2>
            <div class="form-grid-3">
              <div class="field"><label for="lk-emp">Nhân viên <span class="required-mark">*</span></label>
                <select id="lk-emp" [(ngModel)]="piece.employeeId"><option value="">— Chọn —</option>@for (e of sheet()?.lines ?? []; track e.employeeId) { <option [value]="e.employeeId">{{ e.code }} {{ e.name }}</option> }</select></div>
              <div class="field"><label for="lk-date">Ngày <span class="required-mark">*</span></label><input id="lk-date" appDate [max]="today" [(ngModel)]="piece.date" /></div>
              <div class="field"><label for="lk-order">Lệnh sản xuất</label>
                <select id="lk-order" [(ngModel)]="piece.productionOrderId"><option value="">Không gắn lệnh</option>@for (o of p.orders; track o.id) { <option [value]="o.id">{{ o.code }} {{ o.productName }}</option> }</select>
                <span class="hint">Gắn lệnh thì tính là nhân công trực tiếp của lệnh khi tính giá thành.</span></div>
              <div class="field"><label for="lk-desc">Công việc <span class="required-mark">*</span></label><input id="lk-desc" type="text" maxlength="200" placeholder="VD: May áo sơ mi" [(ngModel)]="piece.description" /></div>
              <div class="field"><label for="lk-qty">Số lượng <span class="required-mark">*</span></label><input id="lk-qty" type="number" min="0" class="num" [(ngModel)]="piece.quantity" /></div>
              <div class="field"><label for="lk-price">Đơn giá <span class="required-mark">*</span></label><input id="lk-price" type="text" appMoney class="num" placeholder="0" [(ngModel)]="piece.unitPrice" /></div>
            </div>
            <div class="toolbar">
              <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="addPiece()"><app-nav-icon name="plus" />Thêm, {{ money((piece.quantity || 0) * (piece.unitPrice || 0)) }}</button>
            </div>
          </section>
        }
        @if (p.rows.length) { <dl class="list-totals"><div><dt>Lương khoán tháng {{ monthLabel() }}</dt><dd class="num">{{ money(pieceTotal()) }}</dd></div></dl> }
        <app-data-table [columns]="pieceColumns" [rows]="p.rows" [actions]="p.locked ? undefined : pieceActions()" emptyTitle="Chưa có lương khoán" emptyHint="Ghi sản lượng của từng người, cuối tháng cộng vào bảng lương." />
      }
    }

    <ng-template #pieceActionsTpl let-r>
      @if (r.fromStep) { <span class="hint" title="Xoá ở phần Công đoạn của lệnh sản xuất">Từ công đoạn</span> } @else {
      <button type="button" class="icon-action" [attr.aria-label]="'Xoá ' + r.description + ' của ' + r.employeeName" title="Xoá" (click)="removePiece(r)"><app-nav-icon name="trash" /></button> }
    </ng-template>
  `,
  styles: [`
    .segmented { flex-wrap: wrap; }
    .ts-standard { display: inline-flex; align-items: center; gap: var(--space-2xs); font-size: var(--text-sm); color: var(--color-ink-2); }
    .ts-num { width: 4.5rem; text-align: right; }
    .ts-table .ts-cell, .ts-table th.c { padding: 2px; text-align: center; }
    .ts-name { position: sticky; left: 0; z-index: 1; min-width: 10rem; background: var(--color-surface); }
    thead .ts-name { background: var(--color-paper-2); }
    .ts-name small { display: block; font-size: var(--text-xs); color: var(--color-muted); }
    .ts-sunday { background: var(--color-paper-2); }
    .ts-day { display: inline-flex; flex-direction: column; align-items: center; width: 1.9rem; padding: 2px 0; border: none; background: none; color: inherit; font: inherit; cursor: pointer; }
    .ts-day span { font-weight: 400; font-size: var(--text-2xs); }
    .ts-mark { width: 1.9rem; height: 1.9rem; border: var(--rule-hair) solid transparent; border-radius: var(--radius-control); background: none; color: var(--color-ink); font-size: var(--text-sm); cursor: pointer; }
    .ts-mark[data-mark=''] { color: var(--color-muted); }
    .ts-mark[data-mark='P'], .ts-mark[data-mark='L'] { background: var(--color-info-tint); color: var(--color-info); }
    .ts-mark[data-mark='N'], .ts-mark[data-mark='O'] { background: var(--color-warning-tint); color: var(--color-warning); }
    .ts-mark[data-mark='K'] { background: var(--color-danger-tint); color: var(--color-danger); }
    .ts-mark:disabled, .ts-day:disabled { cursor: default; }
    @media (hover: hover) { .ts-mark:not(:disabled):hover, .ts-day:not(:disabled):hover { border-color: var(--color-rule-strong); color: var(--color-ink); } }
  `],
})
export class AccountingTimesheetsComponent {
  private readonly svc = inject(AccountingService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  readonly money = formatVnd;
  readonly marks = MARKS;
  readonly today = isoDay(new Date());
  readonly otKeys = [{ key: 'otWeekday', label: 'Giờ làm thêm ngày thường' }, { key: 'otWeekend', label: 'Giờ làm thêm ngày nghỉ' }, { key: 'otHoliday', label: 'Giờ làm thêm ngày lễ' }] as const;

  readonly tab = signal<'days' | 'pieces'>('days');
  readonly period = signal(this.today.slice(0, 7));
  readonly sheet = signal<TimesheetView | null>(null);
  readonly pieces = signal<PieceworkView | null>(null);
  readonly brush = signal<AttendanceMark>('K');
  readonly dirty = signal(false);
  readonly busy = signal(false);
  readonly locked = computed(() => !!this.sheet()?.locked);
  readonly monthLabel = computed(() => this.period().split('-').reverse().join('/'));
  readonly pieceTotal = computed(() => (this.pieces()?.rows ?? []).reduce((s, r) => s + r.amount, 0));
  readonly days = computed(() => {
    const s = this.sheet();
    if (!s) return [];
    const [y, m] = s.period.split('-').map(Number);
    return Array.from({ length: s.days }, (_, i) => {
      const w = new Date(y, m - 1, i + 1).getDay();
      return { n: i + 1, weekday: WEEKDAYS[w], sunday: w === 0 };
    });
  });
  readonly paid = (l: TimesheetLineView) => paidDays(l.marks).toLocaleString('vi-VN');
  readonly labelOf = (m: AttendanceMark) => MARKS.find((x) => x.value === m)!.label.toLowerCase();
  piece = blankPiece(this.today);

  private readonly pieceActionsRef = viewChild<TemplateRef<{ $implicit: PieceworkRow }>>('pieceActionsTpl');
  readonly pieceActions = computed(() => this.pieceActionsRef());
  readonly pieceColumns: DataTableColumn<PieceworkRow>[] = [
    { key: 'date', label: 'Ngày', format: (r) => formatDay(r.date), mono: true },
    { key: 'employeeName', label: 'Nhân viên', format: (r) => `${r.employeeCode} ${r.employeeName}` },
    { key: 'description', label: 'Công việc' },
    { key: 'orderCode', label: 'Lệnh sản xuất', format: (r) => r.orderCode ?? '', mono: true },
    { key: 'quantity', label: 'Số lượng', align: 'right', format: (r) => r.quantity.toLocaleString('vi-VN') },
    { key: 'unitPrice', label: 'Đơn giá', align: 'right', format: (r) => formatVnd(r.unitPrice) },
    { key: 'amount', label: 'Thành tiền', align: 'right', format: (r) => formatVnd(r.amount) },
  ];

  private seq = 0;
  constructor() { void this.load(); }

  async load() {
    const seq = ++this.seq;
    try {
      const [sheet, pieces] = await Promise.all([this.svc.timesheet(this.period()), this.svc.piecework(this.period())]);
      if (seq !== this.seq) return; // đã chuyển sang tháng khác
      this.sheet.set(sheet);
      this.pieces.set(pieces);
      this.dirty.set(false);
    } catch (e) { if (seq === this.seq) this.toast.error(errorText(e)); }
  }

  async setPeriod(period: string) {
    if (period === this.period()) return;
    const from = this.period();
    this.period.set(period);
    if (this.dirty() && !(await this.dialogs.ask({ title: 'Bỏ thay đổi chưa lưu?', message: 'Bảng công đang sửa chưa được lưu. Chuyển tháng thì các thay đổi này mất.', confirmLabel: 'Chuyển tháng', cancelLabel: 'Ở lại', tone: 'danger' }))) {
      this.period.set(from);
      return;
    }
    // Ngày ghi sản lượng đi theo tháng đang xem.
    this.piece.date = period === this.today.slice(0, 7) ? this.today : `${period}-01`;
    await this.load();
  }

  patch(p: Partial<TimesheetView>) {
    this.sheet.update((s) => (s ? { ...s, ...p } : s));
    this.dirty.set(true);
  }

  private edit(row: number, change: (l: TimesheetLineView) => TimesheetLineView) {
    this.patch({ lines: this.sheet()!.lines.map((l, i) => (i === row ? change(l) : l)) });
  }

  mark(row: number, day: number, value: AttendanceMark) { this.edit(row, (l) => ({ ...l, marks: l.marks.map((m, i) => (i === day ? value : m)) })); }
  patchLine(row: number, key: 'otWeekday' | 'otWeekend' | 'otHoliday', value: number | null) { this.edit(row, (l) => ({ ...l, [key]: Number(value) || 0 })); }
  fillDay(day: number) { this.patch({ lines: this.sheet()!.lines.map((l) => ({ ...l, marks: l.marks.map((m, i) => (i === day ? this.brush() : m)) })) }); }

  /** Gõ ký hiệu vào ô đang chọn, mũi tên để đi sang ô bên. */
  onKey(e: KeyboardEvent) {
    const at = (e.target as HTMLElement).dataset?.['at'];
    if (!at || e.ctrlKey || e.metaKey || e.altKey) return;
    const [row, day] = at.split(':').map(Number);
    const move = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
    const typed = e.key === 'Delete' || e.key === 'Backspace' ? '' : (e.key.toUpperCase() as AttendanceMark);
    const known = MARKS.some((m) => m.value === typed);
    if (!move && !known) return;
    e.preventDefault();
    if (known && !move) this.mark(row, day, typed);
    const [dr, dd] = move ?? [0, 1];
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-at="${row + dr}:${day + dd}"]`)?.focus();
  }

  async save() {
    const s = this.sheet();
    if (!s || this.busy()) return;
    this.busy.set(true);
    try {
      this.sheet.set(await this.svc.saveTimesheet(s.period, {
        standardDays: Number(s.standardDays), lines: s.lines.map(({ employeeId, marks, otWeekday, otWeekend, otHoliday }) => ({ employeeId, marks, otWeekday, otWeekend, otHoliday })),
      }));
      this.dirty.set(false);
      this.toast.success(`Đã lưu bảng công tháng ${this.monthLabel()}. Bảng lương tháng này tính theo ngày công.`);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async clear() {
    const ok = await this.dialogs.ask({ title: `Bỏ bảng công tháng ${this.monthLabel()}?`, message: 'Xoá hẳn công đã chấm của tháng. Bảng lương tháng này trở lại tính đủ lương tháng cho mọi người.', confirmLabel: 'Bỏ bảng công', cancelLabel: 'Giữ lại', tone: 'danger' });
    if (!ok) return;
    try { await this.svc.clearTimesheet(this.period()); this.toast.success('Đã bỏ bảng công.'); await this.load(); } catch (e) { this.toast.error(errorText(e)); }
  }

  async addPiece() {
    const p = this.piece;
    if (!p.employeeId || !p.date || !p.description.trim() || !p.quantity || !p.unitPrice) { this.toast.error('Chọn nhân viên, nhập công việc, số lượng và đơn giá.'); return; }
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.svc.addPiecework({ employeeId: p.employeeId, date: p.date, description: p.description.trim(), quantity: p.quantity, unitPrice: p.unitPrice, productionOrderId: p.productionOrderId || undefined });
      this.toast.success('Đã ghi lương khoán.');
      this.piece = { ...p, employeeId: '', quantity: null }; // cùng công việc cho người tiếp theo
      this.pieces.set(await this.svc.piecework(this.period()));
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async removePiece(r: PieceworkRow) {
    if (!(await this.dialogs.ask({ title: `Xoá ${formatVnd(r.amount)} lương khoán của ${r.employeeName}?`, message: `${r.description}, ngày ${formatDay(r.date)}. Xoá rồi không lấy lại được.`, confirmLabel: 'Xoá', tone: 'danger' }))) return;
    try { await this.svc.removePiecework(r.id); this.pieces.set(await this.svc.piecework(this.period())); } catch (e) { this.toast.error(errorText(e)); }
  }

  async exportSheet() {
    const s = this.sheet()!;
    try {
      await downloadWorkbook(exportFileName(`Bảng chấm công ${s.period}`), [{
        name: 'Chấm công',
        columns: [{ header: 'Mã', width: 12 }, { header: 'Họ tên', width: 28 }, ...this.days().map((d) => ({ header: String(d.n), width: 4 })), { header: 'Hưởng lương', width: 12 }, { header: 'Thêm 150%', width: 11 }, { header: 'Thêm 200%', width: 11 }, { header: 'Thêm 300%', width: 11 }],
        rows: s.lines.map((l) => [l.code, l.name, ...l.marks, paidDays(l.marks), l.otWeekday, l.otWeekend, l.otHoliday]),
      }]);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
