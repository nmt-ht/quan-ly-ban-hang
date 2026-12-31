/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { TicketStats } from '../../core/models/ticket.models';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { presetRange } from '../../shared/period';
import { PeriodFilterComponent, PeriodValue } from '../../shared/period-filter/period-filter.component';
import { TICKET_KIND_LABEL, TICKET_RESULT_LABEL } from './ticket.rules';
import { TicketService } from './ticket.service';

/** /ho-tro/thong-ke — mặt hàng nào bị báo nhiều, xử lý mất bao lâu, có đúng hẹn không. */
@Component({
  selector: 'app-ticket-stats',
  standalone: true,
  imports: [RouterLink, NavIconComponent, PeriodFilterComponent],
  template: `
    <div class="page-header">
      <div><h1>Thống kê hỗ trợ, bảo hành</h1><p class="subtitle">Yêu cầu tiếp nhận trong kỳ, không tính yêu cầu đã huỷ.</p></div>
      <div class="toolbar"><a class="btn" routerLink="/ho-tro"><app-nav-icon name="arrow-left" />Danh sách yêu cầu</a></div>
    </div>
    <div class="filters-bar"><app-period-filter [(value)]="period" /></div>
    @if (stats(); as s) {
      @if (s.total) {
        <dl class="list-totals">
          <div><dt>Yêu cầu</dt><dd class="num">{{ s.total }}</dd></div>
          <div><dt>Đã xong</dt><dd class="num">{{ s.done }}</dd></div>
          <div><dt>Xong sau hạn</dt><dd class="num">{{ s.late }}</dd></div>
          <div><dt>Xử lý trung bình</dt><dd class="num">{{ days(s.averageDays) }}</dd></div>
        </dl>
        <p class="ts-line">Theo loại: @for (k of kinds(); track k.kind) { <span>{{ kindLabel[k.kind] }} <b class="num">{{ k.count }}</b></span> }</p>
        @if (results().length) { <p class="ts-line">Kết quả: @for (r of results(); track r.result) { <span>{{ resultLabel[r.result] }} <b class="num">{{ r.count }}</b></span> }</p> }
        @if (s.products.length) {
          <div class="rp-surface rp-grid">
            <table class="line-table book-table">
              <thead><tr><th scope="col">Mặt hàng</th><th scope="col" class="r">Yêu cầu</th><th scope="col" class="r">Bảo hành</th><th scope="col" class="r">Đã giao trong kỳ</th><th scope="col" class="r">Xử lý trung bình</th></tr></thead>
              <tbody>
                @for (p of s.products; track p.productId) {
                  <tr>
                    <td><span class="num">{{ p.code }}</span> {{ p.name }}</td><td class="r num">{{ p.count }}</td><td class="r num">{{ p.warranty || '—' }}</td>
                    <td class="r num">{{ p.delivered ? n(p.delivered) + ' ' + p.unit : '—' }}</td><td class="r num">{{ days(p.averageDays) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <p class="hint">Yêu cầu trong kỳ có thể của hàng giao từ kỳ trước, nên hai cột không chia cho nhau thành tỷ lệ hỏng được.</p>
        }
      } @else {
        <div class="card empty-state"><h3>Không có yêu cầu nào trong kỳ</h3><p>Chọn kỳ dài hơn để xem.</p></div>
      }
    }
  `,
  styles: `.ts-line { display: flex; flex-wrap: wrap; gap: var(--space-2xs) var(--space-sm); margin: 0 0 var(--space-xs); color: var(--color-ink-2); font-size: var(--text-sm); }`,
})
export class TicketStatsComponent {
  private readonly svc = inject(TicketService);
  private readonly toast = inject(ToastService);
  readonly period = signal<PeriodValue>({ preset: 'thisYear', range: presetRange('thisYear') });
  readonly stats = signal<TicketStats | null>(null);
  readonly kindLabel = TICKET_KIND_LABEL;
  readonly resultLabel = TICKET_RESULT_LABEL;
  readonly kinds = computed(() => (this.stats()?.kinds ?? []).filter((k) => k.count));
  readonly results = computed(() => (this.stats()?.results ?? []).filter((r) => r.count));
  readonly n = (x: number) => x.toLocaleString('vi-VN');
  readonly days = (d?: number) => (d === undefined ? '—' : d === 0 ? 'Trong ngày' : `${this.n(d)} ngày`);
  private asked = 0;

  constructor() {
    effect(() => {
      const { from, to } = this.period().range;
      untracked(() => void this.load(from ?? '2000-01-01', to ?? '2999-12-31'));
    });
  }

  private async load(from: string, to: string) {
    const me = ++this.asked;
    try {
      const s = await this.svc.stats(from, to);
      if (me === this.asked) this.stats.set(s);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
