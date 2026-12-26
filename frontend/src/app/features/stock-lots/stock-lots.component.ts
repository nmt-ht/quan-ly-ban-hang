/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { LotHistory, LotRow, LotMove, PendingLotLine, UnassignedStock } from '../../core/models/stock-lot.models';
import { WarehouseVoucherType } from '../../core/models/domain.models';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatQty } from '../../shared/format.util';
import { formatDay, isoDay } from '../../shared/period';
import { SearchOption, SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { expiryState, openingRest } from './lot-draft.rules';
import { LotDialogComponent } from './lot-dialog.component';
import { StockLotService } from './stock-lot.service';

type Tab = 'stock' | 'pending';
const TYPE: Record<WarehouseVoucherType, string> = { NHAP: 'Nhập kho', XUAT: 'Xuất kho', CHUYEN: 'Chuyển kho', KIEM_KE: 'Kiểm kê' };
interface Shown extends LotRow { id: string; code: string; name: string; unit: string; warehouse: string }

/** /kho/lo-han-dung — tồn theo lô và serial, phiếu kho chờ ghi lô, lịch sử từng lô (mua của ai, bán cho ai). */
@Component({
  selector: 'app-stock-lots',
  standalone: true,
  imports: [DataTableComponent, FormsModule, LotDialogComponent, NavIconComponent, RouterLink, SearchSelectComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>{{ lot() ? (lot()!.product.trackMode === 'SERIAL' ? 'Serial ' : 'Lô ') + lot()!.lotNo : 'Lô, hạn dùng, serial' }}</h1>
        <p class="subtitle">{{ lot() ? lot()!.product.code + ' ' + lot()!.product.name : 'Tồn theo từng lô hoặc từng số serial, nhập từ phiếu nào và bán cho ai. Ghi lô không làm đổi số tồn và giá vốn.' }}</p>
      </div>
      @if (lot(); as l) {
        <div class="toolbar">
          <button type="button" class="btn" (click)="lot.set(null)"><app-nav-icon name="arrow-left" />Về danh sách</button>
          @if (canWrite) { <button type="button" class="btn" (click)="edit(l)"><app-nav-icon name="pencil" />{{ l.product.trackMode === 'SERIAL' ? 'Sửa serial' : 'Sửa lô' }}</button> }
        </div>
      } @else if (tab() === 'stock' && rows().length) {
        <div class="toolbar"><button type="button" class="btn" (click)="exportExcel()"><app-nav-icon name="download" />Xuất Excel</button></div>
      }
    </div>

    @if (lot(); as l) {
      <dl class="list-totals">
        <div><dt>Còn tồn</dt><dd class="num">{{ qty(left()) }} {{ l.product.baseUnit }}</dd></div>
        <div><dt>Hạn dùng</dt><dd class="num" [class.text-warning]="!!expiry(l.expiryDate)">{{ l.expiryDate ? day(l.expiryDate) : 'Không ghi' }}{{ expiry(l.expiryDate) ? ' · ' + expiry(l.expiryDate)!.label : '' }}</dd></div>
        @if (l.product.warrantyMonths) { <div><dt>Bảo hành</dt><dd>{{ l.product.warrantyMonths }} tháng</dd></div> }
        @if (l.note) { <div><dt>Ghi chú</dt><dd>{{ l.note }}</dd></div> }
      </dl>
      <div class="rp-surface book-wrap">
        <table class="book-table">
          <thead><tr><th scope="col">Ngày</th><th scope="col">Phiếu</th><th scope="col">Loại</th><th scope="col">Kho</th><th scope="col" class="r">Số lượng</th><th scope="col">Khách hàng, nhà cung cấp</th><th scope="col">Người ghi</th><th scope="col" aria-label="Thao tác"></th></tr></thead>
          <tbody>
            @for (m of l.moves; track m.id) {
              <tr [class.is-zero]="m.cancelled">
                <td class="num">{{ day(m.date) }}</td>
                <td>@if (m.voucherId) { <a class="code-link num" [routerLink]="['/kho/phieu', m.voucherId]">{{ m.code }}</a> } @else { Tồn sẵn }</td>
                <td>{{ m.type ? types[m.type] : 'Ghi lô cho hàng đang tồn' }}{{ m.cancelled ? ' (đã huỷ)' : '' }}</td>
                <td>{{ warehouse(m.warehouseId) }}</td>
                <td class="r num" [class.amt-pos]="m.quantity > 0" [class.amt-neg]="m.quantity < 0">{{ m.quantity > 0 ? '+' : '' }}{{ qty(m.quantity) }}</td>
                <td>{{ m.partners.join(', ') || m.reason || '—' }}</td>
                <td>{{ m.createdByName }}</td>
                <td class="r">@if (m.opening && canWrite) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="removeOpening(l, m)">Bỏ ghi</button> }</td>
              </tr>
            } @empty { <tr><td class="book-none" colspan="8">Lô này không còn lần nhập xuất nào.</td></tr> }
          </tbody>
        </table>
      </div>
    } @else if (!tracked().length && !loading() && !rows().length) {
      <div class="card empty-state">
        <h3>Chưa mặt hàng nào theo dõi lô</h3>
        <p>Mở một mặt hàng, bấm Sửa rồi chọn Theo dõi lô, serial. Từ lúc đó các phiếu kho của mặt hàng có chỗ ghi lô.</p>
        <a class="btn" routerLink="/hang-hoa">Mở danh mục hàng hoá</a>
      </div>
    } @else {
      <div class="filters-bar">
        <div class="segmented" role="group" aria-label="Phần xem">
          <button type="button" [attr.aria-pressed]="tab() === 'stock'" (click)="tab.set('stock')">Tồn theo lô</button>
          <button type="button" [attr.aria-pressed]="tab() === 'pending'" (click)="tab.set('pending')">Chờ ghi lô{{ waiting() ? ' (' + waiting() + ')' : '' }}</button>
        </div>
        @if (tab() === 'stock') {
          <input type="search" placeholder="Số lô, serial hoặc mã hàng" aria-label="Tìm lô, serial" [ngModel]="q()" (ngModelChange)="search($event)" />
          <app-search-select [options]="productOptions()" [value]="productId()" (valueChange)="productId.set($event); load()" emptyLabel="Mọi mặt hàng" placeholder="Mọi mặt hàng" ariaLabel="Mặt hàng" searchPlaceholder="Tìm mã, tên hàng (không cần dấu)…" />
          <button type="button" class="filter-toggle" [attr.aria-pressed]="all()" (click)="all.set(!all()); load()">Gồm lô đã hết hàng</button>
        }
      </div>

      @if (tab() === 'stock') {
        <app-data-table [columns]="columns" [rows]="rows()" [actions]="rowActions()" emptyTitle="Không có lô nào"
          [emptyHint]="q() || productId() ? 'Không có lô khớp bộ lọc. Bật Gồm lô đã hết hàng để tìm cả serial đã bán.' : 'Ghi lô cho phiếu nhập hoặc hàng đang tồn ở phần Chờ ghi lô.'" />
        @if (more()) { <p class="subtitle">Chỉ hiện 500 dòng đầu, hết hạn sớm đứng trước. Gõ số lô hoặc chọn mặt hàng để thu hẹp.</p> }
      } @else {
        <section class="section-bare">
          <h2 class="form-section-title">Phiếu kho chưa ghi đủ lô</h2>
          <div class="rp-surface book-wrap">
            <table class="book-table">
              <thead><tr><th scope="col">Ngày</th><th scope="col">Phiếu</th><th scope="col">Loại</th><th scope="col">Mặt hàng</th><th scope="col">Kho</th><th scope="col" class="r">Số lượng</th><th scope="col" class="r">Chưa ghi</th><th scope="col" aria-label="Thao tác"></th></tr></thead>
              <tbody>
                @for (p of pending(); track p.lineId) {
                  <tr>
                    <td class="num">{{ day(p.date) }}</td><td><a class="code-link num" [routerLink]="['/kho/phieu', p.voucherId]">{{ p.code }}</a></td><td>{{ types[p.type] }}</td>
                    <td><span class="code">{{ product(p.productId)?.code }}</span> {{ product(p.productId)?.name }}</td><td>{{ warehouse(p.warehouseId) }}</td>
                    <td class="r num">{{ qty(Math.abs(p.quantity)) }}</td><td class="r num text-warning">{{ qty(Math.abs(p.quantity) - p.assigned) }}</td>
                    <td class="r">@if (canWrite) { <button type="button" class="btn row-act-btn" (click)="assign(p)">Ghi {{ noun(p.productId) }}</button> }</td>
                  </tr>
                } @empty { <tr><td class="book-none" colspan="8">Mọi phiếu kho đã ghi đủ lô.</td></tr> }
              </tbody>
            </table>
          </div>
        </section>
        <section class="section-bare">
          <h2 class="form-section-title">Hàng tồn sẵn chưa ghi lô</h2>
          <div class="rp-surface book-wrap">
            <table class="book-table">
              <thead><tr><th scope="col">Mặt hàng</th><th scope="col">Kho</th><th scope="col" class="r">Chưa ghi lô</th><th scope="col" aria-label="Thao tác"></th></tr></thead>
              <tbody>
                @for (u of openings(); track u.productId + u.warehouseId) {
                  <tr>
                    <td><span class="code">{{ product(u.productId)?.code }}</span> {{ product(u.productId)?.name }}</td><td>{{ warehouse(u.warehouseId) }}</td>
                    <td class="r num" [class.text-warning]="u.quantity < 0">{{ u.quantity < 0 ? 'Ghi lô nhiều hơn tồn ' + qty(-u.quantity) : qty(u.quantity) }}</td>
                    <td class="r">@if (canWrite && u.quantity > 0) { <button type="button" class="btn row-act-btn" (click)="opening(u)">Ghi {{ noun(u.productId) }}</button> }</td>
                  </tr>
                } @empty { <tr><td class="book-none" colspan="4">Không còn hàng tồn sẵn nào chưa ghi lô.</td></tr> }
              </tbody>
            </table>
          </div>
          <p class="subtitle">Hàng nhập từ trước khi bật theo dõi. Đếm hàng thực tế rồi ghi từng lô, hoặc quét từng số serial.</p>
        </section>
      }
    }

    <app-lot-dialog />
    <ng-template #rowActionsTpl let-r><button type="button" class="btn row-act-btn" (click)="open(r.lotId)">Lịch sử</button></ng-template>
  `,
})
export class StockLotsComponent {
  private readonly svc = inject(StockLotService);
  private readonly toast = inject(ToastService);
  private readonly dialogs = inject(ConfirmService);
  private readonly dialog = viewChild.required(LotDialogComponent);
  readonly data = inject(DataStore);
  readonly canWrite = this.svc.canWrite();
  readonly types = TYPE;
  readonly Math = Math;
  readonly qty = formatQty;
  readonly day = formatDay;
  private readonly today = isoDay(new Date());
  readonly expiry = (d: string | null | undefined) => expiryState(d, this.today);
  private readonly rowActionsRef = viewChild<TemplateRef<{ $implicit: Shown }>>('rowActionsTpl');
  readonly rowActions = computed(() => this.rowActionsRef());

  readonly tab = signal<Tab>('stock');
  readonly q = signal('');
  readonly productId = signal(inject(ActivatedRoute).snapshot.queryParamMap.get('hang') ?? '');
  readonly all = signal(false);
  readonly loading = signal(true);
  readonly more = signal(false);
  private readonly lots = signal<LotRow[]>([]);
  readonly pending = signal<PendingLotLine[]>([]);
  private readonly unassigned = signal<UnassignedStock[]>([]);
  readonly openings = computed(() => openingRest(this.unassigned(), this.pending()));
  readonly waiting = computed(() => this.pending().length + this.openings().length);
  readonly lot = signal<LotHistory | null>(null);
  readonly left = computed(() => (this.lot()?.moves ?? []).filter((m) => !m.cancelled).reduce((s, m) => s + m.quantity, 0));

  private readonly products = computed(() => new Map(this.data.products().map((p) => [p.id, p])));
  private readonly warehouses = computed(() => new Map(this.data.warehouses().map((w) => [w.id, w.name])));
  readonly tracked = computed(() => this.data.products().filter((p) => p.trackMode && p.trackMode !== 'KHONG'));
  readonly productOptions = computed<SearchOption[]>(() =>
    [...this.tracked()].sort((a, b) => a.code.localeCompare(b.code, 'vi', { numeric: true })).map((p) => ({ value: p.id, code: p.code, label: p.name, search: (p.aliases ?? []).join(' ') })));
  readonly rows = computed<Shown[]>(() => this.lots().map((r) => {
    const p = this.products().get(r.productId);
    return { ...r, id: r.lotId + (r.warehouseId ?? ''), code: p?.code ?? '', name: p?.name ?? '—', unit: p?.baseUnit ?? '', warehouse: r.warehouseId ? this.warehouse(r.warehouseId) : 'Đã hết hàng' };
  }));

  readonly columns: DataTableColumn<Shown>[] = [
    { key: 'lotNo', label: 'Lô, serial', copy: true },
    { key: 'code', label: 'Mã hàng', mono: true, link: (r) => ['/hang-hoa', r.code] },
    { key: 'name', label: 'Mặt hàng' },
    { key: 'expiryDate', label: 'Hạn dùng', mono: true, format: (r) => (r.expiryDate ? formatDay(r.expiryDate) : '—') },
    { key: 'state', label: 'Tình trạng', format: (r) => this.stateText(r), badge: (r) => (r.quantity > 0 ? this.expiry(r.expiryDate)?.badge : null) ?? 'badge-muted' },
    { key: 'warehouse', label: 'Kho', filter: 'select' },
    { key: 'quantity', label: 'Còn', align: 'right', format: (r) => `${formatQty(r.quantity)} ${r.unit}`, filterValue: (r) => r.quantity },
    { key: 'note', label: 'Ghi chú', format: (r) => r.note ?? '' },
  ];

  constructor() { void this.load(); }

  private stateText(r: Shown): string { return r.quantity <= 0 ? 'Đã hết hàng' : (this.expiry(r.expiryDate)?.label ?? (r.expiryDate ? 'Còn hạn' : 'Không ghi hạn')); }
  product(id: string) { return this.products().get(id); }
  warehouse(id: string): string { return this.warehouses().get(id) ?? '—'; }
  noun(productId: string): string { return this.product(productId)?.trackMode === 'SERIAL' ? 'serial' : 'lô'; }

  private timer?: ReturnType<typeof setTimeout>;
  search(q: string): void {
    this.q.set(q);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.load(), 300);
  }

  private request = 0;
  async load(): Promise<void> {
    const mine = ++this.request;
    try {
      const [list, pending] = await Promise.all([
        this.svc.list({ q: this.q().trim(), productId: this.productId(), all: this.all() }),
        this.svc.pending(),
      ]);
      if (mine !== this.request) return;
      this.lots.set(list.rows);
      this.more.set(list.more);
      this.unassigned.set(list.unassigned);
      this.pending.set(pending);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.loading.set(false); }
  }

  async open(lotId: string): Promise<void> {
    try { this.lot.set(await this.svc.history(lotId)); } catch (e) { this.toast.error(errorText(e)); }
  }

  async assign(p: PendingLotLine): Promise<void> {
    try {
      const line = (await this.svc.voucher(p.voucherId)).lines.find((l) => l.lineId === p.lineId);
      if (!line) { await this.load(); return; }
      if (await this.dialog().open({ ...line, where: `${p.code}, ${this.warehouse(p.warehouseId)}`, save: (lots) => this.svc.setLine(p.lineId, lots) })) {
        this.toast.success(`Đã ghi ${this.noun(p.productId)} cho ${p.code}.`);
        await this.load();
      }
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async opening(u: UnassignedStock): Promise<void> {
    const p = this.product(u.productId);
    if (!p) return;
    const saved = await this.dialog().open({
      product: { id: p.id, code: p.code, name: p.name, baseUnit: p.baseUnit, trackMode: p.trackMode ?? 'LO' }, incoming: true, quantity: u.quantity, lots: [], available: [],
      where: `hàng đang tồn ở ${this.warehouse(u.warehouseId)}`, save: (lots) => this.svc.opening(u.productId, u.warehouseId, lots),
    });
    if (!saved) return;
    this.toast.success(`Đã ghi ${this.noun(u.productId)} cho hàng đang tồn ${p.code}.`);
    await this.load();
  }

  async edit(l: LotHistory): Promise<void> {
    const ok = await this.dialogs.form({
      title: `Sửa ${l.product.trackMode === 'SERIAL' ? 'serial' : 'lô'} ${l.lotNo}`, confirmLabel: 'Lưu', tone: 'primary',
      fields: [
        { key: 'lotNo', label: l.product.trackMode === 'SERIAL' ? 'Số serial' : 'Số lô', required: true, value: l.lotNo, maxLength: 60 },
        { key: 'expiryDate', label: 'Hạn dùng', type: 'date', value: l.expiryDate ?? '', hint: 'Để trống nếu không có hạn dùng.' },
        { key: 'note', label: 'Ghi chú', value: l.note ?? '', maxLength: 300 },
      ],
      run: (v) => this.svc.update(l.id, { lotNo: v['lotNo'].trim(), expiryDate: v['expiryDate'] || null, note: v['note'] ?? '' }),
    });
    if (!ok) return;
    this.toast.success('Đã lưu.');
    await Promise.all([this.open(l.id), this.load()]);
  }

  async removeOpening(l: LotHistory, m: LotMove): Promise<void> {
    const ok = await this.dialogs.ask({
      title: `Bỏ ghi ${formatQty(m.quantity)} ${l.product.baseUnit} của ${l.lotNo}?`, message: 'Số hàng này trở lại danh sách hàng tồn sẵn chưa ghi lô. Số tồn kho không đổi.',
      confirmLabel: 'Bỏ ghi', cancelLabel: 'Giữ lại', tone: 'danger',
    });
    if (!ok) return;
    try {
      await this.svc.removeOpening(m.id);
      this.toast.success('Đã bỏ ghi lô.');
      await Promise.all([this.open(l.id), this.load()]);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async exportExcel(): Promise<void> {
    try {
      await downloadWorkbook(exportFileName('Tồn theo lô'), [{
        name: 'Tồn theo lô',
        columns: [
          { header: 'Lô, serial', width: 20 }, { header: 'Mã hàng', width: 14 }, { header: 'Mặt hàng', width: 40 }, { header: 'Hạn dùng', width: 12 }, { header: 'Tình trạng', width: 18 },
          { header: 'Kho', width: 22 }, { header: 'Còn', width: 12, numFmt: '#,##0.####' }, { header: 'ĐVT', width: 8 }, { header: 'Ghi chú', width: 30 },
        ],
        rows: this.rows().map((r) => [r.lotNo, r.code, r.name, r.expiryDate ? formatDay(r.expiryDate) : '', this.stateText(r), r.warehouse, r.quantity, r.unit, r.note ?? '']),
      }]);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
