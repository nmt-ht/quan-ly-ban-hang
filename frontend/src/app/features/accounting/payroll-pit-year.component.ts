/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { PitYearRow, PitYearView } from '../../core/models/payroll.models';
import { AccountingService } from '../../core/services/accounting.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { HtkkExportDialogComponent } from '../../shared/htkk/htkk-export-dialog.component';
import { pitYearFile } from '../../shared/htkk/pit-return.xml';

/** Quyết toán thuế TNCN cả năm: đánh dấu người uỷ quyền, xem thừa thiếu từng người, xuất 05/QTT-TNCN cho HTKK. */
@Component({
  selector: 'app-payroll-pit-year',
  standalone: true,
  imports: [HtkkExportDialogComponent, NavIconComponent, RouterLink],
  template: `
    @if (data(); as d) {
      @if (d.contract.length) {
        <div class="section-block">
          <h2 class="form-section-title">Quyết toán năm {{ d.year }}</h2>
          <p class="hint">Đánh dấu người uỷ quyền cho công ty quyết toán thay: được giảm trừ bản thân đủ 12 tháng, trừ cả bảo hiểm đã đóng, thuế tính lại theo cả năm. Người tự quyết toán thì để trống.</p>
          @if (missing().length) { <p class="notice is-warning">Chưa kê tên người phụ thuộc của {{ missing().join(', ') }}. Kê ở màn <a class="code-link" routerLink="/ke-toan/nhan-vien">Nhân viên</a> trước khi xuất tờ khai.</p> }
          <div class="rp-surface book-wrap">
            <table class="line-table book-table">
              <thead><tr>
                <th scope="col"><label class="check-line"><input type="checkbox" [checked]="allOn()" [indeterminate]="!allOn() && someOn()" [disabled]="busy()" (change)="set(ids(), $any($event.target).checked)" /> Uỷ quyền</label></th>
                <th scope="col">Nhân viên</th><th scope="col" class="r">Thu nhập chịu thuế</th><th scope="col" class="r">Giảm trừ</th><th scope="col" class="r">Thu nhập tính thuế</th>
                <th scope="col" class="r">Đã khấu trừ</th><th scope="col" class="r">Phải nộp cả năm</th><th scope="col" class="r">Kết quả</th>
              </tr></thead>
              <tbody>
                @for (r of d.contract; track r.employeeId) {
                  <tr>
                    <td><input type="checkbox" [checked]="r.authorized" [disabled]="busy()" (change)="set([r.employeeId], $any($event.target).checked)" [attr.aria-label]="r.name + ' uỷ quyền quyết toán'" /></td>
                    <td>{{ r.name }} <span class="code">{{ r.code }}</span></td>
                    <td class="r num">{{ vnd(r.income) }}</td>
                    <td class="r num">{{ vnd(r.deduction) }}</td><td class="r num">{{ vnd(r.taxable) }}</td><td class="r num">{{ vnd(r.withheld) }}</td>
                    <td class="r num">{{ r.authorized ? vnd(r.due) : '—' }}</td>
                    <td class="r num" [class.text-danger]="r.remaining > 0 && !r.waived">{{ result(r) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </div>
      }
      @if (d.contract.length || d.casual.length) {
        <div class="toolbar">
          <button type="button" class="btn btn-primary" (click)="exportXml()"><app-nav-icon name="download" />Xuất 05/QTT-TNCN cho HTKK</button>
          <button type="button" class="btn" (click)="exportXlsx()"><app-nav-icon name="download" />Xuất Excel quyết toán</button>
        </div>
      }
    }
    <app-htkk-export-dialog />
  `,
  styles: [`td input[type='checkbox'] { width: auto; min-height: 0; } .toolbar { margin-bottom: var(--space-md); }`],
})
export class PayrollPitYearComponent {
  private readonly svc = inject(AccountingService);
  private readonly toast = inject(ToastService);
  private readonly htkk = viewChild.required(HtkkExportDialogComponent);
  readonly year = input.required<number>();
  readonly vnd = formatVnd;
  readonly busy = signal(false);
  readonly data = signal<PitYearView | null>(null);
  readonly ids = computed(() => this.data()?.contract.map((r) => r.employeeId) ?? []);
  readonly allOn = computed(() => !!this.data()?.contract.every((r) => r.authorized));
  readonly someOn = computed(() => !!this.data()?.contract.some((r) => r.authorized));
  readonly missing = computed(() => this.data()?.contract.filter((r) => r.missingDependents).map((r) => r.name) ?? []);

  constructor() {
    effect(() => { void this.load(this.year()); });
  }

  result(r: PitYearRow): string {
    if (!r.authorized) return 'Tự quyết toán';
    if (r.overpaid) return `Nộp thừa ${formatVnd(r.overpaid)}`;
    if (r.waived) return `Thiếu ${formatVnd(r.remaining)}, được miễn`;
    return r.remaining ? `Còn thiếu ${formatVnd(r.remaining)}` : 'Đủ';
  }

  private async load(year: number) {
    this.data.set(null);
    try {
      const d = await this.svc.pitYear(year);
      if (year === this.year()) this.data.set(d);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async set(employeeIds: string[], authorized: boolean) {
    const year = this.year();
    this.busy.set(true);
    try {
      const d = await this.svc.setPitAuthorization(year, employeeIds, authorized);
      if (year === this.year()) this.data.set(d);
    } catch (e) {
      this.toast.error(errorText(e));
      await this.load(year); // trả các ô đánh dấu về đúng giá trị đang lưu
    } finally { this.busy.set(false); }
  }

  exportXml() {
    const d = this.data()!;
    void this.htkk().open(`Xuất 05/QTT-TNCN năm ${d.year} cho HTKK`, (taxpayer, today) => pitYearFile(d, taxpayer, today));
  }

  async exportXlsx() {
    const d = this.data()!;
    const vnd = (header: string) => ({ header, width: 18, numFmt: '#,##0' });
    const who = [{ header: 'Mã', width: 12 }, { header: 'Họ tên', width: 28 }, { header: 'Mã số thuế', width: 16 }];
    try {
      await downloadWorkbook(exportFileName(`Quyết toán TNCN ${d.year}`), [
        {
          name: 'Có hợp đồng', columns: [...who, { header: 'Uỷ quyền', width: 12 }, vnd('Thu nhập chịu thuế'), vnd('Bảo hiểm'), vnd('Giảm trừ'), vnd('Thu nhập tính thuế'), vnd('Đã khấu trừ'), vnd('Phải nộp'), vnd('Nộp thừa'), vnd('Còn thiếu')],
          rows: d.contract.map((r) => [r.code, r.name, r.taxCode ?? '', r.authorized ? 'Có' : '', r.income, r.insurance, r.deduction, r.taxable, r.withheld, r.due, r.overpaid, r.remaining]),
        },
        { name: 'Thời vụ', columns: [...who, vnd('Thu nhập chịu thuế'), vnd('Đã khấu trừ')], rows: d.casual.map((r) => [r.code, r.name, r.taxCode ?? '', r.income, r.withheld]) },
        {
          name: 'Người phụ thuộc', columns: [{ header: 'Nhân viên', width: 28 }, { header: 'Người phụ thuộc', width: 28 }, { header: 'Ngày sinh', width: 14 }, { header: 'Mã số thuế', width: 16 }, { header: 'Từ tháng', width: 12 }, { header: 'Đến tháng', width: 12 }],
          rows: d.contract.flatMap((r) => r.dependents.map((x) => [r.name, x.name, x.birthDate.split('-').reverse().join('/'), x.taxCode, x.from.split('-').reverse().join('/'), x.to.split('-').reverse().join('/')])),
        },
      ]);
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
