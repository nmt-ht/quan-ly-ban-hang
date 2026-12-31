/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { Purchase } from '../../core/models/ticket.models';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { formatDay, isoDay } from '../../shared/period';
import { SearchOption, SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { warrantyText } from './ticket.rules';
import { TicketService } from './ticket.service';

/** /ho-tro/tra-bao-hanh — khách mua gì, nhận ngày nào, còn bảo hành không; lập yêu cầu từ đúng dòng đó. */
@Component({
  selector: 'app-warranty-lookup',
  standalone: true,
  imports: [FormsModule, RouterLink, NavIconComponent, SearchSelectComponent],
  template: `
    <div class="page-header">
      <div><h1>Tra bảo hành</h1><p class="subtitle">Tìm hàng khách đã nhận theo serial, mã đơn, số điện thoại hoặc khách hàng.</p></div>
      <div class="toolbar"><a class="btn" routerLink="/ho-tro"><app-nav-icon name="arrow-left" />Danh sách yêu cầu</a></div>
    </div>
    @if (!canSee) {
      <div class="card empty-state"><h3>Cần quyền xem đơn bán hàng</h3><p>Tra bảo hành đọc từ các đơn đã giao. Nhờ người quản lý cấp quyền xem đơn cho chức vụ của bạn.</p></div>
    } @else {
      <form class="filters-bar" (ngSubmit)="find({ q: text().trim() })">
        <input type="search" name="q" class="filter-search" placeholder="Serial, mã đơn hoặc số điện thoại" aria-label="Serial, mã đơn hoặc số điện thoại" [ngModel]="text()" (ngModelChange)="text.set($event)" />
        <button type="submit" class="btn btn-primary" [disabled]="busy() || text().trim().length < 3"><app-nav-icon name="search" />Tra</button>
        <app-search-select class="wl-customer" [options]="customers()" [value]="customerId()" (valueChange)="pickCustomer($event)" placeholder="Hoặc chọn khách hàng" emptyLabel="Chưa chọn khách" ariaLabel="Khách hàng" />
      </form>
      @if (rows(); as list) {
        @if (list.length) {
          <div class="rp-surface rp-grid">
            <table class="line-table book-table wl-table">
              <thead><tr><th scope="col">Khách hàng</th><th scope="col">Mặt hàng</th><th scope="col">Đơn hàng</th><th scope="col">Ngày nhận</th><th scope="col" class="r">Số lượng</th><th scope="col">Bảo hành</th>@if (canManage) { <th scope="col"><span class="visually-hidden">Thao tác</span></th> }</tr></thead>
              <tbody>
                @for (p of list; track $index) {
                  @let w = warranty(p.warrantyUntil, today);
                  <tr>
                    <td><span class="num">{{ p.customerCode }}</span> {{ p.customerName }}@if (p.phone) { <small class="wl-sub num">{{ p.phone }}</small> }</td>
                    <td><span class="num">{{ p.productCode }}</span> {{ p.productName }}@if (p.serial) { <small class="wl-sub num">Serial {{ p.serial }}</small> }</td>
                    <td><a class="code-link num" [routerLink]="['/don-hang', p.orderId]">{{ p.orderCode }}</a></td>
                    <td class="num">{{ day(p.deliveredDate) }}</td>
                    <td class="r num">{{ n(p.quantity) }} {{ p.unit }}@if (p.returned) { <small class="wl-sub">Đã trả lại {{ n(p.returned) }}</small> }</td>
                    <td><span [class.amt-neg]="w.expired && !!p.warrantyUntil">{{ w.text }}</span>@if (p.openTickets.length) { <small class="wl-sub num">Đang có {{ p.openTickets.join(', ') }}</small> }</td>
                    @if (canManage) { <td><button type="button" class="btn wl-new" (click)="create(p)">Lập yêu cầu</button></td> }
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <p class="hint">Hạn bảo hành tính từ ngày khách nhận hàng, theo số tháng bảo hành khai ở mặt hàng.</p>
        } @else {
          <div class="card empty-state">@if (customerId()) { <h3>Khách này chưa nhận hàng nào</h3><p>Chưa có đơn bán nào của khách được giao.</p> } @else { <h3>Không tìm thấy hàng đã giao</h3><p>Kiểm tra lại serial, mã đơn hoặc số điện thoại. Serial chỉ tra được khi phiếu xuất kho đã ghi serial.</p> }</div>
        }
      }
    }
  `,
  styles: `
    .wl-customer { width: 18rem; max-width: 100%; }
    .wl-table td { vertical-align: top; }
    .wl-sub { display: block; color: var(--color-muted); }
    .wl-new { white-space: nowrap; }
  `,
})
export class WarrantyLookupComponent {
  private readonly svc = inject(TicketService);
  private readonly auth = inject(AuthService);
  private readonly data = inject(DataStore);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly toast = inject(ToastService);
  readonly canSee = this.auth.can('order.view');
  readonly canManage = this.auth.can('ticket.manage');
  readonly today = isoDay(new Date());
  readonly text = signal('');
  readonly customerId = signal('');
  readonly busy = signal(false);
  readonly rows = signal<Purchase[] | null>(null);
  readonly day = formatDay;
  readonly n = (x: number) => x.toLocaleString('vi-VN');
  readonly warranty = warrantyText;
  readonly customers = computed<SearchOption[]>(() => this.data.customers().map((c) => ({ value: c.id, code: c.code, label: c.companyName || c.name, hint: c.phone, search: c.name })));

  constructor() {
    const q = this.route.snapshot.queryParamMap;
    if (!this.canSee) return;
    if (q.get('q')) { this.text.set(q.get('q')!); void this.find({ q: q.get('q')! }); }
    else if (q.get('khach')) this.pickCustomer(q.get('khach')!);
  }

  pickCustomer(id: string) { this.customerId.set(id); if (id) void this.find({ customerId: id }); }

  async find(q: { q?: string; customerId?: string }) {
    if (!q.customerId && (q.q ?? '').length < 3) return;
    if (q.customerId) this.text.set(''); else this.customerId.set('');
    // Giữ từ khoá trên địa chỉ để quay lại từ yêu cầu vẫn thấy kết quả.
    void this.router.navigate([], { relativeTo: this.route, queryParams: { q: q.q || null, khach: q.customerId || null }, replaceUrl: true });
    this.busy.set(true);
    try { this.rows.set(await this.svc.purchases(q)); } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  create(p: Purchase) {
    void this.router.navigate(['/ho-tro/them-moi'], { queryParams: { customerId: p.customerId, orderId: p.orderId, productId: p.productId, serial: p.serial, bh: p.warrantyUntil } });
  }
}
