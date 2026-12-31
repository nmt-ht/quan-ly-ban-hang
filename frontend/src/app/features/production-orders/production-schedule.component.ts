/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService, errorText } from '../../core/api/api.service';
import { ProductionEstimate, ProductionSchedule, ScheduledOrder, TeamDay, TeamSchedule, WorkshopCapacity } from '../../core/models/production-schedule.models';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatDay } from '../../shared/period';
import { SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { CapacityDraft, TeamDraft, capacityDraft, capacityPayload, loadPercent, slackText } from './production-schedule.rules';

type Tab = 'orders' | 'teams' | 'estimate' | 'capacity';
const WEEK = ['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ nhật'];

/** /san-xuat/lich — lệnh đang mở bao giờ xong theo năng lực từng tổ, việc mỗi ngày của tổ, hẹn ngày cho đơn mới. */
@Component({
  selector: 'app-production-schedule',
  standalone: true,
  imports: [DateInputDirective, FormsModule, NavIconComponent, RouterLink, SearchSelectComponent],
  template: `
    <div class="page-header">
      <div><h1>Lịch sản xuất</h1><p class="subtitle">Xếp các lệnh đang mở vào giờ làm của từng tổ để biết lệnh nào xong ngày nào, có kịp hẹn khách không.</p></div>
      @if (tab() === 'orders' && schedule()?.orders?.length) { <div class="toolbar"><button type="button" class="btn" (click)="exportExcel()"><app-nav-icon name="download" />Xuất Excel</button></div> }
    </div>

    <div class="filters-bar">
      <div class="segmented" role="group" aria-label="Xem">
        <button type="button" [attr.aria-pressed]="tab() === 'orders'" (click)="show('orders')">Theo lệnh</button>
        <button type="button" [attr.aria-pressed]="tab() === 'teams'" (click)="show('teams')">Việc của tổ</button>
        <button type="button" [attr.aria-pressed]="tab() === 'estimate'" (click)="show('estimate')">Hẹn ngày đơn mới</button>
        <button type="button" [attr.aria-pressed]="tab() === 'capacity'" (click)="show('capacity')">Năng lực xưởng</button>
      </div>
      @if (tab() === 'orders' && lateCount()) { <button type="button" class="filter-toggle" [attr.aria-pressed]="lateOnly()" (click)="lateOnly.set(!lateOnly())">Chỉ lệnh trễ ({{ lateCount() }})</button> }
    </div>

    @if (tab() !== 'capacity' && capacity()?.missing?.length) {
      <p class="notice is-warning"><span>Chưa khai số người của {{ capacity()!.missing.join(', ') }}. Việc của các tổ này đang tạm tính theo số ngày trong quy trình.
        <button type="button" class="link-btn" (click)="show('capacity')">Khai năng lực xưởng</button></span></p>
    }

    @if (tab() === 'orders' && schedule(); as s) {
      @if (s.withoutSteps.length) {
        <p class="form-note"><span>{{ s.withoutSteps.length }} lệnh chưa có công đoạn nên không xếp lịch được:
          @for (x of s.withoutSteps.slice(0, 5); track x.id) { <a class="code-link num" [routerLink]="['/san-xuat', x.id]">{{ x.code }}</a>{{ $last ? '' : ', ' }} }{{ s.withoutSteps.length > 5 ? ' và ' + (s.withoutSteps.length - 5) + ' lệnh khác' : '' }}.</span></p>
      }
      @if (s.orders.length) {
        <div class="rp-surface rp-grid">
          <table class="book-table">
            <thead><tr><th scope="col">Lệnh</th><th scope="col">Thành phẩm</th><th scope="col">Công đoạn còn lại</th><th scope="col">Cần giao</th><th scope="col">Dự kiến xong</th><th scope="col">Vật tư</th><th scope="col">So với hẹn</th>@if (canPrioritise) { <th scope="col"><span class="visually-hidden">Ưu tiên</span></th> }</tr></thead>
            <tbody>
              @for (o of orders(); track o.id) {
                <tr>
                  <td><a class="code-link num" [routerLink]="['/san-xuat', o.id]">{{ o.code }}</a><small class="ps-sub">{{ o.status === 'NHAP' ? 'Chưa bắt đầu' : 'Đang làm' }}{{ o.urgent ? ', làm gấp' : '' }}</small></td>
                  <td class="ps-name">{{ o.productName }}<small class="ps-sub">{{ n(o.quantity) }} {{ o.unit }}, {{ o.customerName }}</small></td>
                  <td class="ps-steps">
                    @for (p of o.steps; track $index) { <span>{{ p.name }} <span class="num">{{ span(p.start, p.end) }}</span></span> } @empty { Đã làm xong, chờ nghiệm thu }
                    @if (o.gaps.length) { <small class="ps-sub text-warning">{{ o.gaps.join('; ') }}</small> }
                  </td>
                  <td class="num">{{ o.neededByDate ? day(o.neededByDate) : '—' }}</td>
                  <td class="num"><b>{{ o.finish ? day(o.finish) : 'Hơn 2 năm' }}</b></td>
                  <td class="ps-mat">
                    @if (o.material; as m) {
                      @if (m.status === 'DU') { Đủ } @else if (m.status === 'CHO_HANG') { Chờ hàng về {{ day(m.ready!) }} }
                      @else { <a class="code-link" [class.amt-neg]="m.status === 'THIEU'" routerLink="/san-xuat/vat-tu">{{ m.status === 'THIEU' ? 'Thiếu' : 'Chưa rõ ngày về' }}</a><small class="ps-sub">{{ missing(o) }}</small> }
                    } @else { Đã xuất }
                  </td>
                  <td [class.amt-neg]="o.late">{{ slack(o.finish, o.neededByDate) }}@if (o.heldBy; as h) { <small class="ps-sub">Chờ {{ h.team }} {{ h.days }} ngày</small> }</td>
                  @if (canPrioritise) { <td><button type="button" class="btn row-act-btn" [attr.aria-pressed]="o.urgent" [disabled]="busy()" (click)="toggleUrgent(o)">{{ o.urgent ? 'Bỏ gấp' : 'Làm gấp' }}<span class="visually-hidden"> {{ o.code }}</span></button></td> }
                </tr>
              } @empty { <tr><td class="book-none" [attr.colspan]="canPrioritise ? 8 : 7">Không còn lệnh trễ.</td></tr> }
            </tbody>
          </table>
        </div>
        <p class="hint">Lệnh làm gấp xếp trước, rồi đến lệnh có ngày cần giao sớm hơn. Công đoạn sau chỉ bắt đầu khi công đoạn trước xong cả lệnh. Lệnh chờ hàng về bắt đầu từ ngày nhà cung cấp hẹn giao; lệnh thiếu vật tư vẫn xếp như đủ, nên ngày xong chỉ đúng nếu mua kịp. Chưa tính đơn bán chưa lập lệnh.</p>
      } @else {
        <div class="card empty-state"><h3>Chưa có lệnh để xếp lịch</h3><p>Lệnh sản xuất chưa xong và có công đoạn sẽ hiện ở đây. Khai công đoạn ở <a class="code-link" routerLink="/san-xuat/quy-trinh">Quy trình sản xuất</a>.</p></div>
      }
    }

    @if (tab() === 'teams' && schedule(); as s) {
      @if (s.teams.length) {
        <div class="rp-surface rp-grid">
          <table class="book-table ps-load">
            <thead><tr><th scope="col">Tổ</th><th scope="col">Kín việc đến</th>@for (d of s.days; track d) { <th scope="col">{{ weekday(d) }} <span class="num">{{ short(d) }}</span></th> }</tr></thead>
            <tbody>
              @for (t of s.teams; track t.name) {
                <tr>
                  <th scope="row">{{ t.name }}<small class="ps-sub">{{ n(t.capacity) }} giờ công/ngày, còn {{ n(t.backlog) }} giờ</small></th>
                  <td class="num">{{ t.busyUntil ? day(t.busyUntil) : 'Đang rảnh' }}</td>
                  @for (d of t.days; track $index) {
                    <td class="ps-cell">
                      @if (d.jobs.length) {
                        <span class="ps-bar" aria-hidden="true"><span [style.width.%]="pct(d, t)"></span></span><small class="num">{{ pct(d, t) }}%</small>
                        @for (j of d.jobs; track $index) { <a class="ps-job" [routerLink]="['/san-xuat', j.orderId]" [title]="j.productName"><span class="num">{{ j.code }}</span> {{ j.step }} <span class="num">{{ n(j.hours) }}g</span></a> }
                      } @else { <small class="ps-free">Trống</small> }
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </div>
        <p class="hint">{{ s.days.length }} ngày làm việc tới. Phần trăm là giờ công đã xếp trên giờ công của tổ trong ngày; “g” là giờ công.</p>
      } @else { <div class="card empty-state"><h3>Chưa khai năng lực tổ nào</h3><p>Khai số người và giờ làm ở thẻ Năng lực xưởng.</p></div> }
    }

    @if (tab() === 'estimate') {
      <form class="card section-block" (ngSubmit)="estimate()">
        <h2 class="form-section-title">Nhận thêm đơn thì bao giờ xong?</h2>
        <div class="form-grid-3">
          <div class="field"><label for="ps-product">Thành phẩm</label><app-search-select inputId="ps-product" placeholder="Chọn thành phẩm…" searchPlaceholder="Tìm mã hoặc tên thành phẩm…" [options]="products()" [value]="productId()" (valueChange)="productId.set($event); result.set(null)" /></div>
          <div class="field"><label for="ps-qty">Số lượng</label><input id="ps-qty" type="number" min="0" step="any" class="num" name="quantity" [ngModel]="quantity()" (ngModelChange)="quantity.set($event); result.set(null)" /></div>
        </div>
        <button type="submit" class="btn btn-primary" [disabled]="busy() || !productId() || !(quantity()! > 0)">Tính ngày xong</button>
      </form>
      @if (result(); as r) {
        <section class="section-block" aria-live="polite" aria-label="Kết quả">
          <div class="rp-surface rp-grid">
            <table class="book-table">
              <thead><tr><th scope="col">Cách xếp</th><th scope="col">Dự kiến xong</th><th scope="col">Các công đoạn</th><th scope="col">Ảnh hưởng</th></tr></thead>
              <tbody>
                <tr><td>Xếp sau {{ r.openOrders }} lệnh đang mở</td><td class="num"><b>{{ r.normal.finish ? day(r.normal.finish) : 'Hơn 2 năm' }}</b></td><td class="ps-steps">@for (p of r.normal.steps; track $index) { <span>{{ p.name }} <span class="num">{{ span(p.start, p.end) }}</span></span> }</td><td>{{ r.normal.heldBy ? 'Chờ ' + r.normal.heldBy.team + ' ' + r.normal.heldBy.days + ' ngày' : 'Không phải chờ' }}</td></tr>
                <tr><td>Làm gấp, chen lên đầu</td><td class="num"><b>{{ r.urgent.finish ? day(r.urgent.finish) : 'Hơn 2 năm' }}</b></td><td class="ps-steps">@for (p of r.urgent.steps; track $index) { <span>{{ p.name }} <span class="num">{{ span(p.start, p.end) }}</span></span> }</td>
                  <td>@for (x of r.urgent.madeLate; track x.id) { <span class="ps-late"><a class="code-link num" [routerLink]="['/san-xuat', x.id]">{{ x.code }}</a> {{ x.customerName }} thành trễ: xong {{ x.finish ? day(x.finish) : 'sau hơn 2 năm' }}, hẹn {{ day(x.neededByDate) }}</span> } @empty { Không lệnh nào thành trễ }</td></tr>
              </tbody>
            </table>
          </div>
          @if (r.normal.gaps.length) { <p class="notice is-warning">Ngày này chỉ là ước lượng: {{ r.normal.gaps.join('; ') }}.</p> }
          @if (r.withoutSteps) { <p class="notice is-warning">{{ r.withoutSteps }} lệnh đang mở chưa có công đoạn nên chưa tính vào hàng chờ.</p> }
          <p class="hint">Tính từ hôm nay, coi như đủ vật tư và chưa trừ hàng còn trong kho. Đây là ngày xưởng làm xong, chưa gồm thời gian giao.</p>
        </section>
      }
    }

    @if (tab() === 'capacity' && draft(); as d) {
      <section class="card section-block" aria-labelledby="ps-teams">
        <h2 id="ps-teams" class="form-section-title">Các tổ</h2>
        <p class="hint">Tên tổ khớp với cột Tổ, bộ phận trong quy trình sản xuất.</p>
        <fieldset class="ps-set" [disabled]="!canManage">
          <div class="rp-surface rp-grid">
            <table class="line-table book-table">
              <thead><tr><th scope="col">Tổ</th><th scope="col" class="r">Số người</th><th scope="col" class="r">Giờ làm mỗi người mỗi ngày</th><th scope="col" class="r">Giờ công mỗi ngày</th><th scope="col"><span class="visually-hidden">Bỏ</span></th></tr></thead>
              <tbody>
                @for (t of d.teams; track $index; let i = $index) {
                  <tr>
                    <td><input type="text" maxlength="80" [attr.aria-label]="'Tên tổ ' + (i + 1)" [ngModel]="t.name" (ngModelChange)="patchTeam(i, { name: $event })" /></td>
                    <td class="r"><input type="number" min="1" step="1" class="num ps-num" [attr.aria-label]="'Số người của ' + t.name" [ngModel]="t.workers" (ngModelChange)="patchTeam(i, { workers: $event })" /></td>
                    <td class="r"><input type="number" min="0" max="24" step="0.5" class="num ps-num" [attr.aria-label]="'Giờ làm của ' + t.name" [ngModel]="t.hours" (ngModelChange)="patchTeam(i, { hours: $event })" /></td>
                    <td class="r num">{{ t.workers && t.hours ? n(t.workers * t.hours) : 'Chưa khai' }}</td>
                    <td>@if (canManage) { <button type="button" class="icon-action" title="Bỏ" [attr.aria-label]="'Bỏ ' + (t.name || 'tổ ' + (i + 1))" (click)="set({ teams: without(d.teams, i) })"><app-nav-icon name="trash" /></button> }</td>
                  </tr>
                } @empty { <tr><td class="book-none" colspan="5">Chưa có tổ nào.</td></tr> }
              </tbody>
            </table>
          </div>
          @if (canManage) { <button type="button" class="btn ps-add" (click)="set({ teams: d.teams.concat({ name: '', workers: null, hours: 8 }) })"><app-nav-icon name="plus" />Thêm tổ</button> }

          <h2 class="form-section-title">Ngày làm việc trong tuần</h2>
          <div class="ps-week">@for (w of week; track w; let i = $index) { <label><input type="checkbox" [checked]="d.workdays.includes(i + 1)" (change)="toggleDay(i + 1)" />{{ w }}</label> }</div>

          <h2 class="form-section-title">Ngày nghỉ lễ, nghỉ xưởng</h2>
          @for (h of d.holidays; track $index; let i = $index) {
            <div class="ps-off">
              <input appDate [attr.aria-label]="'Ngày nghỉ ' + (i + 1)" [ngModel]="h.date" (ngModelChange)="patchHoliday(i, { date: $event })" [ngModelOptions]="{ standalone: true }" />
              <input type="text" maxlength="120" placeholder="VD: Tết Dương lịch" [attr.aria-label]="'Lý do nghỉ ' + (i + 1)" [ngModel]="h.name" (ngModelChange)="patchHoliday(i, { name: $event })" />
              @if (canManage) { <button type="button" class="icon-action" title="Bỏ" [attr.aria-label]="'Bỏ ngày nghỉ ' + (i + 1)" (click)="set({ holidays: without(d.holidays, i) })"><app-nav-icon name="trash" /></button> }
            </div>
          } @empty { <p class="hint">Chưa khai ngày nghỉ nào. Tết và lễ cần nhập tay để lịch không xếp việc vào những ngày đó.</p> }
          @if (canManage) { <button type="button" class="btn ps-add" (click)="set({ holidays: d.holidays.concat({ date: '', name: '' }) })"><app-nav-icon name="plus" />Thêm ngày nghỉ</button> }
        </fieldset>
        @if (canManage) { <div class="toolbar ps-save"><button type="button" class="btn btn-primary" [disabled]="busy() || !dirty()" (click)="save()"><app-nav-icon name="check" />Lưu năng lực xưởng</button></div> }
      </section>
    }
  `,
  styles: `
    .ps-sub { display: block; color: var(--color-muted); }
    .ps-sub.text-warning { color: var(--color-warning); }
    .ps-name { min-width: 12rem; }
    .ps-mat { min-width: 9rem; }
    .ps-steps { min-width: 13rem; }
    .ps-steps > span, .ps-late { display: block; }
    .ps-load th[scope='row'] { min-width: 11rem; font-weight: 600; }
    .ps-load td { vertical-align: top; }
    .ps-cell { min-width: 9.5rem; }
    .ps-bar { display: inline-block; width: 4rem; height: 6px; margin-right: var(--space-2xs); background: var(--color-paper-2); border: var(--rule-hair) solid var(--color-rule); }
    .ps-bar > span { display: block; height: 100%; background: var(--color-accent); }
    .ps-job { display: block; color: inherit; font-size: var(--text-xs); }
    .ps-free { color: var(--color-muted); }
    .ps-set { border: 0; margin: 0; padding: 0; min-width: 0; }
    .ps-num { width: 6rem; text-align: right; }
    .ps-add { margin: var(--space-sm) 0 var(--space-md); }
    .ps-week { display: flex; flex-wrap: wrap; gap: var(--space-xs) var(--space-md); margin-bottom: var(--space-md); }
    .ps-week label { display: inline-flex; align-items: center; gap: var(--space-2xs); }
    .ps-off { display: flex; align-items: center; gap: var(--space-xs); margin-bottom: var(--space-xs); max-width: 32rem; }
    .ps-off input { min-width: 0; flex: 1; }
    .ps-save { margin-top: var(--space-sm); }
  `,
})
export class ProductionScheduleComponent {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly data = inject(DataStore);
  private readonly toast = inject(ToastService);
  readonly canManage = this.auth.can('bom.manage');
  readonly canPrioritise = this.auth.can('production.approve');
  readonly tab = signal<Tab>('orders');
  readonly schedule = signal<ProductionSchedule | null>(null);
  readonly capacity = signal<WorkshopCapacity | null>(null);
  readonly draft = signal<CapacityDraft | null>(null);
  readonly dirty = signal(false);
  readonly busy = signal(false);
  readonly lateOnly = signal(false);
  readonly productId = signal('');
  readonly quantity = signal<number | null>(null);
  readonly result = signal<ProductionEstimate | null>(null);

  readonly week = WEEK;
  readonly day = formatDay;
  readonly slack = slackText;
  readonly n = (x: number) => x.toLocaleString('vi-VN');
  readonly short = (d: string) => formatDay(d).slice(0, 5);
  readonly span = (a: string, b: string) => (a === b ? this.short(a) : `${this.short(a)} → ${this.short(b)}`);
  readonly weekday = (d: string) => ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][new Date(d).getUTCDay()];
  readonly pct = (d: TeamDay, t: TeamSchedule) => loadPercent(d, t.capacity);
  readonly without = <T>(l: T[], i: number) => l.filter((_, k) => k !== i);

  readonly missing = (o: ScheduledOrder) => (o.material?.missing ?? []).map((m) => `${m.name} ${this.n(m.short || m.undated)} ${m.unit}`).join(', ');

  readonly lateCount = computed(() => (this.schedule()?.orders ?? []).filter((o) => o.late).length);
  readonly orders = computed(() => (this.schedule()?.orders ?? []).filter((o) => !this.lateOnly() || o.late));
  readonly products = computed(() => this.data.products().filter((p) => p.type === 'THANH_PHAM').map((p) => ({ value: p.id, label: `${p.code} ${p.name}` })));

  constructor() { void this.load(); }

  show(tab: Tab) { this.tab.set(tab); if (tab !== 'estimate') void this.load(); }

  private async load() {
    try {
      const [s, c] = await Promise.all([this.api.get<ProductionSchedule>('/production-schedule'), this.api.get<WorkshopCapacity>('/production-capacity')]);
      this.schedule.set(s);
      this.capacity.set(c);
      if (!this.dirty()) this.draft.set(capacityDraft(c));
    } catch (e) { this.toast.error(errorText(e)); }
  }

  /** Chạy một việc gọi máy chủ, khoá nút trong lúc chờ. */
  private async run(work: () => Promise<void>) {
    this.busy.set(true);
    try { await work(); } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  toggleUrgent(o: ScheduledOrder) {
    return this.run(async () => {
      this.schedule.set(await this.api.patch<ProductionSchedule>(`/production-orders/${o.id}/urgent`, { urgent: !o.urgent }));
      if (!this.lateCount()) this.lateOnly.set(false);
      this.toast.success(o.urgent ? `${o.code} trở lại thứ tự theo ngày cần giao.` : `${o.code} được xếp làm trước.`);
    });
  }

  estimate() {
    const productId = this.productId(), quantity = this.quantity();
    return this.run(async () => {
      const r = await this.api.get<ProductionEstimate>(`/production-schedule/estimate?productId=${encodeURIComponent(productId)}&quantity=${quantity}`);
      if (productId === this.productId() && quantity === this.quantity()) this.result.set(r);
    });
  }

  set(p: Partial<CapacityDraft>) { this.draft.update((d) => ({ ...d!, ...p })); this.dirty.set(true); }
  patchTeam(i: number, p: Partial<TeamDraft>) { this.set({ teams: this.draft()!.teams.map((t, k) => (k === i ? { ...t, ...p } : t)) }); }
  patchHoliday(i: number, p: Partial<{ date: string; name: string }>) { this.set({ holidays: this.draft()!.holidays.map((h, k) => (k === i ? { ...h, ...p } : h)) }); }
  toggleDay(d: number) { const w = this.draft()!.workdays; this.set({ workdays: w.includes(d) ? w.filter((x) => x !== d) : [...w, d] }); }

  save() {
    return this.run(async () => {
      const c = await this.api.put<WorkshopCapacity>('/production-capacity', capacityPayload(this.draft()!));
      this.capacity.set(c);
      this.draft.set(capacityDraft(c));
      this.dirty.set(false);
      this.result.set(null);
      this.toast.success('Đã lưu năng lực xưởng. Lịch được xếp lại theo số mới.');
    });
  }

  async exportExcel() {
    try {
      const day = (d?: string) => (d ? formatDay(d) : '');
      await downloadWorkbook(exportFileName('Lịch sản xuất'), [{
        name: 'Lịch sản xuất',
        columns: ['Lệnh', 'Khách hàng', 'Thành phẩm', 'Số lượng', 'Làm gấp', 'Cần giao', 'Dự kiến xong', 'So với hẹn', 'Công đoạn còn lại', 'Vật tư', 'Lưu ý'].map((header, i) => ({ header, width: [12, 26, 30, 12, 10, 13, 14, 16, 50, 36, 40][i] })),
        rows: this.orders().map((o) => [
          o.code, o.customerName, o.productName, o.quantity, o.urgent ? 'x' : '', day(o.neededByDate), day(o.finish) || 'Hơn 2 năm', slackText(o.finish, o.neededByDate), o.steps.map((p) => `${p.name} ${this.span(p.start, p.end)}`).join('; '),
          !o.material ? 'Đã xuất' : o.material.status === 'DU' ? 'Đủ' : o.material.status === 'CHO_HANG' ? `Chờ hàng về ${day(o.material.ready)}` : `${o.material.status === 'THIEU' ? 'Thiếu' : 'Chưa rõ ngày về'}: ${this.missing(o)}`,
          [o.heldBy && `Chờ ${o.heldBy.team} ${o.heldBy.days} ngày`, ...o.gaps].filter(Boolean).join('; '),
        ]),
      }]);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
