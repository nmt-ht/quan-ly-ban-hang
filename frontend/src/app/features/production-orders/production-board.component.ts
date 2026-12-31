/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { BoardRow, BoardView, OutputView } from '../../core/models/production-step.models';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { formatDay, isoDay } from '../../shared/period';
import { ProductionStepService } from './production-step.service';
import { NO_TEAM, byTeam } from './production-step.rules';

/** /san-xuat/cong-doan — việc đang chờ của từng tổ trên các lệnh đang chạy, và sản lượng của từng người. */
@Component({
  selector: 'app-production-board',
  standalone: true,
  imports: [DateInputDirective, FormsModule, NavIconComponent, RouterLink],
  template: `
    <div class="page-header">
      <div><h1>Tiến độ công đoạn</h1><p class="subtitle">Mỗi tổ đang có bao nhiêu hàng chờ làm, việc nào trễ, và mỗi người đã làm được bao nhiêu.</p></div>
      @if (tab() === 'output' && output()?.rows?.length) { <div class="toolbar"><button type="button" class="btn" (click)="exportExcel()"><app-nav-icon name="download" />Xuất Excel</button></div> }
    </div>

    <div class="filters-bar">
      <div class="segmented" role="group" aria-label="Xem">
        <button type="button" [attr.aria-pressed]="tab() === 'work'" (click)="show('work')">Việc của tổ</button>
        <button type="button" [attr.aria-pressed]="tab() === 'output'" (click)="show('output')">Sản lượng theo người</button>
      </div>
      @if (tab() === 'work') {
        <select aria-label="Tổ" [value]="team()" (change)="team.set($any($event.target).value)">
          <option value="" [selected]="!team()">Tất cả tổ</option>@for (t of teams(); track t) { <option [value]="t" [selected]="t === team()">{{ t }}</option> }
        </select>
        <button type="button" class="filter-toggle" [attr.aria-pressed]="all()" (click)="all.set(!all())">Hiện cả công đoạn chưa có hàng chờ</button>
      } @else {
        <input appDate aria-label="Từ ngày" [ngModel]="from()" (ngModelChange)="setRange($event, to())" />
        <span aria-hidden="true">→</span>
        <input appDate aria-label="Đến ngày" [ngModel]="to()" (ngModelChange)="setRange(from(), $event)" />
      }
    </div>

    @if (tab() === 'work' && board(); as b) {
      @if (b.withoutSteps.length) {
        <p class="form-note" role="status"><span>{{ b.withoutSteps.length }} lệnh đang chạy không theo dõi công đoạn:
          @for (x of b.withoutSteps.slice(0, 5); track x.id) { <a class="code-link num" [routerLink]="['/san-xuat', x.id]">{{ x.code }}</a>{{ $last ? '' : ', ' }} }{{ b.withoutSteps.length > 5 ? ' và ' + (b.withoutSteps.length - 5) + ' lệnh khác' : '' }}.</span></p>
      }
      @for (g of groups(); track g.team) {
        <section class="section-block" [attr.aria-label]="g.team">
          <h2 class="form-section-title">{{ g.team }} @if (g.late) { <span class="amt-neg">({{ g.late }} việc trễ)</span> }</h2>
          <div class="rp-surface rp-grid">
            <table class="book-table">
              <thead><tr><th scope="col">Lệnh</th><th scope="col">Thành phẩm</th><th scope="col">Công đoạn</th><th scope="col" class="r">Đang chờ làm</th><th scope="col" class="r">Đạt / lệnh</th><th scope="col">Hạn công đoạn</th><th scope="col">Cần giao</th><th scope="col"><span class="visually-hidden">Ghi</span></th></tr></thead>
              <tbody>
                @for (r of g.rows; track r.stepId) {
                  <tr>
                    <td><a class="code-link num" [routerLink]="['/san-xuat', r.orderId]">{{ r.orderCode }}</a></td><td class="pb-name">{{ r.productName }}<small class="pb-pos pb-sub">{{ r.customerName }}</small></td>
                    <td>{{ r.name }} <small class="pb-pos">bước {{ r.position }}/{{ r.stepCount }}</small></td>
                    <td class="r num"><b>{{ r.waiting ? n(r.waiting) + ' ' + r.unit : '—' }}</b></td><td class="r num">{{ n(r.done) }} / {{ n(r.orderQuantity) }}</td>
                    <td class="num" [class.amt-neg]="r.late">{{ r.dueDate ? day(r.dueDate) : '—' }}{{ r.late ? ' (trễ)' : '' }}</td><td class="num">{{ r.neededByDate ? day(r.neededByDate) : '—' }}</td>
                    <td>@if (canRecord && r.waiting > 0) { <button type="button" class="btn row-act-btn" (click)="record(r)">Ghi sản lượng<span class="visually-hidden"> {{ r.name }} {{ r.orderCode }}</span></button> }</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>
      } @empty {
        <div class="card empty-state"><h3>Không có việc đang chờ</h3><p>Lệnh sản xuất đã bắt đầu và có công đoạn sẽ hiện ở đây. Khai công đoạn ở <a class="code-link" routerLink="/san-xuat/quy-trinh">Quy trình sản xuất</a>.</p></div>
      }
    }

    @if (tab() === 'output' && output(); as o) {
      <div class="rp-surface rp-grid">
        <table class="book-table">
          <thead><tr><th scope="col">Mã NV</th><th scope="col">Người làm</th><th scope="col">Công đoạn</th><th scope="col">Tổ</th><th scope="col" class="r">Đạt</th><th scope="col" class="r">Hỏng</th><th scope="col" class="r">Tỷ lệ hỏng</th>@if (o.showsPay) { <th scope="col" class="r">Tiền khoán</th> }</tr></thead>
          <tbody>
            @for (r of o.rows; track $index) {
              <tr><td class="code">{{ r.employeeCode }}</td><td>{{ r.employeeName }}</td><td>{{ r.stepName }}</td><td>{{ r.team }}</td><td class="r num">{{ n(r.quantity) }}</td><td class="r num">{{ r.scrap ? n(r.scrap) : '—' }}</td><td class="r num">{{ r.scrap ? rate(r) + '%' : '—' }}</td>@if (o.showsPay) { <td class="r num">{{ r.amount ? money(r.amount) : '—' }}</td> }</tr>
            } @empty { <tr><td class="book-none" [attr.colspan]="o.showsPay ? 8 : 7">Chưa ghi sản lượng nào trong khoảng ngày này.</td></tr> }
          </tbody>
          @if (o.showsPay && o.rows.length) { <tfoot><tr><td colspan="7">Cộng tiền khoán</td><td class="r num">{{ money(pay()) }}</td></tr></tfoot> }
        </table>
      </div>
    }
  `,
  styles: `
    .pb-name { min-width: 11rem; }
    .pb-sub { display: block; }
    .pb-pos { color: var(--color-muted); white-space: nowrap; }
  `,
})
export class ProductionBoardComponent {
  private readonly svc = inject(ProductionStepService);
  private readonly toast = inject(ToastService);
  readonly canRecord = inject(AuthService).can('production.update_progress');
  private readonly today = isoDay(new Date());
  readonly tab = signal<'work' | 'output'>('work');
  readonly board = signal<BoardView | null>(null);
  readonly output = signal<OutputView | null>(null);
  readonly team = signal('');
  readonly all = signal(false);
  readonly from = signal(`${this.today.slice(0, 7)}-01`);
  readonly to = signal(this.today);
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly n = (x: number) => x.toLocaleString('vi-VN');
  readonly rate = (r: { quantity: number; scrap: number }) => (Math.round((r.scrap / (r.quantity + r.scrap)) * 1000) / 10).toLocaleString('vi-VN');

  readonly teams = computed(() => [...new Set((this.board()?.rows ?? []).map((r) => r.team || NO_TEAM))].sort((a, b) => a.localeCompare(b, 'vi')));
  readonly groups = computed(() => byTeam((this.board()?.rows ?? []).filter((r) => (this.all() || r.waiting > 0) && (!this.team() || (r.team || NO_TEAM) === this.team()))));
  readonly pay = computed(() => (this.output()?.rows ?? []).reduce((s, r) => s + (r.amount ?? 0), 0));

  constructor() { void this.load(); }

  show(tab: 'work' | 'output') { this.tab.set(tab); void this.load(); }

  setRange(from: string, to: string) {
    if (!from || !to) return;
    this.from.set(from);
    this.to.set(to);
    void this.load();
  }

  private async load() {
    try {
      if (this.tab() === 'work') this.board.set(await this.svc.board());
      else {
        const from = this.from(), to = this.to(), o = await this.svc.output(from, to);
        if (from === this.from() && to === this.to()) this.output.set(o);
      }
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async record(r: BoardRow) {
    try {
      if (await this.svc.record({ id: r.stepId, name: r.name, waiting: r.waiting }, { code: r.orderCode, unit: r.unit, startDate: r.startDate })) await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async exportExcel() {
    const o = this.output()!;
    try {
      await downloadWorkbook(exportFileName(`Sản lượng công đoạn ${o.from} ${o.to}`), [{
        name: 'Sản lượng',
        columns: [{ header: 'Mã NV', width: 12 }, { header: 'Người làm', width: 28 }, { header: 'Công đoạn', width: 24 }, { header: 'Tổ', width: 18 }, { header: 'Đạt', width: 12 }, { header: 'Hỏng', width: 12 }, ...(o.showsPay ? [{ header: 'Tiền khoán', width: 16, numFmt: '#,##0' }] : [])],
        rows: o.rows.map((r) => [r.employeeCode, r.employeeName, r.stepName, r.team ?? '', r.quantity, r.scrap, ...(o.showsPay ? [r.amount ?? 0] : [])]),
      }]);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
