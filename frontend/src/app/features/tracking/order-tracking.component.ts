/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { API_BASE } from '../../core/api/api.config';
import { formatDay } from '../../shared/period';
import { StatusStepsComponent } from '../../shared/status-steps/status-steps.component';
import { TrackedOrder, trackingState } from './tracking.rules';

/** /theo-doi/:token — trang khách mở từ link gửi kèm, không đăng nhập. `?dn=` là mã doanh nghiệp khi máy chủ phục vụ nhiều doanh nghiệp. */
@Component({
  selector: 'app-order-tracking',
  standalone: true,
  imports: [StatusStepsComponent],
  template: `
    <main class="tk-page">
      @if (order(); as o) {
        <article class="tk-card">
          <header class="tk-company">
            @if (o.company.logo) { <img [src]="o.company.logo" alt="" /> }
            <span>{{ o.company.name }}</span>
          </header>
          <p class="tk-code">Đơn hàng <span class="num">{{ o.code }}</span></p>
          <h1>{{ state()!.title }}</h1>
          <app-status-steps ariaLabel="Tiến độ đơn hàng" [steps]="state()!.steps" />
          <dl class="tk-facts">
            <div><dt>Ngày đặt</dt><dd class="num">{{ day(o.orderDate) }}</dd></div>
            @if (o.neededByDate) { <div><dt>Hẹn giao</dt><dd class="num">{{ day(o.neededByDate) }}</dd></div> }
            @if (o.onTheWay.length) { <div><dt>Xe rời kho</dt><dd class="num">{{ days(o.onTheWay) }}</dd></div> }
            @if (o.delivered.length) { <div><dt>Đã giao ngày</dt><dd class="num">{{ days(o.delivered) }}</dd></div> }
          </dl>
          <table class="tk-lines">
            <thead><tr><th scope="col">Hàng</th><th scope="col" class="r">Đặt</th><th scope="col" class="r">Đã nhận</th></tr></thead>
            <tbody>
              @for (l of o.lines; track $index) {
                <tr><td>{{ l.name }}<span class="tk-unit">{{ l.unit }}</span></td><td class="r num">{{ qty(l.quantity) }}</td><td class="r num">{{ qty(l.received) }}</td></tr>
              }
            </tbody>
          </table>
          @if (o.company.phone; as phone) { <p class="tk-foot">Cần hỏi thêm, gọi <a class="num" [href]="'tel:' + phone">{{ phone }}</a>.</p> }
        </article>
      } @else {
        <div class="tk-card">
          <h1>{{ problem() ? 'Không mở được đơn hàng' : 'Đang tải đơn hàng…' }}</h1>
          @if (problem()) {
            <p class="tk-foot" role="alert">{{ problem() }}</p>
            @if (canRetry()) { <button type="button" class="btn" (click)="load()">Thử lại</button> }
          }
        </div>
      }
    </main>
  `,
  styles: [`
    .tk-page { min-height: 100vh; padding: var(--space-md) var(--space-sm); background: var(--color-paper); }
    .tk-card { width: min(36rem, 100%); margin: 0 auto; padding: var(--space-md); background: var(--color-surface); border: var(--rule-hair) solid var(--color-rule); border-top: 3px solid var(--color-ink); border-radius: var(--radius-card); }
    .tk-company { display: flex; align-items: center; gap: var(--space-2xs); margin-bottom: var(--space-md); font-family: var(--font-display); font-weight: 600; }
    .tk-company img { height: 2rem; width: auto; max-width: 8rem; object-fit: contain; }
    .tk-code { margin: 0; font-size: var(--text-sm); color: var(--color-muted); }
    h1 { margin: 0 0 var(--space-sm); font-size: var(--text-xl); }
    .tk-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr)); gap: var(--space-xs); margin: var(--space-sm) 0; }
    .tk-facts dt { font-size: var(--text-xs); color: var(--color-muted); }
    .tk-facts dd { margin: 0; font-weight: 500; }
    .tk-lines { width: 100%; border-collapse: collapse; font-size: var(--text-sm); }
    .tk-lines th { text-align: left; font-size: var(--text-xs); font-weight: 500; color: var(--color-muted); }
    .tk-lines th, .tk-lines td { padding: var(--space-2xs) 0; border-bottom: var(--rule-hair) solid var(--color-rule); vertical-align: top; }
    .tk-lines td:first-child { overflow-wrap: anywhere; }
    .tk-lines .r { text-align: right; padding-left: var(--space-sm); white-space: nowrap; }
    .tk-unit { display: block; font-size: var(--text-xs); color: var(--color-muted); }
    .tk-foot { margin: var(--space-sm) 0; font-size: var(--text-sm); color: var(--color-muted); }
  `],
})
export class OrderTrackingComponent {
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute).snapshot;
  readonly order = signal<TrackedOrder | null>(null);
  readonly problem = signal('');
  readonly canRetry = signal(false);
  readonly state = computed(() => { const o = this.order(); return o && trackingState(o); });
  readonly day = formatDay;
  readonly days = (list: string[]) => [...new Set(list)].map(formatDay).join(', ');
  readonly qty = (n: number) => n.toLocaleString('vi-VN');

  constructor() { void this.load(); }

  async load() {
    this.problem.set('');
    const token = this.route.paramMap.get('token') ?? '', dn = this.route.queryParamMap.get('dn');
    try {
      this.order.set(await firstValueFrom(this.http.get<TrackedOrder>(`${API_BASE}/tracking/${encodeURIComponent(token)}`, { headers: dn ? { 'X-Tenant': dn } : {} })));
    } catch (e) {
      const status = e instanceof HttpErrorResponse ? e.status : 0;
      this.canRetry.set(status === 0 || status >= 500);
      this.problem.set(this.canRetry() ? 'Mạng hoặc máy chủ đang bận. Thử lại sau ít phút.' : 'Link không đúng hoặc đã được thu hồi. Hỏi lại nơi bán để nhận link mới.');
    }
  }
}
