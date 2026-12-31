import { NgClass } from '@angular/common';
import { Component, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { Ticket } from '../../core/models/ticket.models';
import { AuthService } from '../../core/services/auth.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { formatDay } from '../../shared/period';
import { TICKET_STATUS_LABEL, ticketStatusClass } from '../../shared/status-labels';
import { TICKET_KIND_LABEL } from './ticket.rules';
import { TicketService } from './ticket.service';

/** Yêu cầu hỗ trợ của một khách, đặt trong trang khách hàng. */
@Component({
  selector: 'app-ticket-panel',
  standalone: true,
  imports: [NgClass, RouterLink, NavIconComponent],
  template: `
    <section class="card section-block">
      <div class="toolbar">
        <a class="btn" routerLink="/ho-tro/tra-bao-hanh" [queryParams]="{ khach: customerId() }"><app-nav-icon name="search" />Tra bảo hành</a>
        @if (canManage) { <a class="btn" routerLink="/ho-tro/them-moi" [queryParams]="{ customerId: customerId() }"><app-nav-icon name="plus" />Lập yêu cầu</a> }
      </div>
      @if (error()) { <p class="text-danger" role="alert">{{ error() }}</p> }
      @if (rows(); as list) {
        @if (list.length) {
          <div class="table-scroll"><table class="table">
            <thead><tr><th>Mã</th><th>Nội dung</th><th>Loại</th><th>Mặt hàng</th><th>Tiếp nhận</th><th>Trạng thái</th></tr></thead>
            <tbody>
              @for (t of list; track t.id) {
                <tr><td><a class="code-link num" [routerLink]="['/ho-tro', t.id]">{{ t.code }}</a></td><td>{{ t.title }}</td><td>{{ kind[t.kind] }}</td><td>{{ t.productName ?? '—' }}</td><td class="num">{{ day(t.receivedDate) }}</td><td><span class="badge" [ngClass]="css(t.status)">{{ status[t.status] }}</span></td></tr>
              }
            </tbody>
          </table></div>
        } @else { <p class="subtitle">Khách này chưa có yêu cầu hỗ trợ nào.</p> }
      }
    </section>
  `,
  styles: `.table-scroll { overflow-x: auto; margin-top: var(--space-sm); }`,
})
export class TicketPanelComponent {
  private readonly svc = inject(TicketService);
  readonly customerId = input.required<string>();
  readonly canManage = inject(AuthService).can('ticket.manage');
  readonly rows = signal<Ticket[] | null>(null);
  readonly error = signal('');
  readonly kind = TICKET_KIND_LABEL;
  readonly status = TICKET_STATUS_LABEL;
  readonly css = ticketStatusClass;
  readonly day = formatDay;

  constructor() {
    effect(() => {
      const customerId = this.customerId();
      this.rows.set(null);
      this.svc.list({ customerId }).then((r) => { if (customerId === this.customerId()) this.rows.set(r); }).catch((e: unknown) => this.error.set(errorText(e)));
    });
  }
}
