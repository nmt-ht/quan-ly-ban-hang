/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { PitRow, PitView } from '../../core/models/payroll.models';
import { AccountingService } from '../../core/services/accounting.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { HtkkExportDialogComponent } from '../../shared/htkk/htkk-export-dialog.component';
import { HtkkPeriod } from '../../shared/htkk/htkk-xml';
import { pitReturnFile } from '../../shared/htkk/pit-return.xml';
import { isoDay } from '../../shared/period';
import { PayrollPitYearComponent } from './payroll-pit-year.component';

/** Kỳ kê khai: cả năm, bốn quý, mười hai tháng → khoảng tháng. */
export const pitRange = (year: number, part: string): { from: string; to: string } => {
  const m = (n: number) => `${year}-${String(n).padStart(2, '0')}`;
  if (part === 'Y') return { from: m(1), to: m(12) };
  const n = Number(part.slice(1));
  return part.startsWith('Q') ? { from: m(n * 3 - 2), to: m(n * 3) } : { from: m(n), to: m(n) };
};

/** Kỳ của tờ khai 05/KK-TNCN: một tháng hoặc một quý. */
export function pitPeriod(year: number, part: string): HtkkPeriod {
  const { from, to } = pitRange(year, part);
  const last = new Date(year, Number(to.slice(5)), 0).getDate();
  return { kind: part.startsWith('Q') ? 'Q' : 'M', n: Number(part.slice(1)), year, from: `${from}-01`, to: `${to}-${last}` };
}

const LINES: { label: string; key: 'people' | 'income' | 'taxExempt' | 'withheldPeople' | 'withheldIncome' | 'pit'; count?: boolean }[] = [
  { label: 'Số người được trả thu nhập', key: 'people', count: true }, { label: 'Tổng thu nhập chịu thuế đã trả', key: 'income' }, { label: 'Thu nhập làm thêm giờ được miễn thuế', key: 'taxExempt' },
  { label: 'Số người đã khấu trừ thuế', key: 'withheldPeople', count: true }, { label: 'Thu nhập chịu thuế của người bị khấu trừ', key: 'withheldIncome' }, { label: 'Thuế TNCN đã khấu trừ', key: 'pit' },
];

/** Phần "Số liệu thuế TNCN" của trang Bảng lương: số để điền tờ khai khấu trừ thuế và bảng kê từng người. */
@Component({
  selector: 'app-payroll-pit',
  standalone: true,
  imports: [DataTableComponent, FormsModule, HtkkExportDialogComponent, NavIconComponent, PayrollPitYearComponent],
  template: `
    <div class="filters-bar">
      <select aria-label="Kỳ kê khai" [ngModel]="part()" (ngModelChange)="part.set($event); load()">
        <optgroup label="Quý">@for (q of [1, 2, 3, 4]; track q) { <option [value]="'Q' + q">Quý {{ q }}</option> }</optgroup>
        <optgroup label="Tháng">@for (m of months; track m) { <option [value]="'M' + m">Tháng {{ m }}</option> }</optgroup>
        <option value="Y">Cả năm</option>
      </select>
      <select aria-label="Năm kê khai" [ngModel]="year()" (ngModelChange)="year.set(+$event); load()">@for (y of years; track y) { <option [value]="y">{{ y }}</option> }</select>
      <button type="button" class="btn" [disabled]="!data()?.rows?.length" (click)="exportXlsx()"><app-nav-icon name="download" />Xuất Excel</button>
      @if (part() !== 'Y') { <button type="button" class="btn" [disabled]="!data()?.rows?.length" (click)="exportXml()"><app-nav-icon name="download" />Xuất 05/KK-TNCN cho HTKK</button> }
    </div>
    @if (data(); as d) {
      <p class="hint">{{ d.periods.length ? 'Lấy từ bảng lương đã chốt tháng ' + periodText() + '.' : 'Chưa chốt bảng lương nào trong kỳ này.' }} Kế toán kiểm tra lại trong HTKK trước khi nộp.</p>
      @if (d.rows.length) {
        <div class="rp-surface book-wrap">
          <table class="line-table book-table">
            <thead><tr><th scope="col">Chỉ tiêu</th><th scope="col" class="r">Có hợp đồng lao động</th><th scope="col" class="r">Thời vụ, vãng lai</th><th scope="col" class="r">Tổng cộng</th></tr></thead>
            <tbody>@for (l of lines; track l.key) { <tr><td>{{ l.label }}</td><td class="r num">{{ show(d.contract[l.key], l.count) }}</td><td class="r num">{{ show(d.casual[l.key], l.count) }}</td><td class="r num"><b>{{ show(d.total[l.key], l.count) }}</b></td></tr> }</tbody>
          </table>
        </div>
      }
      @if (part() === 'Y') { <app-payroll-pit-year [year]="year()" /> }
      <app-data-table [columns]="columns" [rows]="d.rows" emptyTitle="Chưa có số liệu" emptyHint="Chốt bảng lương các tháng trong kỳ kê khai để có số ở đây." />
    }
    <app-htkk-export-dialog />
  `,
})
export class PayrollPitComponent {
  private readonly svc = inject(AccountingService);
  private readonly toast = inject(ToastService);
  private readonly htkk = viewChild.required(HtkkExportDialogComponent);
  readonly lines = LINES;
  readonly months = Array.from({ length: 12 }, (_, i) => i + 1);
  private readonly now = isoDay(new Date());
  readonly years = Array.from({ length: 6 }, (_, i) => Number(this.now.slice(0, 4)) - i);
  readonly year = signal(this.years[0]);
  readonly part = signal('Q' + Math.ceil(Number(this.now.slice(5, 7)) / 3));
  readonly data = signal<PitView | null>(null);
  readonly periodText = computed(() => (this.data()?.periods ?? []).map((p) => p.split('-').reverse().join('/')).join(', '));
  readonly show = (v: number, count?: boolean) => (count ? String(v) : formatVnd(v));

  readonly columns: DataTableColumn<PitRow>[] = [
    { key: 'code', label: 'Mã', mono: true },
    { key: 'name', label: 'Họ tên' },
    { key: 'taxCode', label: 'Mã số thuế', format: (r) => r.taxCode ?? 'Chưa có', mono: true },
    { key: 'months', label: 'Số tháng', align: 'right', format: (r) => String(r.months) },
    { key: 'gross', label: 'Tổng thu nhập', align: 'right', format: (r) => formatVnd(r.gross) },
    { key: 'taxExempt', label: 'Miễn thuế', align: 'right', format: (r) => formatVnd(r.taxExempt) },
    { key: 'insurance', label: 'Bảo hiểm', align: 'right', format: (r) => formatVnd(r.insurance) },
    { key: 'deduction', label: 'Giảm trừ', align: 'right', format: (r) => formatVnd(r.deduction) },
    { key: 'taxable', label: 'Thu nhập tính thuế', align: 'right', format: (r) => formatVnd(r.taxable) },
    { key: 'pit', label: 'Đã khấu trừ', align: 'right', format: (r) => formatVnd(r.pit) },
  ];

  private seq = 0;
  constructor() { void this.load(); }

  async load() {
    const seq = ++this.seq;
    const { from, to } = pitRange(this.year(), this.part());
    try {
      const d = await this.svc.payrollPit(from, to);
      if (seq === this.seq) this.data.set(d);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  exportXml() {
    const d = this.data()!;
    const period = pitPeriod(this.year(), this.part());
    void this.htkk().open(`Xuất 05/KK-TNCN ${period.kind === 'Q' ? 'quý' : 'tháng'} ${period.n}/${period.year} cho HTKK`, (taxpayer, today) => pitReturnFile(d, period, taxpayer, today));
  }

  async exportXlsx() {
    const d = this.data()!;
    const vnd = (header: string) => ({ header, width: 18, numFmt: '#,##0' });
    try {
      await downloadWorkbook(exportFileName(`Thuế TNCN ${d.from} đến ${d.to}`), [
        { name: 'Chỉ tiêu tờ khai', columns: [{ header: 'Chỉ tiêu', width: 44 }, vnd('Có hợp đồng'), vnd('Thời vụ'), vnd('Tổng cộng')], rows: LINES.map((l) => [l.label, d.contract[l.key], d.casual[l.key], d.total[l.key]]) },
        {
          name: 'Từng người', columns: [{ header: 'Mã', width: 12 }, { header: 'Họ tên', width: 28 }, { header: 'Mã số thuế', width: 16 }, { header: 'Số tháng', width: 10 }, vnd('Tổng thu nhập'), vnd('Miễn thuế'), vnd('Bảo hiểm'), vnd('Giảm trừ'), vnd('Thu nhập tính thuế'), vnd('Đã khấu trừ')],
          rows: d.rows.map((r) => [r.code, r.name, r.taxCode ?? '', r.months, r.gross, r.taxExempt, r.insurance, r.deduction, r.taxable, r.pit]),
        },
      ]);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
