/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { Ticket, TicketKind, TicketStatus } from '../../core/models/ticket.models';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ColumnFilters, applyColumnFilters } from '../../shared/column-filter';
import { ColumnSort, sortByColumn } from '../../shared/column-sort';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { FilterMultiSelectComponent, FilterOption } from '../../shared/filter-multi-select/filter-multi-select.component';
import { foldVi } from '../../shared/format.util';
import { PaginationComponent } from '../../shared/pagination/pagination.component';
import { formatDay, isoDay } from '../../shared/period';
import { TICKET_STATUS_LABEL, ticketStatusClass } from '../../shared/status-labels';
import { tagClass } from '../../shared/tag-class';
import { TICKET_KIND_LABEL, TICKET_RESULT_LABEL, isHolding, isLate, isOpenTicket } from './ticket.rules';
import { TicketService } from './ticket.service';

type Scope = 'mo' | 'cua-toi' | 'chua-giao' | 'tre' | 'giu-hang' | 'tat-ca';

/** /ho-tro — yêu cầu hỗ trợ, bảo hành: đang mở, của tôi, chưa giao ai, quá hạn, đang giữ hàng của khách. */
@Component({
  selector: 'app-tickets',
  standalone: true,
  imports: [RouterLink, DataTableComponent, FilterMultiSelectComponent, PaginationComponent, NavIconComponent],
  template: `
    <div class="page-header">
      <div><h1>Hỗ trợ, bảo hành</h1><p class="subtitle">Khách báo hỏng, khiếu nại, cần sửa: ai phụ trách, hẹn khi nào xong, đã xử lý thế nào.</p></div>
      <div class="toolbar">
        <a class="btn" routerLink="/ho-tro/thong-ke"><app-nav-icon name="trending-up" />Thống kê</a>
        <a class="btn" routerLink="/ho-tro/tra-bao-hanh"><app-nav-icon name="search" />Tra bảo hành</a>
        @if (rows().length) { <button type="button" class="btn" (click)="exportExcel()"><app-nav-icon name="download" />Xuất Excel</button> }
        @if (canManage) { <a class="btn btn-primary" routerLink="/ho-tro/them-moi"><app-nav-icon name="plus" />Lập yêu cầu</a> }
      </div>
    </div>

    <div class="filters-bar">
      <div class="segmented" role="group" aria-label="Xem">
        @for (s of scopes(); track s.id) { <button type="button" [attr.aria-pressed]="scope() === s.id" (click)="scope.set(s.id)">{{ s.label }} ({{ s.count }})</button> }
      </div>
      <input type="text" class="filter-search" placeholder="Tìm mã, khách, điện thoại, mặt hàng, serial…" aria-label="Tìm yêu cầu" [value]="search()" (input)="search.set($any($event.target).value)" />
      <app-filter-multi-select label="Loại" [options]="kindOptions()" [(selected)]="kinds" />
      <app-filter-multi-select label="Trạng thái" [options]="statusOptions()" [(selected)]="statuses" />
    </div>

    @if (tickets()) {
      <app-data-table [columns]="columns" [rows]="paged()" [actions]="rowActions" [filterable]="true" [filters]="columnFilters()" (filtersChange)="columnFilters.set($event)"
        [sortBy]="sort()?.key ?? null" [sortDir]="sort()?.dir ?? 'asc'" (sortChange)="sort.set($event)" [optionRows]="tickets()!"
        [emptyAction]="filtered() ? clearCta : null" [emptyTitle]="filtered() ? 'Không tìm thấy yêu cầu nào' : 'Không có yêu cầu nào'"
        emptyHint="Khách báo hỏng hay khiếu nại thì lập yêu cầu để có người phụ trách và ngày hẹn." />
      <app-pagination [total]="rows().length" unit="yêu cầu" [(page)]="page" [(pageSize)]="pageSize" />
    }
    <ng-template #clearCta><button type="button" class="btn" (click)="clear()"><app-nav-icon name="x" />Xoá tất cả bộ lọc</button></ng-template>
    <ng-template #rowActions let-t>
      <span class="row-actions"><a class="icon-action" [routerLink]="['/ho-tro', t.id]" [attr.aria-label]="'Xem ' + t.code" title="Xem chi tiết"><app-nav-icon name="eye" /></a></span>
    </ng-template>
  `,
})
export class TicketsComponent {
  private readonly svc = inject(TicketService);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);
  readonly canManage = this.auth.can('ticket.manage');
  readonly today = isoDay(new Date());

  readonly tickets = signal<Ticket[] | null>(null);
  readonly scope = signal<Scope>('mo');
  readonly search = signal('');
  readonly kinds = signal<string[]>([]);
  readonly statuses = signal<string[]>([]);
  readonly columnFilters = signal<ColumnFilters>({});
  readonly sort = signal<ColumnSort | null>(null);
  readonly page = signal(1);
  readonly pageSize = signal(20);

  private readonly test: Record<Scope, (t: Ticket) => boolean> = {
    mo: (t) => isOpenTicket(t.status),
    'cua-toi': (t) => isOpenTicket(t.status) && t.assignee === this.auth.user()?.email,
    'chua-giao': (t) => isOpenTicket(t.status) && !t.assignee,
    tre: (t) => isLate(t, this.today),
    'giu-hang': isHolding,
    'tat-ca': () => true,
  };
  readonly scopes = computed(() => {
    const all = this.tickets() ?? [];
    return ([['mo', 'Đang mở'], ['cua-toi', 'Của tôi'], ['chua-giao', 'Chưa giao ai'], ['tre', 'Quá hạn'], ['giu-hang', 'Giữ hàng của khách'], ['tat-ca', 'Tất cả']] as [Scope, string][])
      .map(([id, label]) => ({ id, label, count: all.filter(this.test[id]).length }));
  });

  private readonly matched = computed(() => {
    const q = foldVi(this.search().trim());
    return (this.tickets() ?? []).filter(this.test[this.scope()]).filter((t) => !q
      || foldVi([t.code, t.title, t.customerCode, t.customerName, t.contactName, t.contactPhone, t.orderCode, t.productCode, t.productName, t.serial, t.assigneeName].join(' ')).includes(q));
  });
  readonly kindOptions = computed(() => this.options(TICKET_KIND_LABEL, (t) => t.kind));
  readonly statusOptions = computed(() => this.options(TICKET_STATUS_LABEL, (t) => t.status, 'ticket'));
  readonly rows = computed(() => {
    const [k, s] = [this.kinds(), this.statuses()];
    const rows = this.matched().filter((t) => (!k.length || k.includes(t.kind)) && (!s.length || s.includes(t.status)));
    const by = this.sort();
    // Việc cần làm trước: gấp, rồi hạn gần nhất; yêu cầu đã đóng xếp sau, mới nhất trước.
    const sorted = by ? sortByColumn(rows, this.columns, by) : [...rows].sort((a, b) =>
      Number(isOpenTicket(b.status)) - Number(isOpenTicket(a.status))
      || (isOpenTicket(a.status) ? Number(b.urgent) - Number(a.urgent) || (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9') : 0)
      || b.code.localeCompare(a.code));
    return applyColumnFilters(sorted, this.columns, this.columnFilters());
  });
  readonly paged = computed(() => this.rows().slice((this.page() - 1) * this.pageSize(), this.page() * this.pageSize()));
  readonly filtered = computed(() => !!(this.search() || this.kinds().length || this.statuses().length || Object.values(this.columnFilters()).some(Boolean)));

  readonly columns: DataTableColumn<Ticket>[] = [
    { key: 'code', label: 'Mã', sortable: true, copy: true, link: (r) => ['/ho-tro', r.id] },
    { key: 'title', label: 'Nội dung', sortable: true, format: (r) => (r.urgent ? `Gấp · ${r.title}` : r.title) },
    { key: 'kind', label: 'Loại', sortable: true, format: (r) => TICKET_KIND_LABEL[r.kind], sortByText: true },
    { key: 'customerName', label: 'Khách hàng', sortable: true },
    { key: 'productName', label: 'Mặt hàng', sortable: true, format: (r) => r.productName ?? '—' },
    { key: 'assigneeName', label: 'Phụ trách', sortable: true, format: (r) => r.assigneeName ?? 'Chưa giao' },
    { key: 'dueDate', label: 'Hạn xử lý', sortable: true, mono: true, format: (r) => (r.dueDate ? `${formatDay(r.dueDate)}${isLate(r, this.today) ? ' · Quá hạn' : ''}` : '—') },
    { key: 'status', label: 'Trạng thái', sortable: true, format: (r) => TICKET_STATUS_LABEL[r.status], sortByText: true, badge: (r) => ticketStatusClass(r.status) },
  ];

  constructor() {
    const s = inject(ActivatedRoute).snapshot.queryParamMap.get('loc') as Scope | null;
    if (s && this.test[s]) this.scope.set(s);
    void this.svc.list().then((t) => this.tickets.set(t)).catch((e: unknown) => this.toast.error(errorText(e)));
    effect(() => { this.rows(); untracked(() => this.page.set(1)); });
  }

  private options<K extends string>(labels: Record<K, string>, of: (t: Ticket) => K, group?: string): FilterOption[] {
    return (Object.keys(labels) as K[]).map((value) => ({ value, label: labels[value], count: this.matched().filter((t) => of(t) === value).length, ...(group ? { dotClass: tagClass(group, value) } : {}) }));
  }

  clear() { this.search.set(''); this.kinds.set([]); this.statuses.set([]); this.columnFilters.set({}); }

  async exportExcel() {
    const day = (d?: string) => (d ? formatDay(d) : '');
    try {
      await downloadWorkbook(exportFileName('Yêu cầu hỗ trợ'), [{
        name: 'Yêu cầu hỗ trợ',
        columns: ['Mã', 'Loại', 'Gấp', 'Nội dung', 'Mã khách', 'Khách hàng', 'Điện thoại', 'Đơn hàng', 'Mã hàng', 'Mặt hàng', 'Số lượng', 'Serial', 'Tiếp nhận', 'Hạn xử lý', 'Bảo hành đến', 'Nhận hàng', 'Trả hàng', 'Phụ trách', 'Trạng thái', 'Kết quả', 'Cách xử lý', 'Ngày xong']
          .map((header, i) => ({ header, width: [12, 11, 7, 36, 11, 28, 14, 12, 12, 30, 10, 16, 12, 12, 13, 12, 12, 22, 13, 14, 36, 12][i] })),
        rows: this.rows().map((t) => [t.code, TICKET_KIND_LABEL[t.kind as TicketKind], t.urgent ? 'Gấp' : '', t.title, t.customerCode, t.customerName, t.contactPhone ?? '', t.orderCode ?? '', t.productCode ?? '', t.productName ?? '', t.quantity ?? '', t.serial ?? '',
          day(t.receivedDate), day(t.dueDate), day(t.warrantyUntil), day(t.goodsInDate), day(t.goodsOutDate), t.assigneeName ?? '', TICKET_STATUS_LABEL[t.status as TicketStatus], t.result ? TICKET_RESULT_LABEL[t.result] : '', t.resolution ?? t.cancelReason ?? '', day(t.closedDate)]),
      }]);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
