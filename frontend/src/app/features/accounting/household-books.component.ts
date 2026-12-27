/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { HouseholdIncomeView, HouseholdMoneyView, HouseholdRevenueView, HouseholdSettingsView } from '../../core/models/household.models';
import { StockBookView, StockSummaryView } from '../../core/models/stock-book.models';
import { AccountingService } from '../../core/services/accounting.service';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { PeriodFilterComponent, PeriodValue } from '../../shared/period-filter/period-filter.component';
import { isoDay, presetRange } from '../../shared/period';
import { HOUSEHOLD_FORM_NOTE, HouseholdRow, HouseholdSpec, householdIncomeSpec, householdMoneySpec, householdRevenueSpec, householdSheet, householdSigner, householdStockSpec } from '../../shared/print/household/household-books';
import { PrintService } from '../../shared/print/print.service';
import { BookCell, BookPrintComponent, bookHeader, cellColumn } from '../../shared/print/tt133/book-print.component';
import { SearchOption, SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { HouseholdSetupDialogComponent } from './household-setup-dialog.component';
import { BAND_LABEL } from './household-text';

type Tab = 'revenue' | 'income' | 'stock' | 'money';
interface Books { settings: HouseholdSettingsView; revenue?: HouseholdRevenueView; income?: HouseholdIncomeView; money?: HouseholdMoneyView; stock?: StockBookView; stockList?: StockSummaryView }

/** /ke-toan/so-ho-kinh-doanh — các sổ của hộ kinh doanh theo Thông tư 152/2025, bày đúng mẫu, in và xuất Excel. */
@Component({
  selector: 'app-accounting-household-books',
  standalone: true,
  imports: [RouterLink, NavIconComponent, PeriodFilterComponent, SearchSelectComponent, BookPrintComponent, HouseholdSetupDialogComponent],
  template: `
   <div class="screen-only">
    <div class="page-header">
      <div>
        <h1>Sổ hộ kinh doanh</h1>
        <p class="subtitle">Các sổ theo Thông tư 152/2025/TT-BTC, lấy từ chứng từ đã có. Số thuế là số hỗ trợ, đối chiếu với thông báo của cơ quan thuế trước khi nộp.</p>
      </div>
      <div class="toolbar">
        <button type="button" class="btn" [disabled]="!books() || !canSetUp" [title]="canSetUp ? '' : 'Cần quyền quản lý tài khoản kế toán'" (click)="setUp()"><app-nav-icon name="pencil" />Thiết lập thuế năm {{ year() }}</button>
        <button type="button" class="btn" [disabled]="!spec()" (click)="printBook()"><app-nav-icon name="printer" />In sổ</button>
        <button type="button" class="btn" [disabled]="!spec()" (click)="exportExcel()"><app-nav-icon name="download" />Xuất Excel</button>
      </div>
    </div>

    <div class="detail-tabs" role="tablist" aria-label="Chọn sổ">
      @for (t of tabs; track t.key) { <button type="button" role="tab" [attr.aria-selected]="tab() === t.key" (click)="pick(t.key)">{{ t.label }}</button> }
    </div>

    <div class="filters-bar">
      @if (tab() === 'stock') {
        <app-search-select ariaLabel="Mặt hàng" [options]="products()" [(value)]="productId" emptyLabel="Chọn mặt hàng" searchPlaceholder="Tìm theo mã hoặc tên hàng (không cần dấu)…" (valueChange)="load()" />
      }
      <app-period-filter [value]="period()" (valueChange)="onPeriod($event)" />
      @if (tab() === 'income') { <button type="button" class="filter-toggle" [attr.aria-pressed]="detail()" (click)="detail.set(!detail())">Ghi từng chứng từ</button> }
    </div>

    @if (problem()) { <div class="notice is-error" role="alert"><span>{{ problem() }}</span></div> }
    @if (books(); as b) {
      @if (!b.settings.saved && (b.revenue || b.income)) {
        <div class="notice is-error" role="alert"><span>Năm {{ b.settings.year }} chưa lưu thiết lập thuế. Sổ đang tính tạm theo mức "{{ bandLabel[b.settings.setup.band] }}" với tỷ lệ điền sẵn.{{ canSetUp ? '' : ' Nhờ kế toán trưởng hoặc quản lý lưu thiết lập.' }}</span></div>
      }
      @for (w of warnings(); track w) { <div class="notice is-warning" role="status"><span>{{ w }}</span></div> }

      @if (b.revenue; as d) {
        <dl class="list-totals">
          <div><dt>Doanh thu trong kỳ</dt><dd class="num">{{ money(d.totals.revenue) }}</dd></div>
          <div><dt>Thuế GTGT phải nộp</dt><dd class="num">{{ money(d.totals.vat) }}</dd></div>
          @if (d.form === 'S2a-HKD') { <div><dt>Thuế TNCN phải nộp</dt><dd class="num">{{ money(d.totals.pitPayable) }}</dd></div> }
          <div><dt>Doanh thu từ đầu năm</dt><dd class="num">{{ money(d.yearToDate) }}</dd></div>
        </dl>
      }
      @if (b.income; as d) {
        <dl class="list-totals">
          <div><dt>Doanh thu</dt><dd class="num">{{ money(d.revenue) }}</dd></div>
          <div><dt>Chi phí hợp lý</dt><dd class="num">{{ money(d.expense) }}</dd></div>
          <div><dt>Chênh lệch</dt><dd class="num" [class.text-danger]="d.income < 0">{{ money(d.income) }}</dd></div>
          @if (d.taxed) {
            <div><dt>Thuế TNCN trong kỳ</dt><dd class="num">{{ money(d.payable) }}</dd></div>
            <div><dt>Thuế TNCN tính luỹ kế từ đầu năm</dt><dd class="num">{{ money(d.yearToDate.payable) }}</dd></div>
          }
        </dl>
      }

      @if (b.stockList; as d) {
        <div class="rp-surface rp-grid">
          <table class="book-table">
            <thead><tr><th scope="col">Mã hàng</th><th scope="col">Mặt hàng</th><th scope="col">ĐVT</th><th scope="col" class="r">Tồn đầu kỳ</th><th scope="col" class="r">Nhập</th><th scope="col" class="r">Xuất</th><th scope="col" class="r">Tồn cuối kỳ</th></tr></thead>
            <tbody>
              @for (r of d.rows; track r.productId) {
                <tr>
                  <td class="code"><button type="button" class="link-btn" (click)="openProduct(r.productId)">{{ r.code }}</button></td><td>{{ r.name }}</td><td>{{ r.unit }}</td>
                  @for (v of [r.openingValue, r.inValue, r.outValue, r.closingValue]; track $index) { <td class="r num" [class.is-zero]="!v" [class.amt-neg]="v < 0">{{ v ? money(v) : '—' }}</td> }
                </tr>
              } @empty { <tr><td class="book-none" colspan="7">Chưa có chứng từ kho đến cuối kỳ này.</td></tr> }
            </tbody>
          </table>
        </div>
        <p class="rp-notes">Mẫu S2d ghi riêng cho từng mặt hàng: bấm mã hàng để mở sổ của mặt hàng đó.</p>
      }

      @if (spec(); as s) {
        <div class="rp-surface rp-grid">
          <table class="book-table">
            <caption class="visually-hidden">{{ s.title }}, mẫu {{ s.formNo }}</caption>
            <thead>
              <tr>@for (h of header().top; track $index) { <th scope="col" [attr.colspan]="h.colspan" [attr.rowspan]="h.rowspan" [class.r]="isNum(h.text)" [class.c]="h.colspan > 1">{{ h.text }}</th> }</tr>
              @if (header().bottom.length) { <tr>@for (h of header().bottom; track $index) { <th scope="col" [class.r]="isNum(h.text)">{{ h.text }}</th> }</tr> }
            </thead>
            <tbody>
              @for (r of s.rows; track $index) {
                <tr [class.book-open]="r.kind === 'open'" [class.book-sum]="r.kind === 'sum'">
                  @for (c of r.cells; track $index; let i = $index) {
                    <td [attr.colspan]="spanOf(c)" [class.r]="numeric(r, i)" [class.num]="numeric(r, i)" [class.amt-neg]="negative(c)">
                      @if (i === 0 && r.link) { <a class="code-link" [routerLink]="r.link">{{ text(c) }}</a> } @else { {{ text(c) }} }
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </div>
        <p class="rp-notes">Mẫu {{ s.formNo }}. {{ notes[tab()] }}</p>
      }
    }
   </div>

   @if (doc(); as s) {
     <app-book-print [formNo]="s.formNo" [formNote]="formNote" [title]="s.title" [sub]="s.sub" [sub2]="s.sub2" [date]="today" [columns]="s.columns" [rows]="s.rows" [landscape]="s.columns.length > 6" [signers]="signers()" />
   }
   <app-household-setup-dialog />
  `,
})
export class AccountingHouseholdBooksComponent {
  private readonly svc = inject(AccountingService);
  private readonly toast = inject(ToastService);
  private readonly store = inject(DataStore);
  private readonly printer = inject(PrintService);
  private readonly dialog = viewChild.required(HouseholdSetupDialogComponent);
  readonly canSetUp = inject(AuthService).can('accounting.manage_account');
  readonly tabs: { key: Tab; label: string }[] = [
    { key: 'revenue', label: 'Doanh thu' }, { key: 'income', label: 'Doanh thu, chi phí' }, { key: 'stock', label: 'Vật liệu, hàng hoá' }, { key: 'money', label: 'Tiền' },
  ];
  readonly notes: Record<Tab, string> = {
    revenue: 'Số tiền là số khách phải trả sau chiết khấu, tính khi khách nhận hàng; trả hàng và giảm giá ghi số âm. Thuế của kỳ là thuế tính từ đầu năm đến cuối kỳ trừ phần các kỳ trước.',
    income: 'Chi phí lấy từ các tài khoản chi phí trên sổ cái. Thuế của kỳ tính riêng cho kỳ đó; cuối năm quyết toán theo số luỹ kế.',
    stock: 'Cộng tất cả các kho, quy về ĐVT chính. Chuyển kho không đổi tổng tồn nên không có trong sổ.',
    money: 'Lấy từ phiếu thu, phiếu chi chưa huỷ. Quỹ không có số dư và không phát sinh thì không in.',
  };
  readonly tab = signal<Tab>('revenue');
  readonly productId = signal('');
  readonly period = signal<PeriodValue>({ preset: 'thisQuarter', range: presetRange('thisQuarter') });
  readonly detail = signal(false);
  readonly books = signal<Books | null>(null);
  readonly problem = signal('');
  readonly doc = signal<HouseholdSpec | null>(null);
  readonly products = computed<SearchOption[]>(() => this.store.products().filter((p) => p.type !== 'DICH_VU').map((p) => ({ value: p.id, label: p.name, code: p.code })));
  readonly year = computed(() => (this.period().range.to ?? isoDay(new Date())).slice(0, 4));
  readonly spec = computed<HouseholdSpec | null>(() => {
    const b = this.books();
    return !b ? null : b.revenue ? householdRevenueSpec(b.revenue) : b.income ? householdIncomeSpec(b.income, this.detail()) : b.money ? householdMoneySpec(b.money) : b.stock ? householdStockSpec(b.stock) : null;
  });
  readonly header = computed(() => bookHeader(this.spec()?.columns ?? []));
  readonly signers = computed(() => householdSigner(this.books()!.settings.setup));
  readonly warnings = computed(() => {
    const b = this.books();
    const view = b?.revenue ?? b?.income ?? b?.money;
    return [
      ...(b?.income && !b.income.taxed ? ['Năm này hộ không tính thuế TNCN theo thu nhập, nên sổ chỉ để theo dõi lãi lỗ và không có dòng thuế phải nộp.'] : []),
      ...(view?.warnings ?? []),
      ...(view?.truncated ? ['Kỳ này quá nhiều chứng từ nên sổ chỉ liệt kê 5.000 dòng đầu; các số cộng vẫn đủ. Chọn kỳ ngắn hơn để in đủ dòng.'] : []),
      ...(this.tab() === 'stock' && b && b.settings.costingMethod !== 'CUOI_KY'
        ? ['Thông tư 152 tính đơn giá xuất kho bằng bình quân cả kỳ. Phần mềm đang dùng cách khác: đổi sang "Bình quân cuối kỳ" ở trang Tính giá xuất kho nếu kế toán yêu cầu.'] : []),
    ];
  });
  readonly bandLabel = BAND_LABEL;
  readonly formNote = HOUSEHOLD_FORM_NOTE;
  readonly today = isoDay(new Date());
  readonly money = formatVnd;
  /** Lần tải mới nhất: kết quả về muộn của lần trước bị bỏ. */
  private run = 0;

  constructor() { void this.load(); }

  isNum(head: string): boolean { return !!this.spec()?.columns.some((c) => c.head === head && c.num); }
  spanOf(c: BookCell): number | null { return typeof c === 'object' && c !== null ? c.span : null; }
  text(c: BookCell): string {
    const v = typeof c === 'object' && c !== null ? c.text : c;
    return typeof v === 'number' ? Math.round(v).toLocaleString('vi-VN') : (v ?? '');
  }
  numeric(r: HouseholdRow, i: number): boolean { return this.spanOf(r.cells[i]) === null && !!this.spec()?.columns[cellColumn(r, i)]?.num; }
  negative(c: BookCell): boolean { return typeof c === 'number' && c < 0; }

  pick(t: Tab): void {
    this.tab.set(t);
    void this.load();
  }

  openProduct(id: string): void {
    this.productId.set(id);
    void this.load();
  }

  onPeriod(v: PeriodValue): void {
    this.period.set(v);
    void this.load();
  }

  async load(): Promise<void> {
    const run = ++this.run;
    const { from, to } = this.period().range;
    const bad = !from || !to ? 'Chọn kỳ có ngày bắt đầu và kết thúc.' : from.slice(0, 4) !== to.slice(0, 4) ? 'Chọn khoảng trong cùng một năm.' : '';
    this.problem.set(bad);
    if (bad) { this.books.set(null); return; }
    const tab = this.tab(), id = this.productId();
    try {
      const [settings, part] = await Promise.all([
        this.svc.householdSettings(Number(to!.slice(0, 4))),
        tab === 'revenue' ? this.svc.householdRevenue(from!, to!).then((revenue) => ({ revenue }))
          : tab === 'income' ? this.svc.householdIncome(from!, to!).then((income) => ({ income }))
            : tab === 'money' ? this.svc.householdMoney(from!, to!).then((money) => ({ money }))
              : id ? this.svc.stockBook(id, from!, to!).then((stock) => ({ stock })) : this.svc.stockSummary(from!, to!).then((stockList) => ({ stockList })),
      ]);
      if (run === this.run) this.books.set({ settings, ...part });
    } catch (e) {
      if (run !== this.run) return;
      this.books.set(null);
      this.problem.set(errorText(e));
    }
  }

  async setUp(): Promise<void> {
    if (!(await this.dialog().open(this.books()!.settings))) return;
    this.toast.success(`Đã lưu thiết lập thuế năm ${this.year()}.`);
    await this.load();
  }

  async printBook(): Promise<void> {
    const s = this.spec();
    if (s) await this.printer.print('household-book', 'A4', () => this.doc.set(s), () => this.doc.set(null));
  }

  async exportExcel(): Promise<void> {
    const s = this.spec();
    if (s) await downloadWorkbook(exportFileName(`Sổ ${s.formNo}`), [householdSheet(s)]);
  }
}
