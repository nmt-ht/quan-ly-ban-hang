/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiService, errorText } from '../../core/api/api.service';
import { MaterialNeed, MaterialNeeds } from '../../core/models/material-needs.models';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatDay } from '../../shared/period';
import { SearchOption, SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { ReorderDraft } from '../inventory/reorder.rules';
import { BuyChoice, BuyGroup, buyGroups, needStatus, purchaseNote } from './material-needs.rules';

/** /san-xuat/vat-tu — vật tư các lệnh chưa bắt đầu còn cần, đã có tới đâu, phải mua gì trước ngày nào. */
@Component({
  selector: 'app-material-needs',
  standalone: true,
  imports: [FormsModule, NavIconComponent, RouterLink, SearchSelectComponent],
  template: `
    <div class="page-header">
      <div><h1>Nhu cầu vật tư</h1><p class="subtitle">Các lệnh chưa bắt đầu cần vật tư gì, tồn kho và hàng đang về đủ tới đâu, còn thiếu thì phải đặt hàng chậm nhất ngày nào.</p></div>
      @if (rows().length) { <div class="toolbar"><button type="button" class="btn" (click)="exportExcel()"><app-nav-icon name="download" />Xuất Excel</button></div> }
    </div>

    <div class="filters-bar">
      <div class="segmented" role="group" aria-label="Xem">
        <button type="button" [attr.aria-pressed]="!all()" (click)="all.set(false)">Còn thiếu ({{ shortCount() }})</button>
        <button type="button" [attr.aria-pressed]="all()" (click)="all.set(true)">Tất cả ({{ needs()?.rows?.length ?? 0 }})</button>
      </div>
      <button type="button" class="filter-toggle" [attr.aria-pressed]="withOrders()" [disabled]="busy()" (click)="toggleOrders()">Tính cả đơn bán chưa lập lệnh</button>
    </div>

    @if (needs(); as d) {
      @if (d.withoutBom.length) {
        <p class="notice is-warning"><span>Chưa có định mức nên không biết cần vật tư gì:
          @for (x of d.withoutBom.slice(0, 5); track $index) { <a class="code-link num" [routerLink]="[x.kind === 'LENH' ? '/san-xuat' : '/don-hang', x.orderId]">{{ x.code }}</a> {{ x.productName }}{{ $last ? '' : ', ' }} }{{ d.withoutBom.length > 5 ? ' và ' + (d.withoutBom.length - 5) + ' dòng khác' : '' }}.</span></p>
      }
      @if (rows().length) {
        <div class="rp-surface rp-grid">
          <table class="line-table book-table mn-table">
            <thead><tr>
              @if (canBuy) { <th scope="col" class="check-col"><span class="visually-hidden">Chọn mua</span></th> }
              <th scope="col">Vật tư</th><th scope="col" class="r">Cần</th><th scope="col" class="r">Tồn</th><th scope="col">Đang về</th><th scope="col">Tình trạng</th><th scope="col">Hạn đặt hàng</th>
              @if (canBuy) { <th scope="col" class="r">Mua thêm</th><th scope="col">Nhà cung cấp</th> } @else { <th scope="col">Nhà cung cấp</th> }
            </tr></thead>
            <tbody>
              @for (r of rows(); track r.productId) {
                <tr>
                  @if (canBuy) { <td class="check-col">@if (!r.made) { <input type="checkbox" [checked]="choice(r).picked" (change)="patch(r, { picked: $any($event.target).checked })" [attr.aria-label]="'Chọn mua ' + r.code" /> }</td> }
                  <td class="mn-name"><span class="num">{{ r.code }}</span> {{ r.name }}
                    <details class="mn-uses"><summary>{{ r.uses.length }} {{ withOrders() ? 'lệnh, đơn' : 'lệnh' }} cần</summary>
                      @for (u of r.uses; track $index) {
                        <span class="mn-use"><a class="code-link num" [routerLink]="[u.kind === 'LENH' ? '/san-xuat' : '/don-hang', u.orderId]">{{ u.code }}</a> {{ u.productName }}, {{ u.customerName }}: {{ n(u.quantity) }} {{ r.unit }}, làm từ {{ day(u.start) }}{{ u.kind === 'DON_BAN' ? ', chưa lập lệnh' : '' }}@if (u.short > 0) { <b class="amt-neg">, thiếu {{ n(u.short) }}</b> }</span>
                      }
                    </details>
                  </td>
                  <td class="r num">{{ n(r.need) }}<small class="mn-sub">{{ r.unit }}</small></td>
                  <td class="r num" [class.amt-neg]="r.stock < 0">{{ n(r.stock) }}@if (r.min) { <small class="mn-sub">Tối thiểu {{ n(r.min) }}</small> }</td>
                  <td class="mn-coming">@for (o of r.orders; track $index) { <span class="mn-use"><a class="code-link num" [routerLink]="['/mua-hang', o.orderId]">{{ o.code }}</a><small class="mn-sub num">{{ n(o.quantity) }} {{ r.unit }}</small><small class="mn-sub">{{ note(o, d.today) }}</small></span> } @empty { — }</td>
                  <td class="mn-status"><span [class.amt-neg]="r.short > 0">{{ status(r) }}</span>
                    @if (r.made && r.short > 0) { <small class="mn-sub">Là thành phẩm, cần làm thêm chứ không mua</small> }
                    @if (r.transfer > 0) { <small class="mn-sub mn-warn">Chuyển {{ n(r.transfer) }} {{ r.unit }} từ kho khác về kho ngầm định</small> }
                  </td>
                  <td class="num">@if (r.orderBy) { <b [class.amt-neg]="r.orderBy < d.today">{{ r.orderBy < d.today ? 'Đặt ngay' : day(r.orderBy) }}</b><small class="mn-sub">Cần có {{ day(r.needBy!) }}</small>@if (r.supplier?.leadDays) { <small class="mn-sub">Giao {{ r.supplier!.leadDays }} ngày</small> } } @else { — }</td>
                  @if (canBuy) {
                    <td class="r">@if (!r.made) { <input type="number" min="0" step="any" class="num mn-num" placeholder="0" [attr.aria-label]="'Số lượng mua ' + r.code" [ngModel]="choice(r).quantity" (ngModelChange)="patch(r, { quantity: $event, picked: $event > 0 })" /> } @else { — }</td>
                    <td class="mn-supplier">@if (!r.made) { <app-search-select [options]="suppliers()" [value]="choice(r).supplierId" (valueChange)="patch(r, { supplierId: $event })" emptyLabel="Chưa rõ" placeholder="Chưa rõ" [ariaLabel]="'Nhà cung cấp cho ' + r.code" /> } @else { — }</td>
                  } @else { <td>{{ r.supplier?.name ?? '—' }}</td> }
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (canBuy && groups().length) {
          <section class="mn-buy" aria-labelledby="mn-buy">
            <h2 id="mn-buy" class="form-section-title">Lập đơn mua hàng</h2>
            <div class="toolbar">@for (g of groups(); track g.supplierId; let first = $first) { <button type="button" class="btn" [class.btn-primary]="first" (click)="createOrder(g)"><app-nav-icon name="plus" />{{ supplierName(g.supplierId) }} ({{ g.lines.length }} dòng)</button> }</div>
            <p class="hint">Mở đơn mua điền sẵn các dòng đã chọn, chưa lưu gì cho tới khi bấm Tạo đơn mua hàng.</p>
          </section>
        }
        <p class="hint">Tồn và hàng đang về chia cho lệnh làm gấp trước, rồi đến lệnh cần giao sớm. Lệnh đang làm không tính vì vật tư đã xuất lúc bắt đầu. Số mua thêm gồm cả phần để tồn không xuống dưới mức tối thiểu. Hạn đặt hàng tính theo <a class="code-link" routerLink="/san-xuat/lich">Lịch sản xuất</a> và số ngày giao hàng khai ở nhà cung cấp.</p>
      } @else if (d.rows.length) {
        <div class="card empty-state"><h3>Đủ vật tư cho mọi lệnh</h3><p>Tồn kho và hàng đang về đủ cho {{ d.rows.length }} vật tư mà các lệnh đang chờ cần.</p><button type="button" class="btn" (click)="all.set(true)">Xem tất cả</button></div>
      } @else {
        <div class="card empty-state"><h3>Không có lệnh nào chờ vật tư</h3><p>Lệnh sản xuất chưa bắt đầu và thành phẩm có định mức thì vật tư cần dùng hiện ở đây.</p></div>
      }
    }
  `,
  styles: `
    .mn-table td { vertical-align: top; }
    .mn-table td.check-col > input[type='checkbox'] { width: auto; min-width: 0; min-height: 0; margin-top: 3px; }
    .mn-sub { display: block; color: var(--color-muted); font-weight: 400; }
    .mn-warn { color: var(--color-warning); }
    .mn-name { min-width: 13rem; }
    .mn-uses summary { color: var(--color-muted); font-size: var(--text-xs); cursor: pointer; }
    .mn-use { display: block; font-size: var(--text-xs); }
    .mn-coming { min-width: 7rem; }
    .mn-status { min-width: 8rem; }
    .mn-supplier app-search-select { display: block; width: 14rem; }
    .mn-num { width: 5.5rem; text-align: right; }
    .mn-buy { margin: var(--space-md) 0; }
  `,
})
export class MaterialNeedsComponent {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly data = inject(DataStore);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  readonly canBuy = this.auth.can('purchase.create');
  readonly needs = signal<MaterialNeeds | null>(null);
  readonly all = signal(false);
  readonly withOrders = signal(false);
  readonly busy = signal(false);
  private readonly choices = signal(new Map<string, BuyChoice>());

  readonly n = (x: number) => x.toLocaleString('vi-VN');
  readonly day = formatDay;
  readonly status = needStatus;
  readonly note = purchaseNote;

  readonly shortCount = computed(() => (this.needs()?.rows ?? []).filter((r) => r.short > 0).length);
  readonly rows = computed(() => (this.needs()?.rows ?? []).filter((r) => this.all() || r.short > 0));
  /** Chỉ các dòng đang thấy trên bảng, để không lập đơn cho dòng đã khuất. */
  readonly groups = computed(() => buyGroups(new Map(this.rows().filter((r) => !r.made).map((r) => [r.productId, this.choice(r)]))));
  readonly suppliers = computed<SearchOption[]>(() => this.data.suppliers().filter((s) => s.isActive)
    .sort((a, b) => a.code.localeCompare(b.code, 'vi', { numeric: true })).map((s) => ({ value: s.id, code: s.code, label: s.name, hint: s.contactPhone })));

  constructor() { void this.load(); }

  readonly choice = (r: MaterialNeed): BuyChoice => this.choices().get(r.productId) ?? { picked: r.suggest > 0, quantity: r.suggest || null, supplierId: r.supplier?.id ?? '' };
  readonly supplierName = (id: string) => this.data.suppliers().find((s) => s.id === id)?.name ?? 'Chưa rõ nhà cung cấp';
  patch(r: MaterialNeed, p: Partial<BuyChoice>) { this.choices.update((m) => new Map(m).set(r.productId, { ...this.choice(r), ...p })); }

  /** Đổi phạm vi thì số gợi ý đổi theo, nên bỏ các số đã sửa tay. */
  async toggleOrders() {
    this.withOrders.update((x) => !x);
    if (await this.load()) this.choices.set(new Map()); else this.withOrders.update((x) => !x);
  }

  private async load(): Promise<boolean> {
    this.busy.set(true);
    try {
      this.needs.set(await this.api.get<MaterialNeeds>(`/material-needs${this.withOrders() ? '?orders=1' : ''}`));
      return true;
    } catch (e) { this.toast.error(errorText(e)); return false; } finally { this.busy.set(false); }
  }

  createOrder(g: BuyGroup) {
    const state: ReorderDraft = { reorder: g.lines, reorderSource: 'production' };
    void this.router.navigate(['/mua-hang/them'], { queryParams: g.supplierId ? { ncc: g.supplierId } : {}, state });
  }

  async exportExcel() {
    try {
      const today = this.needs()!.today, day = (d?: string) => (d ? formatDay(d) : '');
      await downloadWorkbook(exportFileName('Nhu cầu vật tư'), [
        {
          name: 'Nhu cầu vật tư',
          columns: ['Mã', 'Vật tư', 'ĐVT', 'Cần', 'Tồn', 'Đang về', 'Còn thiếu', 'Mua thêm', 'Hạn đặt hàng', 'Cần có', 'Nhà cung cấp', 'Tình trạng', 'Đơn mua đang về'].map((header, i) => ({ header, width: [13, 32, 9, 11, 11, 11, 11, 11, 14, 13, 30, 28, 44][i] })),
          rows: this.rows().map((r) => {
            const c = this.choice(r);
            return [r.code, r.name, r.unit, r.need, r.stock, r.incoming, r.short, r.made ? '' : c.picked ? c.quantity ?? '' : '', day(r.orderBy), day(r.needBy), r.made ? '' : c.supplierId ? this.supplierName(c.supplierId) : '', needStatus(r), r.orders.map((o) => `${o.code}: ${this.n(o.quantity)}, ${purchaseNote(o, today)}`).join('; ')];
          }),
        },
        {
          name: 'Theo lệnh',
          columns: ['Lệnh, đơn', 'Khách hàng', 'Thành phẩm', 'Làm từ', 'Mã vật tư', 'Vật tư', 'ĐVT', 'Cần', 'Thiếu'].map((header, i) => ({ header, width: [13, 28, 30, 12, 13, 32, 9, 11, 11][i] })),
          rows: this.rows().flatMap((r) => r.uses.map((u) => [u.code, u.customerName, u.productName, day(u.start), r.code, r.name, r.unit, u.quantity, u.short])).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        },
      ]);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
