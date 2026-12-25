/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { errorText } from '../../core/api/api.service';
import { ProductionSheet, ProductionSheetRow } from '../../core/models/costing.models';
import { AccountingService } from '../../core/services/accounting.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { MonthPickerComponent } from '../../shared/month-picker/month-picker.component';
import { isoDay } from '../../shared/period';

const AMOUNTS: { key: 'opening' | 'material' | 'labor' | 'overhead' | 'finished' | 'closing'; label: string }[] = [
  { key: 'opening', label: 'Dở dang đầu tháng' }, { key: 'material', label: 'Vật tư' }, { key: 'labor', label: 'Nhân công' }, { key: 'overhead', label: 'Sản xuất chung' },
  { key: 'finished', label: 'Giá thành hoàn thành' }, { key: 'closing', label: 'Dở dang cuối tháng' },
];

/** Phần "Bảng tính theo tháng" của trang Giá thành: dở dang đầu, phát sinh, hoàn thành, dở dang cuối của từng lệnh và đối chiếu TK 154. */
@Component({
  selector: 'app-production-sheet',
  standalone: true,
  imports: [MonthPickerComponent, NavIconComponent],
  template: `
    <div class="filters-bar">
      <app-month-picker ariaLabel="Tháng tính giá thành" [value]="month()" (valueChange)="setMonth($event)" />
      <button type="button" class="btn" [disabled]="!data()?.rows?.length" (click)="exportXlsx()"><app-nav-icon name="download" />Xuất Excel</button>
    </div>
    @if (data(); as d) {
      <dl class="list-totals">
        <div><dt>Dở dang của các lệnh</dt><dd class="num">{{ money(d.balance.wip) }}</dd></div>
        <div><dt>Chi phí chưa phân bổ</dt><dd class="num">{{ money(d.balance.unallocated) }}</dd></div>
        <div><dt>Số dư TK 154</dt><dd class="num">{{ money(d.balance.ledger) }}</dd></div>
        <div><dt>Chênh lệch</dt><dd class="num">{{ money(d.balance.difference) }}</dd></div>
      </dl>
      @if (d.balance.difference) { <p class="form-note">Bảng này lệch với sổ cái. Thường do phân bổ xong chưa tính lại giá xuất kho, lệnh làm trước ngày bắt đầu ghi sổ, năm trước chưa khoá sổ, hoặc bút toán tay ở TK 154.</p> }
      <div class="rp-surface book-wrap">
        <table class="line-table book-table">
          <thead><tr>
            <th scope="col">Lệnh</th><th scope="col">Thành phẩm</th>@for (a of amounts; track a.key) { <th scope="col" class="r">{{ a.label }}</th> }
            <th scope="col" class="r">Số làm được</th><th scope="col" class="r">Giá thành đơn vị</th>
          </tr></thead>
          <tbody>
            @for (r of d.rows; track r.id) {
              <tr><td class="num">{{ r.code }}</td><td class="ps-name">{{ r.productName }}</td>@for (a of amounts; track a.key) { <td class="r num">{{ money(r[a.key]) }}</td> }
                <td class="r num">{{ r.done ? r.produced : 'Đang làm' }}</td><td class="r num">{{ r.done ? money(r.unitCost) : '' }}</td></tr>
            } @empty { <tr><td class="book-none" [attr.colspan]="amounts.length + 4">Tháng này không có lệnh sản xuất nào.</td></tr> }
          </tbody>
          @if (d.rows.length) { <tfoot><tr><th scope="row" colspan="2">Tổng cộng</th>@for (a of amounts; track a.key) { <td class="r num"><b>{{ money(total(a.key)) }}</b></td> }<td></td><td></td></tr></tfoot> }
        </table>
      </div>
    }
  `,
  styles: [`.ps-name { min-width: 12rem; }`],
})
export class ProductionSheetComponent {
  private readonly svc = inject(AccountingService);
  private readonly toast = inject(ToastService);
  readonly amounts = AMOUNTS;
  readonly money = formatVnd;
  readonly month = signal(isoDay(new Date()).slice(0, 7));
  readonly data = signal<ProductionSheet | null>(null);
  private readonly rows = computed<ProductionSheetRow[]>(() => this.data()?.rows ?? []);

  private seq = 0;
  constructor() { void this.load(); }

  total(key: (typeof AMOUNTS)[number]['key']) { return this.rows().reduce((s, r) => s + r[key], 0); }

  setMonth(month: string) {
    if (!month || month === this.month()) return;
    this.month.set(month); this.data.set(null);
    void this.load();
  }

  async load() {
    const seq = ++this.seq;
    try {
      const d = await this.svc.productionSheet(this.month());
      if (seq === this.seq) this.data.set(d);
    } catch (e) { if (seq === this.seq) this.toast.error(errorText(e)); }
  }

  async exportXlsx() {
    const label = this.month().split('-').reverse().join('-');
    try {
      await downloadWorkbook(exportFileName(`Giá thành sản xuất ${label}`), [{
        name: 'Giá thành', columns: [{ header: 'Lệnh', width: 14 }, { header: 'Mã hàng', width: 14 }, { header: 'Thành phẩm', width: 32 }, ...AMOUNTS.map((a) => ({ header: a.label, width: 18, numFmt: '#,##0' })), { header: 'Số làm được', width: 12 }, { header: 'Giá thành đơn vị', width: 18, numFmt: '#,##0' }],
        rows: this.rows().map((r) => [r.code, r.productCode, r.productName, ...AMOUNTS.map((a) => r[a.key]), r.produced, r.unitCost]),
      }]);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
