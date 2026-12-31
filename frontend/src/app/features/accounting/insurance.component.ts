/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { InsuranceChange, InsuranceDeclaration, InsuranceMonth, InsuranceSuggestion, InsuranceTotals } from '../../core/models/insurance.models';
import { AccountingService } from '../../core/services/accounting.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService, DialogField } from '../../shared/confirm/confirm.service';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { MonthPickerComponent } from '../../shared/month-picker/month-picker.component';
import { formatDay, isoDay } from '../../shared/period';
import { CHANGE_LABEL, D02_COLUMNS, D02_NOTE, D02_TITLE, d02Cells, d02Rows } from '../../shared/print/insurance/d02-lt';
import { PrintService } from '../../shared/print/print.service';
import { BookPrintComponent } from '../../shared/print/tt133/book-print.component';

interface Draft extends InsuranceSuggestion { picked: boolean; toMonth: string; effectiveDate: string; note: string }

const UP: InsuranceChange[] = ['TANG_MOI', 'TANG_LAI'];
const CHANGE: InsuranceChange[] = ['DIEU_CHINH_LUONG', 'DIEU_CHINH_CHUC_DANH'];
const DOWN = (Object.keys(CHANGE_LABEL) as InsuranceChange[]).filter((k) => k.startsWith('GIAM_'));
/** Nghỉ có thời hạn: mới cần tháng kết thúc. */
const LEAVE: InsuranceChange[] = ['GIAM_OM_DAU', 'GIAM_THAI_SAN', 'GIAM_KHONG_LUONG', 'GIAM_TAM_HOAN'];

/** /ke-toan/bao-hiem — việc cần báo tăng, giảm, điều chỉnh bảo hiểm mỗi tháng (D02-LT), các lần đã báo, đối chiếu số phải đóng. */
@Component({
  selector: 'app-accounting-insurance',
  standalone: true,
  imports: [BookPrintComponent, DateInputDirective, FormsModule, MoneyInputDirective, MonthPickerComponent, NavIconComponent, RouterLink],
  template: `
   <div class="screen-only">
    <div class="page-header">
      <div><h1>Kê khai bảo hiểm</h1><p class="subtitle">So bảng lương từng tháng với những gì đã báo cơ quan BHXH để biết ai cần báo tăng, giảm, điều chỉnh, rồi lập danh sách D02-LT.</p></div>
      <div class="toolbar"><button type="button" class="btn" [disabled]="!month()" (click)="editUnit()"><app-nav-icon name="pencil" />Thông tin đơn vị</button></div>
    </div>

    <div class="filters-bar">
      <div class="segmented" role="group" aria-label="Xem">
        <button type="button" [attr.aria-pressed]="tab() === 'todo'" (click)="tab.set('todo')">Cần báo</button>
        <button type="button" [attr.aria-pressed]="tab() === 'done'" (click)="tab.set('done')">Đã báo</button>
      </div>
      @if (tab() === 'todo') { <app-month-picker ariaLabel="Tháng kê khai" [value]="period()" (valueChange)="setPeriod($event)" /> }
    </div>

    @if (tab() === 'todo' && month(); as m) {
      @if (!m.hasRun) { <p class="notice is-warning">Tháng {{ my(m.period) }} chưa chốt lương. Danh sách dưới đây tính thử theo nhân viên và bảng công hiện tại.</p> }
      @if (!m.started && drafts().length) {
        <p class="notice">Chưa ghi nhận ai tham gia bảo hiểm trong phần mềm. Người đã đóng từ trước thì đánh dấu rồi bấm “Ghi nhận đã tham gia từ trước”; chỉ lập danh sách báo cho người thật sự mới.</p>
      }

      <section class="section-block" aria-labelledby="bh-todo">
        <h2 id="bh-todo" class="form-section-title">Cần báo tháng {{ my(m.period) }}</h2>
        @if (drafts().length) {
          <div class="rp-surface rp-grid">
            <table class="line-table book-table">
              <thead><tr>
                <th scope="col" class="check-col"><input type="checkbox" aria-label="Chọn tất cả" [checked]="allOn()" (change)="pickAll($any($event.target).checked)" /></th>
                <th scope="col">Nhân viên</th><th scope="col">Loại</th><th scope="col" class="r">Lương đang báo</th><th scope="col" class="r">Lương đóng</th><th scope="col">Từ tháng</th><th scope="col">Đến tháng</th><th scope="col">Ngày hiệu lực</th><th scope="col">Ghi chú</th>
              </tr></thead>
              <tbody>
                @for (d of drafts(); track d.employeeId; let i = $index) {
                  <tr>
                    <td class="check-col"><input type="checkbox" [attr.aria-label]="'Chọn ' + d.name" [checked]="d.picked" (change)="patch(i, { picked: $any($event.target).checked })" /></td>
                    <td class="bh-name">{{ d.name }} <span class="code">{{ d.code }}</span>
                      @if (d.missing.length) { <small class="text-warning">Hồ sơ thiếu {{ d.missing.join(', ') }}</small> }</td>
                    <td class="bh-kind"><select [attr.aria-label]="'Loại thay đổi của ' + d.name" [ngModel]="d.kind" (ngModelChange)="patch(i, { kind: $event })">@for (k of choices(d); track k) { <option [value]="k">{{ label[k] }}</option> }</select></td>
                    <td class="r num">{{ d.previousSalary ? money(d.previousSalary) : '—' }}</td>
                    <td class="r">@if (down(d.kind)) { <span class="num">—</span> } @else { <input type="text" appMoney class="num bh-money" [attr.aria-label]="'Lương đóng bảo hiểm của ' + d.name" [ngModel]="d.salary" (ngModelChange)="patch(i, { salary: $event })" /> }</td>
                    <td class="bh-month"><app-month-picker [ariaLabel]="'Từ tháng, ' + d.name" [value]="d.fromMonth" (valueChange)="patch(i, { fromMonth: $event })" />
                      @if (d.fromMonth < m.period) { <small class="text-warning">Báo muộn</small> }</td>
                    <td class="bh-month">
                      @if (leave(d.kind)) {
                        @if (d.toMonth) { <app-month-picker [ariaLabel]="'Đến tháng, ' + d.name" [value]="d.toMonth" (valueChange)="patch(i, { toMonth: $event })" /> }
                        @else { <button type="button" class="btn row-act-btn" (click)="patch(i, { toMonth: d.fromMonth })">Đặt tháng<span class="visually-hidden"> kết thúc của {{ d.name }}</span></button> }
                      } @else { — }
                    </td>
                    <td><input appDate class="bh-date" [attr.aria-label]="'Ngày quyết định, hợp đồng có hiệu lực của ' + d.name" [ngModel]="d.effectiveDate" (ngModelChange)="patch(i, { effectiveDate: $event })" /></td>
                    <td><input type="text" class="bh-note" maxlength="300" [attr.aria-label]="'Ghi chú của ' + d.name" [placeholder]="down(d.kind) ? 'Ngày nghỉ, thời gian nghỉ' : ''" [ngModel]="d.note" (ngModelChange)="patch(i, { note: $event })" /></td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          @if (sick()) { <p class="hint">Bảng công dùng chung ký hiệu ốm cho cả thai sản. Người nghỉ thai sản thì đổi cột Loại.</p> }
          <p class="hint">Ngày hiệu lực là ngày ghi trên hợp đồng, quyết định tăng lương hoặc quyết định nghỉ (cột 13 của mẫu).</p>
          <div class="toolbar bh-acts">
            <button type="button" class="btn btn-primary" [disabled]="!picked().length" (click)="declare()"><app-nav-icon name="check" />Lập danh sách báo ({{ picked().length }})</button>
            @if (!m.started || picked().length) { <button type="button" class="btn" [disabled]="!opening()" (click)="recordOpening()">Ghi nhận đã tham gia từ trước</button> }
          </div>
        } @else {
          <div class="card empty-state"><h3>Không có gì cần báo</h3><p>{{ m.started ? 'Người tham gia và mức đóng đã báo khớp với bảng lương tháng ' + my(m.period) + '.' : 'Tháng này không có ai đóng bảo hiểm.' }} Thêm người hoặc đổi lương ở <a class="code-link" routerLink="/ke-toan/nhan-vien">Nhân viên</a>.</p></div>
        }
      </section>

      <section class="section-block" aria-labelledby="bh-sum">
        <h2 id="bh-sum" class="form-section-title">Số phải đóng tháng {{ my(m.period) }}</h2>
        <div class="rp-surface rp-grid">
          <table class="book-table">
            <thead><tr><th scope="col">Theo</th><th scope="col" class="r">Số người</th><th scope="col" class="r">Quỹ lương đóng</th><th scope="col" class="r">BHXH</th><th scope="col" class="r">BHYT</th><th scope="col" class="r">BHTN</th><th scope="col" class="r">Cộng</th></tr></thead>
            <tbody>
              @for (r of totals(); track r.label) {
                <tr><td>{{ r.label }}</td><td class="r num">{{ r.t.people }}</td><td class="r num">{{ money(r.t.fund) }}</td><td class="r num">{{ money(r.t.bhxh) }}</td><td class="r num">{{ money(r.t.bhyt) }}</td><td class="r num">{{ money(r.t.bhtn) }}</td><td class="r num"><b>{{ money(r.t.total) }}</b></td></tr>
              }
            </tbody>
          </table>
        </div>
        <p class="hint">Gồm phần người lao động và phần doanh nghiệp, chưa có kinh phí công đoàn. Dòng “đã báo” là số để so với thông báo đóng hằng tháng của cơ quan BHXH, trừ các khoản truy thu và lãi chậm đóng.</p>
      </section>

      @if (m.participants.length) {
        <section class="section-block" aria-labelledby="bh-in">
          <h2 id="bh-in" class="form-section-title">Đang tham gia ({{ m.participants.length }} người)</h2>
          <div class="rp-surface rp-grid">
            <table class="book-table">
              <thead><tr><th scope="col">Mã</th><th scope="col">Họ tên</th><th scope="col">Mã số BHXH</th><th scope="col">Chức danh</th><th scope="col" class="r">Lương đóng đã báo</th><th scope="col">Áp dụng từ</th></tr></thead>
              <tbody>@for (p of m.participants; track p.employeeId) { <tr><td class="code">{{ p.code }}</td><td>{{ p.name }}</td><td class="num">{{ p.socialNo || '—' }}</td><td>{{ p.jobTitle || '—' }}</td><td class="r num">{{ money(p.salary) }}</td><td class="num">{{ my(p.since) }}</td></tr> }</tbody>
            </table>
          </div>
        </section>
      }
    }

    @if (tab() === 'done') {
      @for (d of declarations(); track d.id) {
        <section class="section-block" [attr.aria-label]="heading(d)">
          <div class="bh-head">
            <h2 class="form-section-title">{{ heading(d) }}</h2>
            <div class="toolbar">
              @if (!d.isOpening) {
                <button type="button" class="btn" (click)="print(d)"><app-nav-icon name="printer" />In D02-LT</button>
                <button type="button" class="btn" (click)="exportExcel(d)"><app-nav-icon name="download" />Xuất Excel</button>
              }
              <button type="button" class="btn" (click)="remove(d)"><app-nav-icon name="trash" />Xoá</button>
            </div>
          </div>
          <p class="hint">Lập ngày {{ day(d.date) }}, {{ d.createdBy }}{{ d.no ? ', số ' + d.no : '' }}{{ d.note ? '. ' + d.note : '' }}</p>
          @if (!d.isOpening && missing(d); as text) { <p class="notice is-warning"><span>Hồ sơ còn thiếu: {{ text }}. Bổ sung ở <a class="code-link" routerLink="/ke-toan/nhan-vien">Nhân viên</a> trước khi nộp.</span></p> }
          <div class="rp-surface rp-grid">
            <table class="book-table">
              <thead><tr><th scope="col">Nhân viên</th><th scope="col">Loại</th><th scope="col" class="r">Lương trước</th><th scope="col" class="r">Lương đóng</th><th scope="col">Từ tháng</th><th scope="col">Đến tháng</th><th scope="col">Ghi chú</th></tr></thead>
              <tbody>@for (l of d.lines; track l.employeeId) { <tr><td>{{ l.name }} <span class="code">{{ l.code }}</span></td><td>{{ d.isOpening ? 'Đã tham gia' : label[l.kind] }}</td><td class="r num">{{ l.previousSalary ? money(l.previousSalary) : '—' }}</td><td class="r num">{{ money(l.salary) }}</td><td class="num">{{ my(l.fromMonth) }}</td><td class="num">{{ l.toMonth ? my(l.toMonth) : '—' }}</td><td>{{ l.note }}</td></tr> }</tbody>
            </table>
          </div>
        </section>
      } @empty { <div class="card empty-state"><h3>Chưa có lần báo nào</h3><p>Lập danh sách ở thẻ Cần báo.</p></div> }
    }
   </div>

   @if (printing(); as d) {
     <app-book-print formNo="D02-LT" [formNote]="note" [title]="title" [date]="d.date" [sub]="d.no ? 'Số: ' + d.no : ''" [dense]="true" [bookNote]="false" [columns]="columns" [rows]="rows(d)" [signers]="signers">
       <dl bookMeta class="pd-meta">@for (x of unitLines(); track x[0]) { <div><dt>{{ x[0] }}</dt><dd>{{ x[1] }}</dd></div> }</dl>
     </app-book-print>
   }
  `,
  styles: `
    td.check-col > input[type='checkbox'], th input[type='checkbox'] { width: auto; min-width: 0; min-height: 0; }
    .bh-name { min-width: 11rem; }
    .bh-name small, .bh-month small { display: block; }
    .bh-month { min-width: 15.5rem; }
    .bh-kind select { width: 12.5rem; }
    .bh-money { width: 8.5rem; text-align: right; }
    .bh-date { min-width: 8.5rem; }
    .bh-note { min-width: 11rem; }
    .bh-acts { margin-top: var(--space-sm); }
    .bh-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-sm); }
    .bh-head .form-section-title { margin: 0; }
  `,
})
export class AccountingInsuranceComponent {
  private readonly svc = inject(AccountingService);
  private readonly data = inject(DataStore);
  private readonly toast = inject(ToastService);
  private readonly dialogs = inject(ConfirmService);
  private readonly printer = inject(PrintService);
  readonly today = isoDay(new Date());
  readonly tab = signal<'todo' | 'done'>('todo');
  readonly period = signal(this.today.slice(0, 7));
  readonly month = signal<InsuranceMonth | null>(null);
  readonly drafts = signal<Draft[]>([]);
  readonly declarations = signal<InsuranceDeclaration[]>([]);
  readonly printing = signal<InsuranceDeclaration | null>(null);

  readonly label = CHANGE_LABEL;
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly my = (p: string) => p.split('-').reverse().join('/');
  readonly down = (k: InsuranceChange) => DOWN.includes(k);
  readonly leave = (k: InsuranceChange) => LEAVE.includes(k);
  readonly columns = D02_COLUMNS;
  readonly rows = d02Rows;
  readonly note = D02_NOTE;
  readonly title = D02_TITLE;
  readonly signers = [{ role: 'Đơn vị lập danh sách', hint: '(Ký, ghi rõ họ tên, đóng dấu)' }];

  readonly picked = computed(() => this.drafts().filter((d) => d.picked));
  readonly allOn = computed(() => this.drafts().every((d) => d.picked));
  readonly sick = computed(() => this.drafts().some((d) => d.kind === 'GIAM_OM_DAU'));
  /** Chỉ người chưa từng báo mới ghi nhận là đã tham gia từ trước được. */
  readonly opening = computed(() => this.picked().length > 0 && this.picked().every((d) => d.kind === 'TANG_MOI'));
  readonly totals = computed<{ label: string; t: InsuranceTotals }[]>(() => { const m = this.month(); return m ? [{ label: 'Đã báo cơ quan BHXH', t: m.declared }, { label: m.hasRun ? 'Bảng lương đã chốt' : 'Bảng lương tính thử', t: m.payroll }] : []; });

  constructor() {
    void this.load();
    void this.loadDeclarations();
  }

  setPeriod(p: string) { this.period.set(p); void this.load(); }

  private async load() {
    const p = this.period();
    try {
      const m = await this.svc.insuranceMonth(p);
      if (p !== this.period()) return;
      this.month.set(m);
      this.drafts.set(m.suggestions.map((s) => ({ ...s, picked: true, toMonth: '', effectiveDate: s.kind === 'TANG_MOI' ? (s.contractDate ?? '') : '', note: '' })));
    } catch (e) { this.month.set(null); this.toast.error(errorText(e)); }
  }

  private async loadDeclarations() {
    try { this.declarations.set(await this.svc.insuranceDeclarations()); } catch (e) { this.toast.error(errorText(e)); }
  }

  choices(d: Draft): InsuranceChange[] {
    return UP.includes(d.kind) ? UP : CHANGE.includes(d.kind) ? CHANGE : DOWN;
  }
  patch(i: number, p: Partial<Draft>) { this.drafts.update((l) => l.map((d, k) => (k === i ? { ...d, ...p } : d))); }
  pickAll(picked: boolean) { this.drafts.update((l) => l.map((d) => ({ ...d, picked }))); }

  private lines() {
    return this.picked().map((d) => ({
      employeeId: d.employeeId, kind: d.kind, salary: Number(d.salary) || 0, fromMonth: d.fromMonth, toMonth: (this.leave(d.kind) && d.toMonth) || undefined, effectiveDate: d.effectiveDate || undefined, note: d.note.trim() || undefined,
    }));
  }

  async declare() {
    const period = this.period(), lines = this.lines();
    const done = await this.dialogs.form({
      title: `Lập danh sách báo tháng ${this.my(period)}?`, message: `${lines.length} người. Lập xong thì in hoặc xuất Excel ở thẻ Đã báo để nộp; phần mềm không tự gửi cho cơ quan BHXH.`, confirmLabel: 'Lập danh sách', cancelLabel: 'Để sau', tone: 'primary',
      fields: [
        { key: 'date', label: 'Ngày lập', type: 'date', required: true, value: this.today },
        { key: 'no', label: 'Số văn bản hoặc mã hồ sơ', maxLength: 60 },
        { key: 'note', label: 'Ghi chú', maxLength: 300 },
      ],
      run: (v) => this.svc.addInsuranceDeclaration({ period, lines, date: v['date'], no: v['no'], note: v['note'] }),
    });
    if (!done) return;
    this.toast.success(`Đã lập danh sách báo tháng ${this.my(period)}.`);
    await Promise.all([this.load(), this.loadDeclarations()]);
    this.tab.set('done');
  }

  async recordOpening() {
    const period = this.period(), lines = this.lines();
    const ok = await this.dialogs.ask({ title: `Ghi nhận ${lines.length} người đã tham gia từ trước?`, message: 'Những người này không đưa vào danh sách báo tăng. Từ đây phần mềm chỉ nhắc khi có thay đổi.', confirmLabel: 'Ghi nhận', tone: 'primary' });
    if (!ok) return;
    try {
      await this.svc.addInsuranceDeclaration({ period, lines, isOpening: true });
      this.toast.success(`Đã ghi nhận ${lines.length} người đang tham gia bảo hiểm.`);
      await Promise.all([this.load(), this.loadDeclarations()]);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  heading(d: InsuranceDeclaration): string {
    return d.isOpening ? `Đã tham gia từ trước, ${d.lines.length} người` : `Tháng ${this.my(d.period)}, ${d.lines.length} người`;
  }
  missing(d: InsuranceDeclaration): string {
    return d.lines.filter((l) => l.missing.length).map((l) => `${l.name} (${l.missing.join(', ')})`).join('; ');
  }

  async remove(d: InsuranceDeclaration) {
    const ok = await this.dialogs.ask({ title: `Xoá lần báo “${this.heading(d)}”?`, message: 'Chỉ xoá trong phần mềm. Hồ sơ đã nộp cho cơ quan BHXH không đổi. Những người này sẽ hiện lại ở thẻ Cần báo.', confirmLabel: 'Xoá', tone: 'danger' });
    if (!ok) return;
    try { await this.svc.removeInsuranceDeclaration(d.id); await Promise.all([this.load(), this.loadDeclarations()]); } catch (e) { this.toast.error(errorText(e)); }
  }

  async print(d: InsuranceDeclaration) {
    await this.printer.print('insurance-d02', 'A4', () => this.printing.set(d), () => this.printing.set(null));
  }

  async exportExcel(d: InsuranceDeclaration) {
    try {
      await downloadWorkbook(exportFileName(`D02-LT ${d.period}`), [{
        name: 'D02-LT',
        columns: D02_COLUMNS.map((c) => ({ header: `(${c.mark}) ${c.head}`, width: c.wide ? 28 : 18, ...(c.num ? { numFmt: '#,##0' } : {}) })),
        rows: d.lines.map(d02Cells),
        notes: { title: D02_TITLE, lines: ['Cột theo mẫu D02-LT kèm Quyết định 366/QĐ-BHXH ngày 29/4/2026.', 'Phần mềm nộp hồ sơ có mẫu nhập riêng thì chép từng cột sang; ô “Phương án” chọn theo phần mềm đó.', ...this.unitLines().map(([k, v]) => `${k}: ${v}`)] },
      }]);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  /** Phần A của mẫu: thông tin đơn vị. */
  unitLines(): [string, string][] {
    const u = this.month()?.unit ?? {}, c = this.data.companyInfo();
    return [
      ['Mã đơn vị', u.code], ['Tên đơn vị', c.name], ['Địa chỉ', c.address], ['Thư điện tử', c.email], ['Điện thoại', c.phone], ['Người đại diện', u.representative], ['Số định danh', u.representativeNo],
      ['Loại hình đơn vị', u.businessKind], ['Ngành nghề chính', u.industry], ['Phương thức đóng', u.payMethod], ['Đối tượng tham gia', u.subject], ['Đăng ký tại', u.office],
    ].map(([k, v]) => [k!, v || '………………']);
  }

  async editUnit() {
    const u = this.month()!.unit;
    const field = (key: keyof typeof u, label: string, maxLength: number, placeholder = ''): DialogField => ({ key, label, maxLength, placeholder, value: u[key] ?? '' });
    const done = await this.dialogs.form({
      title: 'Thông tin đơn vị với cơ quan BHXH', message: 'In ở phần đầu của D02-LT. Tên, địa chỉ, điện thoại lấy từ Thông tin doanh nghiệp.', confirmLabel: 'Lưu', cancelLabel: 'Huỷ', tone: 'primary',
      fields: [
        field('code', 'Mã đơn vị do cơ quan BHXH cấp', 40), field('office', 'Cơ quan BHXH quản lý', 200), field('representative', 'Người đại diện', 120), field('representativeNo', 'Số định danh của người đại diện', 20),
        field('businessKind', 'Loại hình đơn vị', 120, 'VD: Doanh nghiệp tư nhân'), field('industry', 'Ngành nghề chính', 200), field('payMethod', 'Phương thức đóng', 120, 'VD: Hằng tháng'), field('subject', 'Đối tượng tham gia', 200),
      ],
      run: (v) => this.svc.saveInsuranceUnit(v),
    });
    if (done) { this.toast.success('Đã lưu thông tin đơn vị.'); await this.load(); }
  }
}
