/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AccountingService } from '../../core/services/accounting.service';
import { errorText } from '../../core/api/api.service';
import { PayrollParamsView, PayrollRunSummary, PayrollSettingsVersion, PayrollSheetView } from '../../core/models/domain.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { MonthPickerComponent } from '../../shared/month-picker/month-picker.component';
import { isoDay } from '../../shared/period';
import { CENTER_LABEL } from './employees.component';
import { ToastService } from '../../core/services/toast.service';
import { PrintDocumentComponent, PrintSigner } from '../../shared/print/print-document.component';
import { PrintService } from '../../shared/print/print.service';
import { PayrollPaymentsComponent } from './payroll-payments.component';
import { PayrollPitComponent } from './payroll-pit.component';

/** /ke-toan/luong — tính, chốt, huỷ bảng lương tháng; thiết lập tỷ lệ bảo hiểm, giảm trừ, biểu thuế. */
@Component({
  selector: 'app-accounting-payroll',
  standalone: true,
  imports: [FormsModule, NavIconComponent, DataTableComponent, MoneyInputDirective, MonthPickerComponent, PayrollPaymentsComponent, PayrollPitComponent, PrintDocumentComponent],
  template: `
    <div class="screen-only">
    <div class="page-header">
      <div>
        <h1>Bảng lương</h1>
        <p class="subtitle">Lương theo ngày công, lương khoán, làm thêm giờ, bảo hiểm và thuế TNCN. Chốt bảng lương thì ghi sổ, rồi chi lương và nộp bảo hiểm, thuế ngay ở đây.</p>
      </div>
    </div>

    <div class="filters-bar">
      <div class="segmented" role="group" aria-label="Phần của bảng lương">
        <button type="button" [attr.aria-pressed]="tab() === 'sheet'" (click)="tab.set('sheet')">Bảng lương</button>
        <button type="button" [attr.aria-pressed]="tab() === 'pay'" (click)="tab.set('pay')">Chi lương, nộp bảo hiểm</button>
        <button type="button" [attr.aria-pressed]="tab() === 'pit'" (click)="tab.set('pit')">Số liệu thuế TNCN</button>
      </div>
    </div>

    @if (tab() === 'pay') {
      <app-payroll-payments (changed)="afterPayment()" />
    } @else if (tab() === 'pit') {
      <app-payroll-pit />
    } @else {
    <div class="filters-bar">
      <label class="filter-label" for="pl-period">Kỳ lương</label>
      <app-month-picker inputId="pl-period" ariaLabel="Kỳ lương" [(value)]="period" (valueChange)="load()" />
    </div>

    @if (sheet(); as sh) {
      <section class="section-bare">
        <h3>Kỳ {{ sh.period }} — {{ sh.existing ? 'đã chốt' : 'xem trước (chưa chốt)' }}</h3>
        @if (sh.rows.length) {
          <dl class="list-totals">
            <div><dt>Tổng thu nhập</dt><dd class="num">{{ money(sh.totals.gross) }}</dd></div>
            <div><dt>Thuế TNCN</dt><dd class="num">{{ money(sh.totals.pit) }}</dd></div>
            <div><dt>Thực lĩnh</dt><dd class="num">{{ money(sh.totals.net) }}</dd></div>
            <div><dt>Doanh nghiệp đóng thêm</dt><dd class="num">{{ money(sh.totals.employerCost) }}</dd></div>
          </dl>
        }
        <div class="toolbar">
          @if (!sh.existing) {
            <button type="button" class="btn" [disabled]="busy()" (click)="load()"><app-nav-icon name="refresh" />Tính lại</button>
            <button type="button" class="btn btn-primary" [disabled]="busy() || !sh.rows.length" (click)="run()"><app-nav-icon name="check" />Chốt bảng lương</button>
          } @else {
            <button type="button" class="btn" (click)="print(sh)"><app-nav-icon name="printer" />In 02-LĐTL</button>
            <button type="button" class="btn btn-danger-ghost" [disabled]="busy()" (click)="cancel()">Huỷ bảng lương để tính lại</button>
          }
        </div>
        @if (missing(); as n) { <p class="form-note text-warning">{{ n }} nhân viên chưa có dòng trong bảng công của tháng nên đang tính đủ lương. Mở Chấm công, lương khoán rồi bấm Lưu bảng công để bổ sung.</p> }
        <div class="rp-surface rp-grid">
          <table class="line-table book-table">
            <thead><tr>
              <th scope="col">Mã</th><th scope="col">Họ tên</th><th scope="col">Bộ phận</th>
              <th scope="col" class="r">Ngày công</th><th scope="col" class="r">Lương thời gian</th><th scope="col" class="r">Lương khoán</th><th scope="col" class="r">Phụ cấp</th><th scope="col" class="r">Làm thêm giờ</th>
              <th scope="col" class="r">Thưởng / phụ cấp tháng</th><th scope="col" class="r">Tổng thu nhập</th>
              <th scope="col" class="r">Bảo hiểm NLĐ</th><th scope="col" class="r">Thu nhập tính thuế</th><th scope="col" class="r">Thuế TNCN</th>
              <th scope="col" class="r">Thực lĩnh</th>@if (sh.existing) { <th scope="col" class="r">Đã chi</th> }<th scope="col" class="r">DN đóng (BH + KPCĐ)</th>
            </tr></thead>
            <tbody>
              @for (r of sh.rows; track r.employeeId) {
                <tr>
                  <td class="code">{{ r.code }}</td><td class="pr-text">{{ r.name }}</td><td class="pr-text">{{ centerLabel(r.center) }}</td>
                  <td class="r num" [class.text-warning]="r.missingTimesheet">{{ r.missingTimesheet ? 'Chưa chấm' : (r.paidDays?.toLocaleString('vi-VN') ?? 'Đủ') }}</td>
                  <td class="r num" [class.is-zero]="!r.timePay">{{ money(r.timePay) }}</td><td class="r num" [class.is-zero]="!r.piecework">{{ money(r.piecework) }}</td>
                  <td class="r num" [class.is-zero]="!r.allowance">{{ money(r.allowance) }}</td><td class="r num" [class.is-zero]="!r.overtime">{{ money(r.overtime) }}</td>
                  <td class="r">
                    @if (sh.existing) { <span class="num">{{ money(r.adjustment) }}</span> }
                    @else { <input type="text" appMoney class="num adj-cell" placeholder="0" [attr.aria-label]="'Thưởng, phụ cấp ' + r.name" [(ngModel)]="r.adjustment" /> }
                  </td>
                  <td class="r num">{{ money(r.gross) }}</td>
                  <td class="r num">{{ money(r.bhxhEe + r.bhytEe + r.bhtnEe) }}</td>
                  <td class="r num">{{ money(r.taxable) }}</td>
                  <td class="r num" [class.is-zero]="!r.pit">{{ r.pit ? money(r.pit) : '—' }}</td>
                  <td class="r num"><b>{{ money(r.net) }}</b></td>
                  @if (sh.existing) { <td class="r num" [class.is-zero]="!r.paid">{{ money(r.paid ?? 0) }}</td> }
                  <td class="r num">{{ money(r.bhxhEr + r.bhytEr + r.bhtnEr + r.kpcd) }}</td>
                </tr>
              } @empty { <tr><td class="book-none" [attr.colspan]="sh.existing ? 16 : 15">Chưa có nhân viên đang làm việc.</td></tr> }
            </tbody>
            @if (sh.rows.length) {
              <tfoot><tr>
                <td colspan="4">TỔNG CỘNG</td>
                <td class="r num">{{ money(sum(sh, 'timePay')) }}</td><td class="r num">{{ money(sum(sh, 'piecework')) }}</td><td class="r num">{{ money(sum(sh, 'allowance')) }}</td><td class="r num">{{ money(sum(sh, 'overtime')) }}</td><td class="r num">{{ money(sum(sh, 'adjustment')) }}</td>
                <td class="r num">{{ money(sh.totals.gross) }}</td>
                <td class="r num">{{ money(sh.totals.employeeInsurance) }}</td>
                <td></td>
                <td class="r num">{{ money(sh.totals.pit) }}</td>
                <td class="r num">{{ money(sh.totals.net) }}</td>
                @if (sh.existing) { <td class="r num">{{ money(sum(sh, 'paid')) }}</td> }
                <td class="r num">{{ money(sh.totals.employerCost) }}</td>
              </tr></tfoot>
            }
          </table>
        </div>
      </section>
    }

    <section class="section-bare">
      <h3>Các kỳ đã chốt</h3>
      <app-data-table [columns]="runColumns" [rows]="runs()" [actions]="runActions()" emptyTitle="Chưa chốt bảng lương nào" emptyHint="Chốt bảng lương của một kỳ để thấy ở đây." />
    </section>

    <section class="card section-block" aria-labelledby="pl-set">
      <div class="toolbar set-head">
        <h2 id="pl-set" class="form-section-title">Thiết lập lương</h2>
        <button type="button" class="btn" [attr.aria-expanded]="showSettings()" (click)="toggleSettings()">{{ showSettings() ? 'Thu gọn' : 'Xem / sửa' }}</button>
      </div>
      @if (showSettings() && settings(); as s) {
        <div class="form-grid-3">
          @if (adding()) {
            <div class="field">
              <label for="ps-from">Áp dụng từ kỳ</label>
              <app-month-picker inputId="ps-from" ariaLabel="Áp dụng từ kỳ" [value]="s.effectiveFrom" (valueChange)="setFrom($event)" />
              <span class="hint" [class.text-danger]="duplicate()">{{ duplicate() ? 'Kỳ này đã có bộ tham số riêng, chọn bộ đó để sửa.' : 'Kỳ trước tháng này vẫn tính theo bộ cũ.' }}</span>
            </div>
          } @else {
            <div class="field">
              <label for="ps-version">Bộ tham số</label>
              <select id="ps-version" [ngModel]="s.effectiveFrom" (ngModelChange)="pickVersion($event)">
                @for (v of versions(); track v.effectiveFrom) { <option [value]="v.effectiveFrom">{{ versionText(v) }}</option> }
              </select>
              <span class="hint">Mỗi kỳ lương tính theo bộ áp dụng tại kỳ đó. Bảng lương đã chốt giữ nguyên số.</span>
            </div>
          }
        </div>
        <div class="toolbar">
          @if (adding()) {
            <button type="button" class="btn" (click)="pickVersion('')">Bỏ thêm bộ mới</button>
          } @else {
            <button type="button" class="btn" (click)="addVersion()"><app-nav-icon name="plus" />Thêm bộ áp dụng từ kỳ khác</button>
            @if (current(); as v) { @if (!v.first) { <button type="button" class="btn btn-danger-ghost" [disabled]="busy()" (click)="removeVersion(v)">Xoá bộ này</button> } }
          }
        </div>
        <p class="hint">Mặc định theo quy định áp dụng nửa cuối 2026. Các mức này đổi theo năm, hãy đối chiếu với kế toán trưởng hoặc văn bản mới nhất trước khi chốt lương.</p>
        <div class="form-grid-3">
          <div class="field"><label for="ps-bhxh-e">BHXH người lao động (%)</label><input id="ps-bhxh-e" type="number" step="0.1" class="num" [(ngModel)]="s.bhxhEmployee" /></div>
          <div class="field"><label for="ps-bhyt-e">BHYT người lao động (%)</label><input id="ps-bhyt-e" type="number" step="0.1" class="num" [(ngModel)]="s.bhytEmployee" /></div>
          <div class="field"><label for="ps-bhtn-e">BHTN người lao động (%)</label><input id="ps-bhtn-e" type="number" step="0.1" class="num" [(ngModel)]="s.bhtnEmployee" /></div>
          <div class="field"><label for="ps-bhxh-r">BHXH doanh nghiệp (%)</label><input id="ps-bhxh-r" type="number" step="0.1" class="num" [(ngModel)]="s.bhxhEmployer" /></div>
          <div class="field"><label for="ps-bhyt-r">BHYT doanh nghiệp (%)</label><input id="ps-bhyt-r" type="number" step="0.1" class="num" [(ngModel)]="s.bhytEmployer" /></div>
          <div class="field"><label for="ps-bhtn-r">BHTN doanh nghiệp (%)</label><input id="ps-bhtn-r" type="number" step="0.1" class="num" [(ngModel)]="s.bhtnEmployer" /></div>
          <div class="field"><label for="ps-kpcd">KPCĐ (%)</label><input id="ps-kpcd" type="number" step="0.1" class="num" [(ngModel)]="s.kpcd" /></div>
          <div class="field"><label for="ps-cap1">Trần BHXH, BHYT</label><input id="ps-cap1" type="text" appMoney class="num money-field" [(ngModel)]="s.socialCap" /></div>
          <div class="field"><label for="ps-cap2">Trần BHTN</label><input id="ps-cap2" type="text" appMoney class="num money-field" [(ngModel)]="s.unemploymentCap" /></div>
          <div class="field"><label for="ps-self">Giảm trừ bản thân</label><input id="ps-self" type="text" appMoney class="num money-field" [(ngModel)]="s.personalDeduction" /></div>
          <div class="field"><label for="ps-dep">Giảm trừ mỗi người phụ thuộc</label><input id="ps-dep" type="text" appMoney class="num money-field" [(ngModel)]="s.dependentDeduction" /></div>
          <div class="field"><label for="ps-hours">Số giờ một ngày công</label><input id="ps-hours" type="number" min="1" max="24" step="0.5" class="num" [(ngModel)]="s.hoursPerDay" /></div>
          <div class="field"><label for="ps-prorate">Phụ cấp</label><select id="ps-prorate" [(ngModel)]="s.prorateAllowance"><option [ngValue]="true">Tính theo ngày công</option><option [ngValue]="false">Trả đủ, không theo ngày công</option></select></div>
          <div class="field"><label for="ps-ot">Thuế trên tiền làm thêm giờ</label><select id="ps-ot" [(ngModel)]="s.overtimeTax"><option value="MIEN_TOAN_BO">Miễn thuế toàn bộ</option><option value="MIEN_PHAN_VUOT">Chỉ miễn phần cao hơn giờ thường</option><option value="TINH_THUE">Tính thuế như lương</option></select><span class="hint">Luật Thuế TNCN 109/2025/QH15 miễn toàn bộ từ kỳ thuế 2026.</span></div>
          <div class="field"><label for="ps-flat">Khấu trừ lao động thời vụ (%)</label><input id="ps-flat" type="number" step="0.5" class="num" [(ngModel)]="s.flatTaxRate" /></div>
          <div class="field"><label for="ps-flat-min">Khấu trừ từ mức chi trả</label><input id="ps-flat-min" type="text" appMoney class="num money-field" [(ngModel)]="s.flatTaxThreshold" /></div>
        </div>

        <h3 class="form-section-title">Biểu thuế TNCN luỹ tiến (theo thu nhập tính thuế tháng)</h3>
        <div class="rp-surface book-wrap">
          <table class="line-table book-table">
            <thead><tr><th scope="col" class="r">Đến mức (đồng)</th><th scope="col" class="r">Thuế suất (%)</th><th scope="col"><span class="visually-hidden">Xoá bậc</span></th></tr></thead>
            <tbody>
              @for (b of s.brackets; track $index; let i = $index) {
                <tr>
                  <td class="r"><input type="text" appMoney class="num money-field" [attr.aria-label]="'Đến mức bậc ' + (i + 1)" [(ngModel)]="b.upTo" [placeholder]="i === s.brackets.length - 1 ? 'Không giới hạn' : '0'" /></td>
                  <td class="r"><input type="number" step="0.5" class="num rate-cell" [attr.aria-label]="'Thuế suất bậc ' + (i + 1)" [(ngModel)]="b.rate" /></td>
                  <td><button type="button" class="icon-action" [attr.aria-label]="'Xoá bậc ' + (i + 1)" title="Xoá bậc" (click)="removeBracket(i)"><app-nav-icon name="trash" /></button></td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <div class="toolbar">
          <button type="button" class="btn" (click)="addBracket()"><app-nav-icon name="plus" />Thêm bậc</button>
          <button type="button" class="btn btn-primary" [disabled]="busy() || duplicate()" (click)="saveSettings()">{{ adding() ? 'Lưu bộ mới' : 'Lưu thiết lập' }}</button>
        </div>
      }
    </section>

    }
    </div>

    @if (printing(); as p) {
      <app-print-document title="BẢNG THANH TOÁN TIỀN LƯƠNG" formNo="02-LĐTL" [sub]="'Tháng ' + monthText(p.period)" [landscape]="true" [signers]="signers">
        <table class="pd-table">
          <thead><tr><th>STT</th><th>Họ tên</th><th class="r">Công</th><th class="r">Lương thời gian</th><th class="r">Lương khoán</th><th class="r">Phụ cấp</th><th class="r">Làm thêm</th><th class="r">Thưởng, khác</th><th class="r">Tổng thu nhập</th><th class="r">Bảo hiểm</th><th class="r">Thuế TNCN</th><th class="r">Thực lĩnh</th><th>Ký nhận</th></tr></thead>
          <tbody>
            @for (r of p.rows; track r.employeeId) {
              <tr><td>{{ $index + 1 }}</td><td>{{ r.name }}</td><td class="r">{{ r.paidDays?.toLocaleString('vi-VN') ?? 'Đủ' }}</td><td class="r">{{ money(r.timePay) }}</td><td class="r">{{ money(r.piecework) }}</td><td class="r">{{ money(r.allowance) }}</td><td class="r">{{ money(r.overtime) }}</td><td class="r">{{ money(r.adjustment) }}</td><td class="r">{{ money(r.gross) }}</td><td class="r">{{ money(r.bhxhEe + r.bhytEe + r.bhtnEe) }}</td><td class="r">{{ money(r.pit) }}</td><td class="r"><strong>{{ money(r.net) }}</strong></td><td></td></tr>
            }
          </tbody>
          <tfoot><tr><td colspan="3">Cộng</td><td class="r">{{ money(sum(p, 'timePay')) }}</td><td class="r">{{ money(sum(p, 'piecework')) }}</td><td class="r">{{ money(sum(p, 'allowance')) }}</td><td class="r">{{ money(sum(p, 'overtime')) }}</td><td class="r">{{ money(sum(p, 'adjustment')) }}</td><td class="r">{{ money(p.totals.gross) }}</td><td class="r">{{ money(p.totals.employeeInsurance) }}</td><td class="r">{{ money(p.totals.pit) }}</td><td class="r">{{ money(p.totals.net) }}</td><td></td></tr></tfoot>
        </table>
      </app-print-document>
    }

    <ng-template #runActionsTpl let-r>
      <button type="button" class="btn row-act-btn" (click)="open(r.period)">Xem</button>
    </ng-template>
  `,
  styles: [`
    .filter-label { font-size: var(--text-sm); color: var(--color-muted); }
    .pr-text { min-width: 10rem; }
    .adj-cell { width: 9rem; text-align: right; }
    .rate-cell { width: 6rem; text-align: right; }
    .money-field { text-align: right; }
    .set-head { justify-content: space-between; align-items: center; }
    .set-head .form-section-title { margin: 0; }
  `],
})
export class AccountingPayrollComponent {
  protected readonly toast = inject(ToastService);
  private readonly svc = inject(AccountingService);
  private readonly confirmer = inject(ConfirmService);
  readonly sheet = signal<PayrollSheetView | null>(null);
  readonly runs = signal<PayrollRunSummary[]>([]);
  readonly settings = signal<PayrollParamsView | null>(null);
  readonly showSettings = signal(false);
  readonly versions = signal<PayrollSettingsVersion[]>([]);
  /** Đang lập bộ tham số mới, chưa lưu. */
  readonly adding = signal(false);
  readonly current = computed(() => this.versions().find((v) => v.effectiveFrom === this.settings()?.effectiveFrom));
  readonly duplicate = computed(() => this.adding() && !!this.current());
  readonly busy = signal(false);
  readonly money = formatVnd;
  readonly tab = signal<'sheet' | 'pay' | 'pit'>('sheet');
  readonly printing = signal<PayrollSheetView | null>(null);
  readonly signers: PrintSigner[] = [{ role: 'Người lập' }, { role: 'Kế toán trưởng' }, { role: 'Giám đốc' }];
  readonly missing = computed(() => (this.sheet()?.rows ?? []).filter((r) => r.missingTimesheet).length);
  readonly monthText = (p: string) => p.split('-').reverse().join('/');
  readonly sum = (sh: PayrollSheetView, key: 'timePay' | 'piecework' | 'allowance' | 'overtime' | 'adjustment' | 'paid') => sh.rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
  private readonly printer = inject(PrintService);
  period = isoDay(new Date()).slice(0, 7);
  private readonly runActionsRef = viewChild<TemplateRef<{ $implicit: PayrollRunSummary }>>('runActionsTpl');
  readonly runActions = computed(() => this.runActionsRef());

  readonly runColumns: DataTableColumn<PayrollRunSummary>[] = [
    { key: 'period', label: 'Kỳ', mono: true },
    { key: 'employees', label: 'Nhân viên', align: 'right', format: (r) => String(r.employees) },
    { key: 'gross', label: 'Tổng thu nhập', align: 'right', format: (r) => formatVnd(r.gross) },
    { key: 'pit', label: 'Thuế TNCN', align: 'right', format: (r) => formatVnd(r.pit) },
    { key: 'net', label: 'Thực lĩnh', align: 'right', format: (r) => formatVnd(r.net) },
    { key: 'paid', label: 'Đã chi', align: 'right', format: (r) => formatVnd(r.paid) },
    { key: 'employerCost', label: 'DN đóng thêm', align: 'right', format: (r) => formatVnd(r.employerCost) },
  ];

  constructor() { this.load(); this.loadRuns(); }

  centerLabel(c: keyof typeof CENTER_LABEL) { return CENTER_LABEL[c]; }

  /** Kỳ đã chốt thì xem bảng đã lưu; chưa chốt thì tính xem trước (giữ số thưởng/phụ cấp đang nhập). */
  async load() {
    const keep = new Map((this.sheet()?.rows ?? []).map((r) => [r.employeeId, r.adjustment]));
    try {
      const pv = await this.svc.payrollPreview(this.period, [...keep].map(([employeeId, amount]) => ({ employeeId, amount: Number(amount) || 0 })));
      this.sheet.set(pv.existing ? await this.svc.payrollRunDetail(this.period) : pv);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async loadRuns() {
    try { this.runs.set((await this.svc.payrollRuns()).sort((a, b) => b.period.localeCompare(a.period))); } catch { /* danh sách kỳ đã chốt không bắt buộc */ }
  }

  /** Vừa chi hoặc huỷ chi lương: đọc lại số đã chi của bảng đang xem. */
  afterPayment() { void this.load(); void this.loadRuns(); }

  async print(sh: PayrollSheetView) {
    await this.printer.print('tt133-02ldtl', 'A4', () => this.printing.set(sh), () => this.printing.set(null));
  }

  open(period: string) { this.period = period; this.sheet.set(null); this.load(); }

  async run() {
    const sh = this.sheet();
    if (!sh) return;
    this.toast.clear(); this.busy.set(true);
    try {
      await this.svc.payrollRun(this.period, sh.rows.map((r) => ({ employeeId: r.employeeId, amount: Number(r.adjustment) || 0 })));
      this.toast.success(`Đã chốt bảng lương kỳ ${this.period}.`);
      this.sheet.set(null); await this.load(); await this.loadRuns();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }

  async cancel() {
    const ok = await this.confirmer.ask({ title: `Huỷ bảng lương kỳ ${this.period}?`, message: 'Các bút toán đã ghi sẽ được đảo lại. Sau đó có thể tính lại.', confirmLabel: 'Huỷ bảng lương', cancelLabel: 'Không huỷ', tone: 'danger' });
    if (!ok) return;
    this.toast.clear(); this.busy.set(true);
    try {
      await this.svc.payrollCancel(this.period);
      this.toast.success(`Đã huỷ bảng lương kỳ ${this.period}. Có thể tính lại.`);
      this.sheet.set(null); await this.load(); await this.loadRuns();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }

  async toggleSettings() {
    if (this.showSettings()) { this.showSettings.set(false); return; }
    if (await this.loadSettings()) this.showSettings.set(true);
  }

  private async loadSettings(period = ''): Promise<boolean> {
    try {
      const [versions, settings] = await Promise.all([this.svc.payrollSettingsVersions(), this.svc.payrollSettings(period)]);
      this.versions.set(versions); this.settings.set(settings); this.adding.set(false);
      return true;
    } catch (e) { this.toast.error(errorText(e)); return false; }
  }

  versionText(v: PayrollSettingsVersion): string {
    const next = this.versions().filter((x) => x.effectiveFrom > v.effectiveFrom).at(-1);
    const from = v.first ? 'Ban đầu' : 'Từ kỳ ' + this.monthText(v.effectiveFrom);
    return from + (next ? ', trước kỳ ' + this.monthText(next.effectiveFrom) : v.first ? ', mọi kỳ' : ' trở đi') + (v.runs ? ` (đã chốt ${v.runs} kỳ)` : '');
  }

  pickVersion(effectiveFrom: string) { void this.loadSettings(effectiveFrom); }

  /** Chép bộ đang xem làm bộ mới, mặc định áp dụng từ kỳ đang mở. */
  addVersion() {
    const s = this.settings();
    if (!s) return;
    this.adding.set(true);
    this.settings.set({ ...s, effectiveFrom: this.period });
  }

  setFrom(effectiveFrom: string) {
    const s = this.settings();
    if (s && effectiveFrom) this.settings.set({ ...s, effectiveFrom });
  }

  async removeVersion(v: PayrollSettingsVersion) {
    const ok = await this.confirmer.ask({
      title: `Xoá bộ tham số áp dụng từ kỳ ${this.monthText(v.effectiveFrom)}?`,
      message: 'Các kỳ chưa chốt sẽ tính theo bộ tham số liền trước. Bảng lương đã chốt giữ nguyên số.', confirmLabel: 'Xoá bộ này', cancelLabel: 'Không xoá', tone: 'danger',
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      await this.svc.removePayrollSettings(v.effectiveFrom);
      this.toast.success(`Đã xoá bộ tham số áp dụng từ kỳ ${this.monthText(v.effectiveFrom)}.`);
      await this.loadSettings(); this.sheet.set(null); await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }

  addBracket() {
    const s = this.settings();
    if (s) this.settings.set({ ...s, brackets: [...s.brackets, { upTo: null, rate: 0 }] });
  }

  removeBracket(i: number) {
    const s = this.settings();
    if (s) this.settings.set({ ...s, brackets: s.brackets.filter((_, j) => j !== i) });
  }

  async saveSettings() {
    const s = this.settings();
    if (!s || this.duplicate()) return;
    this.toast.clear(); this.busy.set(true);
    try {
      const brackets = s.brackets.map((b) => ({ upTo: b.upTo ? Number(b.upTo) : undefined, rate: Number(b.rate) || 0 }));
      const saved = await this.svc.savePayrollSettings({ ...s, brackets });
      await this.loadSettings(saved.effectiveFrom);
      this.toast.success('Đã lưu thiết lập lương. Áp dụng khi chốt các kỳ thuộc bộ tham số này.');
      this.sheet.set(null); await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }
}
