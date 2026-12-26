/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { RatioView, RatiosView } from '../../core/models/finance.models';
import { FinanceService } from '../../core/services/finance.service';
import { ToastService } from '../../core/services/toast.service';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { formatVnd } from '../../shared/format.util';
import { formatDay, isoDay } from '../../shared/period';

/** /ke-toan/phan-tich-tai-chinh — chỉ số tính từ Bảng cân đối kế toán và Kết quả kinh doanh, so với cùng ngày năm trước. */
@Component({
  selector: 'app-accounting-financial-ratios',
  standalone: true,
  imports: [DateInputDirective, FormsModule],
  template: `
    <div class="page-header">
      <div>
        <h1>Phân tích tài chính</h1>
        <p class="subtitle">Chỉ số tính từ Bảng cân đối kế toán và Kết quả kinh doanh, so với cùng ngày năm trước.</p>
      </div>
    </div>

    <div class="filters-bar">
      <label class="filter-label" for="pt-date">Từ đầu năm đến ngày</label>
      <input id="pt-date" appDate [max]="today" [ngModel]="date()" (ngModelChange)="setDate($event)" />
    </div>

    @if (data(); as d) {
      @if (d.unmapped.length || !d.balanced) {
        <div class="notice is-error" role="alert">{{ d.unmapped.length ? 'Tài khoản ' + d.unmapped.join(', ') + ' có số dư nhưng chưa thuộc chỉ tiêu nào trên báo cáo, nên chỉ số có thể lệch.' : 'Bảng cân đối kế toán đang lệch, nên chỉ số có thể sai.' }}</div>
      }
      <div class="rp-surface book-wrap">
        <table class="book-table">
          <thead><tr><th scope="col">Số liệu</th><th scope="col" class="r">{{ day(d.date) }}</th><th scope="col" class="r">{{ day(d.priorDate) }}</th></tr></thead>
          <tbody>
            @for (f of d.figures; track f.label) {
              <tr><td>{{ f.label }}</td><td class="r num" [class.is-zero]="!f.value" [class.amt-neg]="f.value < 0">{{ f.value ? money(f.value) : '—' }}</td><td class="r num" [class.is-zero]="!f.prior" [class.amt-neg]="f.prior < 0">{{ f.prior ? money(f.prior) : '—' }}</td></tr>
            }
          </tbody>
        </table>
      </div>
      <div class="rp-surface book-wrap">
        <table class="book-table">
          <thead><tr><th scope="col">Chỉ số</th><th scope="col">Cách tính</th><th scope="col" class="r">{{ day(d.date) }}</th><th scope="col" class="r">{{ day(d.priorDate) }}</th></tr></thead>
          <tbody>
            @for (g of groups(); track g.name) {
              <tr class="book-head"><td colspan="4">{{ g.name }}</td></tr>
              @for (r of g.rows; track r.key) {
                <tr><td class="label-col">{{ r.label }}</td><td class="formula-col">{{ r.formula }}</td><td class="r num" [class.is-zero]="r.value == null">{{ show(r, r.value) }}</td><td class="r num" [class.is-zero]="r.prior == null">{{ show(r, r.prior) }}</td></tr>
              }
            }
          </tbody>
        </table>
      </div>
      <p class="form-note">Dấu gạch nghĩa là chưa đủ số liệu để tính. Số ngày thu tiền tính trên phải thu có cả thuế GTGT nên cao hơn thực tế một chút.</p>
    }
  `,
  styles: [`.filter-label { font-size: var(--text-sm); color: var(--color-muted); } .label-col { min-width: 11rem; } .formula-col { min-width: 14rem; color: var(--color-muted); }`],
})
export class AccountingFinancialRatiosComponent {
  private readonly svc = inject(FinanceService);
  private readonly toast = inject(ToastService);
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly today = isoDay(new Date());
  readonly date = signal(this.today);
  readonly data = signal<RatiosView | null>(null);
  readonly groups = computed(() => {
    const out: { name: string; rows: RatioView[] }[] = [];
    for (const r of this.data()?.ratios ?? []) {
      const last = out.at(-1);
      if (last?.name === r.group) last.rows.push(r); else out.push({ name: r.group, rows: [r] });
    }
    return out;
  });
  private seq = 0;

  constructor() { void this.load(); }

  show(r: RatioView, v: number | undefined) {
    return v == null ? '—' : v.toLocaleString('vi-VN', { maximumFractionDigits: r.unit === 'ngày' ? 0 : r.unit === '%' ? 1 : 2 }) + (r.unit === '%' ? '%' : ` ${r.unit}`);
  }

  setDate(d: string) { this.date.set(d); if (d) void this.load(); }

  async load() {
    const seq = ++this.seq;
    try {
      const d = await this.svc.ratios(this.date());
      if (seq === this.seq) this.data.set(d);
    } catch (e) { if (seq === this.seq) { this.data.set(null); this.toast.error(errorText(e)); } }
  }
}
