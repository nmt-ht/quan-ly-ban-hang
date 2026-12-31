/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { AssetYearRow, AssetYearBook, AssetCardView, AssetPlacesView } from '../../core/models/asset-book.models';
import { AccountingService } from '../../core/services/accounting.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { formatDay, isoDay } from '../../shared/period';
import { PrintService } from '../../shared/print/print.service';
import { assetBookSpec, placeBookSpec } from '../../shared/print/tt133/asset-books';
import { ASSET_BOOK_SIGNERS, AssetCardPrintComponent } from '../../shared/print/tt133/asset-card-print.component';
import { BookPrintComponent } from '../../shared/print/tt133/book-print.component';
import { BookSpec } from '../../shared/print/tt133/tt133-books';

/** /ke-toan/so-tai-san — sổ tài sản cố định một năm (S09-DNN), theo nơi sử dụng (S10-DNN), in thẻ từng tài sản (S11-DNN). */
@Component({
  selector: 'app-accounting-asset-book',
  standalone: true,
  imports: [AssetCardPrintComponent, BookPrintComponent, NavIconComponent, RouterLink],
  template: `
   <div class="screen-only">
    <div class="page-header">
      <div>
        <h1>Sổ tài sản cố định</h1>
        <p class="subtitle">Nguyên giá, khấu hao và ghi giảm trong năm. Đọc từ <a class="code-link" routerLink="/ke-toan/tai-san">Tài sản cố định</a> và <a class="code-link" routerLink="/ke-toan/cong-cu-dung-cu">Công cụ dụng cụ</a>.</p>
      </div>
      <div class="toolbar">
        <button type="button" class="btn" [disabled]="!ready()" (click)="printBook()"><app-nav-icon name="printer" />In {{ view() === 'assets' ? 'S09-DNN' : 'S10-DNN' }}</button>
        <button type="button" class="btn" [disabled]="!ready()" (click)="exportExcel()"><app-nav-icon name="download" />Xuất Excel</button>
      </div>
    </div>

    <div class="filters-bar">
      <div class="segmented" role="group" aria-label="Loại sổ">
        <button type="button" [attr.aria-pressed]="view() === 'assets'" (click)="show('assets')">Theo tài sản</button>
        <button type="button" [attr.aria-pressed]="view() === 'places'" (click)="show('places')">Theo nơi sử dụng</button>
      </div>
      <select aria-label="Năm" [value]="year()" (change)="setYear(+$any($event.target).value)">
        @for (y of years; track y) { <option [value]="y" [selected]="y === year()">Năm {{ y }}</option> }
      </select>
      @if (view() === 'places' && places()?.books?.length) {
        <select aria-label="Bộ phận" [value]="department()" (change)="department.set($any($event.target).value)">
          <option value="" [selected]="!department()">Tất cả bộ phận</option>
          @for (b of places()!.books; track b.department) { <option [value]="b.department" [selected]="b.department === department()">{{ b.department }}</option> }
        </select>
      }
    </div>

    @if (view() === 'assets' && book(); as d) {
      <dl class="list-totals">
        <div><dt>Nguyên giá đầu năm</dt><dd class="num">{{ money(d.opening.cost) }}</dd></div>
        <div><dt>Khấu hao trích trong năm</dt><dd class="num">{{ money(depreciation()) }}</dd></div>
        <div><dt>Nguyên giá đến {{ day(d.to) }}</dt><dd class="num">{{ money(d.closing.cost) }}</dd></div>
        <div><dt>Giá trị còn lại</dt><dd class="num">{{ money(d.closing.cost - d.closing.accumulated) }}</dd></div>
      </dl>
      @if (d.rows.length) {
        @for (l of d.ledger; track l.account) {
          <div class="notice" [class.is-warning]="l.difference !== 0" role="status">
            TK {{ l.account }}: theo sổ này {{ money(l.book) }}, theo sổ cái {{ money(l.ledger) }}{{ l.difference ? ', lệch ' + money(l.difference) + '. ' + hint(l.account) : '. Khớp.' }}
          </div>
        }
      }
      <div class="rp-surface rp-grid">
        <table class="book-table">
          <thead>
            <tr>
              <th rowspan="2" scope="col">Mã</th><th rowspan="2" scope="col">Tài sản</th><th rowspan="2" scope="col">Bộ phận</th><th rowspan="2" scope="col">Đưa vào dùng</th>
              <th colspan="3" scope="colgroup" class="c">Nguyên giá</th><th colspan="3" scope="colgroup" class="c">Hao mòn</th><th rowspan="2" scope="col" class="r">Còn lại</th><th rowspan="2" scope="col">Ghi giảm</th><th rowspan="2" scope="col"><span class="visually-hidden">Thẻ</span></th>
            </tr>
            <tr>
              <th scope="col" class="r">Đầu năm</th><th scope="col" class="r">Tăng, giảm</th><th scope="col" class="r">Cuối kỳ</th><th scope="col" class="r">Đầu năm</th><th scope="col" class="r">Trích trong năm</th><th scope="col" class="r">Cuối kỳ</th>
            </tr>
          </thead>
          <tbody>
            @for (r of d.rows; track r.id) {
              <tr>
                <td class="code">{{ r.code }}</td><td class="ab-name">{{ r.name }}</td><td>{{ r.department }}</td><td class="num">{{ day(r.usageStartDate) }}</td>
                @for (n of figures(r); track $index) { <td class="r num" [class.is-zero]="!n" [class.amt-neg]="n < 0">{{ n ? money(n) : '—' }}</td> }
                <td class="ab-name">{{ r.disposal ? day(r.disposal.date) + ': ' + r.disposal.reason : '' }}</td>
                <td><button type="button" class="btn row-act-btn" (click)="printCard(r)">In thẻ<span class="visually-hidden"> {{ r.name }}</span></button></td>
              </tr>
            } @empty { <tr><td class="book-none" colspan="13">Không có tài sản cố định nào trong năm {{ d.year }}.</td></tr> }
          </tbody>
          @if (d.rows.length) {
            <tfoot><tr><td colspan="4">TỔNG CỘNG</td>@for (n of totals(); track $index) { <td class="r num">{{ money(n) }}</td> }<td></td><td></td></tr></tfoot>
          }
        </table>
      </div>
      <p class="rp-notes">Số cuối kỳ của tài sản đã ghi giảm bằng 0. Bản in S09-DNN chừa trống nước sản xuất và chứng từ mua vì phần mềm không lưu hai mục này ở tài sản.</p>
    }

    @if (view() === 'places' && places(); as d) {
      @for (b of shownBooks(); track b.department) {
        <section class="section-block" [attr.aria-label]="b.department">
          <h2 class="form-section-title">{{ b.department }}</h2>
          <div class="rp-surface rp-grid">
            <table class="book-table">
              <thead><tr><th scope="col">Ngày</th><th scope="col">Chứng từ</th><th scope="col">Mã</th><th scope="col">Tên</th><th scope="col" class="r">SL tăng</th><th scope="col" class="r">Tiền tăng</th><th scope="col" class="r">SL giảm</th><th scope="col" class="r">Tiền giảm</th><th scope="col">Lý do</th></tr></thead>
              <tbody>
                @for (r of b.rows; track $index) {
                  <tr>
                    <td class="num">{{ r.kind === 'open' ? 'Đầu năm' : day(r.date) }}</td><td class="code">{{ r.docCode }}</td><td class="code">{{ r.code }}</td><td>{{ r.name }}</td>
                    <td class="r num">{{ r.kind !== 'out' && r.quantity ? r.quantity : '' }}</td><td class="r num">{{ r.kind !== 'out' ? money(r.amount) : '' }}</td>
                    <td class="r num">{{ r.kind === 'out' && r.quantity ? r.quantity : '' }}</td><td class="r num">{{ r.kind === 'out' ? money(r.amount) : '' }}</td><td>{{ r.reason }}</td>
                  </tr>
                }
              </tbody>
              <tfoot><tr><td colspan="4">Còn giữ đến {{ day(d.to) }}</td><td class="r num">{{ b.closingQuantity }}</td><td class="r num">{{ money(b.closingAmount) }}</td><td colspan="3"></td></tr></tfoot>
            </table>
          </div>
        </section>
      } @empty { <p class="notice" role="status">Không có tài sản hay công cụ nào trong năm {{ d.year }}.</p> }
      <p class="rp-notes">Gồm tài sản cố định và công cụ dụng cụ, tính theo nguyên giá. Khoản trả trước khai ở màn Công cụ dụng cụ (tiền thuê, bảo hiểm) cũng hiện ở đây.</p>
    }
   </div>

   @for (b of docs(); track $index; let last = $last) { <app-book-print [dense]="true" [pageBreak]="!last" [signers]="signers" [formNo]="b.formNo" [title]="b.title" [sub]="b.sub" [sub2]="b.sub2" [columns]="b.columns" [rows]="b.rows" /> }
   @if (card(); as c) { <app-asset-card-print [card]="c" [date]="today" /> }
  `,
  styles: `.ab-name { min-width: 11rem; }`,
})
export class AccountingAssetBookComponent {
  private readonly svc = inject(AccountingService);
  private readonly toast = inject(ToastService);
  private readonly printer = inject(PrintService);
  readonly today = isoDay(new Date());
  readonly years = Array.from({ length: 10 }, (_, i) => Number(this.today.slice(0, 4)) - i);
  readonly year = signal(this.years[0]);
  readonly view = signal<'assets' | 'places'>('assets');
  readonly book = signal<AssetYearBook | null>(null);
  readonly places = signal<AssetPlacesView | null>(null);
  readonly department = signal('');
  readonly docs = signal<BookSpec[]>([]);
  readonly card = signal<AssetCardView | null>(null);
  readonly money = formatVnd;
  readonly signers = ASSET_BOOK_SIGNERS;
  readonly day = formatDay;
  readonly ready = computed(() => (this.view() === 'assets' ? !!this.book()?.rows.length : this.shownBooks().length > 0));
  readonly shownBooks = computed(() => this.places()?.books.filter((b) => !this.department() || b.department === this.department()) ?? []);
  readonly depreciation = computed(() => this.book()?.rows.reduce((s, r) => s + r.depreciation, 0) ?? 0);
  readonly totals = computed(() => (this.book()?.rows ?? []).reduce((s, r) => this.figures(r).map((n, i) => n + (s[i] ?? 0)), [] as number[]));
  /** Lần tải mới nhất: kết quả về muộn của lần trước bị bỏ. */
  private run = 0;

  constructor() { void this.load(); }

  /** Nguyên giá đầu năm, tăng giảm, cuối kỳ; hao mòn đầu năm, trích trong năm, cuối kỳ; còn lại. */
  figures(r: AssetYearRow): number[] {
    const cost0 = r.isNew ? 0 : r.firstCost, wear0 = r.isNew ? 0 : r.firstAccumulated;
    const cost1 = r.disposal ? 0 : r.lastCost, wear1 = r.disposal ? 0 : r.lastAccumulated;
    return [cost0, cost1 - cost0, cost1, wear0, r.depreciation, wear1, cost1 - wear1];
  }

  /** Chỗ thường gây lệch của từng tài khoản. */
  hint(account: string): string {
    return account === '211' ? 'Kiểm tra số dư đầu kỳ của TK 211 và hoá đơn mua tài sản đã ghi vào TK 211 chưa.' : 'Kiểm tra số dư đầu kỳ của TK 214 và các tháng đã trích khấu hao.';
  }

  show(view: 'assets' | 'places') { this.view.set(view); void this.load(); }
  setYear(year: number) { this.year.set(year); void this.load(); }

  private async load() {
    const run = ++this.run, assets = this.view() === 'assets';
    try {
      const book = assets ? await this.svc.assetYearBook(this.year()) : null, places = assets ? null : await this.svc.assetPlaces(this.year());
      if (run !== this.run) return;
      this.book.set(book);
      this.places.set(places);
      if (!places?.books.some((b) => b.department === this.department())) this.department.set('');
    } catch (e) {
      if (run !== this.run) return;
      this.book.set(null);
      this.places.set(null);
      this.toast.error(errorText(e));
    }
  }

  async printBook() {
    const d = this.book(), p = this.places();
    const specs = d ? [assetBookSpec(d)] : p ? this.shownBooks().map((b) => placeBookSpec(p, b)) : [];
    await this.printer.print('tt133-asset-book', 'A4', () => this.docs.set(specs), () => this.docs.set([]));
  }

  async printCard(r: AssetYearRow) {
    try {
      const card = await this.svc.assetCard(r.id);
      await this.printer.print('tt133-asset-card', 'A4', () => this.card.set(card), () => this.card.set(null));
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async exportExcel() {
    const d = this.book(), p = this.places(), m = { width: 17, numFmt: '#,##0' };
    try {
      if (d) {
        await downloadWorkbook(exportFileName(`Sổ tài sản cố định ${d.year}`), [{
          name: 'S09-DNN',
          columns: [
            { header: 'Mã', width: 12 }, { header: 'Tài sản', width: 34 }, { header: 'Bộ phận', width: 18 }, { header: 'Đưa vào dùng', width: 14 }, { header: 'Tỷ lệ khấu hao năm (%)', width: 14 },
            ...['Nguyên giá đầu năm', 'Tăng, giảm', 'Nguyên giá cuối kỳ', 'Hao mòn đầu năm', 'Trích trong năm', 'Hao mòn cuối kỳ', 'Còn lại'].map((header) => ({ ...m, header })),
            { header: 'Ngày ghi giảm', width: 14 }, { header: 'Lý do giảm', width: 30 },
          ],
          rows: [...d.rows.map((r) => [r.code, r.name, r.department ?? '', formatDay(r.usageStartDate), r.rate, ...this.figures(r), r.disposal ? formatDay(r.disposal.date) : '', r.disposal?.reason ?? '']), ['', 'Tổng cộng', '', '', '', ...this.totals(), '', '']],
        }]);
      } else if (p) {
        await downloadWorkbook(exportFileName(`Tài sản theo nơi sử dụng ${p.year}`), [{
          name: 'S10-DNN',
          columns: [
            { header: 'Bộ phận', width: 20 }, { header: 'Ngày', width: 12 }, { header: 'Chứng từ', width: 14 }, { header: 'Mã', width: 12 }, { header: 'Tên', width: 34 },
            { header: 'SL tăng', width: 10 }, { ...m, header: 'Tiền tăng' }, { header: 'SL giảm', width: 10 }, { ...m, header: 'Tiền giảm' }, { header: 'Lý do', width: 40 },
          ],
          rows: this.shownBooks().flatMap((b) => b.rows.map((r) => {
            const out = r.kind === 'out';
            return [b.department, r.kind === 'open' ? 'Đầu năm' : formatDay(r.date), r.docCode, r.code, r.name, out ? '' : r.quantity, out ? '' : r.amount, out ? r.quantity : '', out ? r.amount : '', r.reason];
          })),
        }]);
      }
    } catch (e) { this.toast.error(errorText(e)); }
  }
}
