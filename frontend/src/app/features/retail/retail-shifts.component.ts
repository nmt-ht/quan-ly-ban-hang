/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { ToastService } from '../../core/services/toast.service';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { formatDateTime, formatVnd } from '../../shared/format.util';
import { isoDay } from '../../shared/period';
import { PrintDocumentComponent } from '../../shared/print/print-document.component';
import { PrintMenuComponent } from '../../shared/print/print-menu.component';
import { RetailShift, RetailShiftDetail, differenceText } from './retail-shift';
import { RetailShiftDialogComponent } from './retail-shift-dialog.component';
import { RetailService } from './retail.service';

/** /ban-le/ca: các ca bán tại quầy, xem chi tiết, in phiếu kết ca và kết một ca còn mở. */
@Component({
  selector: 'app-retail-shifts',
  standalone: true,
  imports: [RouterLink, DataTableComponent, PrintDocumentComponent, PrintMenuComponent, RetailShiftDialogComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Ca bán tại quầy</h1>
        <p class="subtitle">Tiền phải có cuối ca so với tiền đếm được. Mở ca ở màn <a class="code-link" routerLink="/ban-le">Bán lẻ tại quầy</a>.</p>
      </div>
    </div>

    @if (detail(); as s) {
      <section class="card section-block" aria-labelledby="shift-detail">
        <h2 id="shift-detail" class="form-section-title">Ca {{ s.code }} · {{ s.accountName }}</h2>
        <dl class="list-totals">
          @for (r of figures(); track r.label) { <div><dt>{{ r.label }}</dt><dd class="num" [class.text-danger]="r.bad">{{ r.text }}</dd></div> }
        </dl>
        @if (s.payments.length) {
          <h3 class="form-section-title">Tiền bán hàng theo quỹ</h3>
          <dl class="list-totals">
            @for (p of s.payments; track p.accountId) { <div><dt>{{ p.accountName }}</dt><dd class="num">{{ vnd(p.amount) }}</dd></div> }
          </dl>
        }
        @if (s.note) { <p>Ghi chú: {{ s.note }}</p> }
        <div class="toolbar">
          <button type="button" class="btn" (click)="detail.set(null)">Đóng</button>
          @if (s.closedAt) {
            <app-print-menu kind="retail-shift" label="In phiếu kết ca" [papers]="['K80', 'A5']" [down]="true" />
          } @else {
            <button type="button" class="btn btn-primary" (click)="dialog().closeFor(s)">Kết ca</button>
          }
        </div>
      </section>
    }

    <app-data-table [columns]="columns" [rows]="rows()" [actions]="actions()" emptyTitle="Chưa có ca bán nào"
      emptyHint="Mở ca ở màn Bán lẻ tại quầy trước khi bán." />

    <ng-template #actionsTpl let-s>
      <span class="row-actions"><button type="button" class="btn row-act-btn" (click)="show(s.id)">{{ s.closedAt ? 'Xem' : 'Xem, kết ca' }}</button></span>
    </ng-template>

    <app-retail-shift-dialog (saved)="afterClose()" />

    @if (detail(); as s) {
      @if (s.closedAt) {
        <app-print-document title="PHIẾU KẾT CA" [no]="s.code" [date]="day(s.closedAt)"
          [signers]="[{ role: 'Thu ngân', name: s.closedByName ?? '', k80: true }, { role: 'Người nhận tiền', k80: true }]">
          <dl pdMeta class="pd-meta">
            <div><dt>Quỹ</dt><dd>{{ s.accountName }}</dd></div>
            <div><dt>Mở ca</dt><dd>{{ time(s.openedAt) }} · {{ s.openedByName }}</dd></div>
            <div><dt>Kết ca</dt><dd>{{ time(s.closedAt) }} · {{ s.closedByName }}</dd></div>
            <div [class.pd-empty]="!s.note"><dt>Ghi chú</dt><dd>{{ s.note || '—' }}</dd></div>
          </dl>
          <div class="pd-totals">
            @for (r of figures(); track r.label) { <div><span>{{ r.label }}</span><span>{{ r.text }}</span></div> }
          </div>
          <table class="pd-table">
            <thead><tr><th>Mệnh giá</th><th class="nw">Số tờ</th><th class="nw">Thành tiền</th></tr></thead>
            <tbody>
              @for (d of s.denominations; track d.value) {
                <tr><td>{{ vnd(d.value) }}</td><td class="r">{{ d.count }}</td><td class="r">{{ vnd(d.value * d.count) }}</td></tr>
              }
            </tbody>
          </table>
        </app-print-document>
      }
    }
  `,
})
export class RetailShiftsComponent {
  private readonly retail = inject(RetailService);
  private readonly toast = inject(ToastService);
  readonly vnd = formatVnd;
  readonly time = formatDateTime;
  /** Ngày theo giờ máy, không phải ngày UTC của chuỗi máy chủ gửi. */
  readonly day = (at: string) => isoDay(new Date(at));
  readonly dialog = viewChild.required(RetailShiftDialogComponent);
  private readonly actionsRef = viewChild<TemplateRef<{ $implicit: RetailShift }>>('actionsTpl');
  readonly actions = computed(() => this.actionsRef());

  readonly rows = signal<RetailShift[]>([]);
  readonly detail = signal<RetailShiftDetail | null>(null);
  readonly figures = computed(() => {
    const s = this.detail();
    if (!s) return [];
    const rows: { label: string; text: string; bad?: boolean }[] = [
      { label: 'Số đơn', text: String(s.orders) },
      { label: 'Tiền đầu ca', text: formatVnd(s.openingAmount) },
      { label: 'Bán thu tiền mặt', text: formatVnd(s.cash.sales) },
      { label: 'Thu khác', text: formatVnd(s.cash.otherIn) },
      { label: 'Chi khác', text: formatVnd(s.cash.otherOut) },
      { label: 'Phải có', text: formatVnd(s.cash.expected) },
    ];
    if (s.closedAt) {
      rows.push({ label: 'Đếm được', text: formatVnd(s.countedAmount ?? 0) }, { label: 'Chênh lệch', text: differenceText(s.difference ?? 0, formatVnd), bad: !!s.difference });
    }
    return rows;
  });

  private readonly money = (n: number | null) => (n === null ? '' : formatVnd(n));
  readonly columns: DataTableColumn<RetailShift>[] = [
    { key: 'code', label: 'Số ca', copy: true },
    { key: 'accountName', label: 'Quỹ' },
    { key: 'openedAt', label: 'Mở ca', format: (s) => formatDateTime(s.openedAt), mono: true },
    { key: 'openedByName', label: 'Người mở' },
    { key: 'closedAt', label: 'Kết ca', format: (s) => (s.closedAt ? formatDateTime(s.closedAt) : ''), mono: true },
    { key: 'closedByName', label: 'Người kết', format: (s) => s.closedByName ?? '' },
    { key: 'expectedAmount', label: 'Phải có', align: 'right', format: (s) => this.money(s.expectedAmount) },
    { key: 'countedAmount', label: 'Đếm được', align: 'right', format: (s) => this.money(s.countedAmount) },
    { key: 'difference', label: 'Chênh lệch', align: 'right', format: (s) => (s.difference === null ? '' : differenceText(s.difference, formatVnd)), tone: (s) => s.difference, toneFlow: false },
    { key: 'status', label: 'Trạng thái', format: (s) => (s.closedAt ? 'Đã kết' : 'Đang mở'), badge: (s) => (s.closedAt ? 'badge-muted' : 'badge-success') },
  ];

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try { this.rows.set(await this.retail.shifts()); } catch (e) { this.toast.error(errorText(e)); }
  }

  async show(id: string): Promise<void> {
    try { this.detail.set(await this.retail.shift(id)); } catch (e) { this.toast.error(errorText(e)); }
  }

  async afterClose(): Promise<void> {
    const id = this.detail()?.id;
    await Promise.all([this.load(), id ? this.show(id) : null]);
  }
}
