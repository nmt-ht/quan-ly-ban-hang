/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { FxAccountView, FxDifferenceView, FxDocument, FxOverview, FxRateView } from '../../core/models/fx.models';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { formatVnd } from '../../shared/format.util';
import { formatDay, isoDay } from '../../shared/period';
import { CURRENCIES } from '../sales-orders/sales-order.rules';
import { FxPageService } from './fx-page.service';
import { FxRevaluationComponent } from './fx-revaluation.component';
import { FxVoucherComponent, fxText } from './fx-voucher.component';

type Tab = 'balance' | 'voucher' | 'difference' | 'rates' | 'revalue';
const TABS: { value: Tab; label: string }[] = [
  { value: 'balance', label: 'Số dư' }, { value: 'voucher', label: 'Thu, chi ngoại tệ' }, { value: 'difference', label: 'Chênh lệch' }, { value: 'rates', label: 'Tỷ giá' }, { value: 'revalue', label: 'Đánh giá lại cuối kỳ' },
];

/** /ke-toan/ngoai-te — quỹ và công nợ bằng ngoại tệ, tỷ giá, chênh lệch tỷ giá, đánh giá lại cuối kỳ. */
@Component({
  selector: 'app-accounting-fx',
  standalone: true,
  imports: [DataTableComponent, FormsModule, FxRevaluationComponent, FxVoucherComponent, NavIconComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Ngoại tệ</h1>
        <p class="subtitle">Sổ ghi bằng VND quy đổi, kèm số ngoại tệ. Mua, bán ngoại tệ lập ở Thu, chi tiền › Chuyển tiền nội bộ.</p>
      </div>
      @if (tab() === 'rates' && canEdit) { <div class="toolbar"><button type="button" class="btn btn-primary" (click)="addRate()"><app-nav-icon name="plus" />Nhập tỷ giá</button></div> }
    </div>
    <div class="filters-bar">
      <div class="segmented nt-tabs" role="group" aria-label="Xem">
        @for (t of tabs; track t.value) { <button type="button" [attr.aria-pressed]="tab() === t.value" (click)="tab.set(t.value)">{{ t.label }}</button> }
      </div>
    </div>
    @if (data(); as d) {
      @switch (tab()) {
        @case ('balance') {
          <h2 class="form-section-title">Quỹ ngoại tệ</h2>
          <app-data-table [columns]="accountColumns" [rows]="d.accounts" emptyTitle="Chưa có quỹ ngoại tệ" emptyHint="Thêm ở Thu, chi tiền › Tài khoản tiền và chọn loại tiền khác VND." />
          <h2 class="form-section-title nt-next">Đơn còn nợ bằng ngoại tệ</h2>
          <app-data-table [columns]="documentColumns" [rows]="d.documents" emptyTitle="Không có đơn nợ ngoại tệ" emptyHint="Đơn bán xuất khẩu và đơn mua có chọn loại tiền sẽ hiện ở đây sau khi giao, nhận hàng." />
        }
        @case ('voucher') { <app-fx-voucher [accounts]="d.accounts" (saved)="load()" /> }
        @case ('difference') { <app-data-table [columns]="differenceColumns" [rows]="d.differences" emptyTitle="Chưa có chênh lệch tỷ giá" emptyHint="Phát sinh khi thu, trả đơn ngoại tệ hoặc khi đánh giá lại cuối kỳ." /> }
        @case ('rates') { <app-data-table [columns]="rateColumns" [rows]="d.rates" [actions]="canEdit ? rateActions() : undefined" emptyTitle="Chưa nhập tỷ giá" emptyHint="Tỷ giá gần nhất được điền sẵn khi đánh giá lại." /> }
        @case ('revalue') { <app-fx-revaluation [history]="d.revaluations" (saved)="load()" /> }
      }
    }
    <ng-template #rateActionsTpl let-r><button type="button" class="icon-action" [attr.aria-label]="'Xoá tỷ giá ' + r.currency + ' ngày ' + day(r.date)" title="Xoá" (click)="removeRate(r)"><app-nav-icon name="trash" /></button></ng-template>
  `,
  styles: [`.nt-tabs { flex-wrap: wrap; } .nt-next { margin-top: var(--space-lg); }`],
})
export class AccountingFxComponent {
  private readonly svc = inject(FxPageService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  readonly canEdit = inject(AuthService).can('accounting.manual');
  private readonly rateActionsRef = viewChild<TemplateRef<{ $implicit: FxRateView }>>('rateActionsTpl');
  readonly rateActions = computed(() => this.rateActionsRef());
  readonly tabs = TABS;
  readonly tab = signal<Tab>('balance');
  readonly data = signal<FxOverview | null>(null);
  readonly day = formatDay;

  readonly accountColumns: DataTableColumn<FxAccountView>[] = [
    { key: 'name', label: 'Quỹ' },
    { key: 'fx', label: 'Số dư ngoại tệ', align: 'right', format: (a) => fxText(a.fx, a.currency) },
    { key: 'bookRate', label: 'Tỷ giá ghi sổ', align: 'right', format: (a) => fxText(a.bookRate) },
    { key: 'vnd', label: 'Quy đổi', align: 'right', format: (a) => formatVnd(a.vnd) },
  ];
  readonly documentColumns: DataTableColumn<FxDocument>[] = [
    { key: 'ref', label: 'Đơn', copy: true },
    { key: 'side', label: 'Loại', format: (d) => (d.side === 'KHACH_HANG' ? 'Phải thu' : 'Phải trả') },
    { key: 'partnerName', label: 'Đối tác' },
    { key: 'fxOpen', label: 'Còn nợ', align: 'right', format: (d) => fxText(d.fxOpen, d.currency) },
    { key: 'bookRate', label: 'Tỷ giá ghi sổ', align: 'right', format: (d) => fxText(d.bookRate) },
    { key: 'vndOpen', label: 'Quy đổi', align: 'right', format: (d) => formatVnd(d.vndOpen) },
  ];
  readonly differenceColumns: DataTableColumn<FxDifferenceView>[] = [
    { key: 'code', label: 'Số', mono: true },
    { key: 'date', label: 'Ngày', format: (d) => formatDay(d.date), mono: true },
    { key: 'ref', label: 'Đơn', mono: true },
    { key: 'why', label: 'Phát sinh từ', format: (d) => d.voucherCode ?? 'Đánh giá lại' },
    { key: 'fxAmount', label: 'Ngoại tệ', align: 'right', format: (d) => fxText(d.fxAmount, d.currency) },
    { key: 'bookRate', label: 'Tỷ giá ghi sổ', align: 'right', format: (d) => fxText(d.bookRate) },
    { key: 'rate', label: 'Tỷ giá lần này', align: 'right', format: (d) => fxText(d.rate) },
    { key: 'amount', label: 'Lãi (+), lỗ (−)', align: 'right', format: (d) => formatVnd(d.side === 'KHACH_HANG' ? d.amount : 0 - d.amount) },
  ];
  readonly rateColumns: DataTableColumn<FxRateView>[] = [
    { key: 'date', label: 'Ngày', format: (r) => formatDay(r.date), mono: true },
    { key: 'currency', label: 'Loại tiền' },
    { key: 'rate', label: 'Tỷ giá', align: 'right', format: (r) => fxText(r.rate) },
    { key: 'updatedBy', label: 'Người nhập' },
  ];

  constructor() { void this.load(); }

  async load() {
    try { this.data.set(await this.svc.overview()); } catch (e) { this.toast.error(errorText(e)); }
  }

  async addRate() {
    const done = await this.confirm.form({
      title: 'Nhập tỷ giá', message: 'Số VND cho một đơn vị ngoại tệ. Nhập lại cùng ngày thì thay số cũ.', confirmLabel: 'Lưu tỷ giá',
      fields: [
        { key: 'currency', label: 'Loại tiền', type: 'select', required: true, value: 'USD', options: CURRENCIES.filter((c) => c !== 'VND').map((c) => ({ value: c, label: c })) },
        { key: 'date', label: 'Ngày', type: 'date', required: true, value: isoDay(new Date()), max: isoDay(new Date()) },
        { key: 'rate', label: 'Tỷ giá', type: 'number', required: true, placeholder: 'VD: 25400' },
      ],
      run: (v) => this.svc.saveRate({ currency: v['currency'], date: v['date'], rate: Number(v['rate']) }),
    });
    if (done) { this.toast.success('Đã lưu tỷ giá.'); await this.load(); }
  }

  async removeRate(r: FxRateView) {
    if (!(await this.confirm.ask({ title: `Xoá tỷ giá ${r.currency} ngày ${formatDay(r.date)}?`, message: 'Các phiếu đã lập không đổi.', confirmLabel: 'Xoá', tone: 'danger' }))) return;
    try { await this.svc.removeRate(r.currency, r.date); await this.load(); } catch (e) { this.toast.error(errorText(e)); }
  }
}
