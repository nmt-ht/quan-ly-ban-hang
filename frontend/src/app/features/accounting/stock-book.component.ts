/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { StockBookView, StockSummaryView } from '../../core/models/stock-book.models';
import { AccountingService } from '../../core/services/accounting.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { PeriodFilterComponent, PeriodValue } from '../../shared/period-filter/period-filter.component';
import { formatDay, presetRange } from '../../shared/period';
import { PrintService } from '../../shared/print/print.service';
import { BookPrintComponent } from '../../shared/print/tt133/book-print.component';
import { BookSpec, stockBookSpec, stockSummarySpec } from '../../shared/print/tt133/tt133-books';
import { SearchOption, SearchSelectComponent } from '../../shared/search-select/search-select.component';

/** /ke-toan/so-vat-tu — nhập, xuất, tồn theo số lượng và giá trị: tổng hợp mọi mặt hàng (đối chiếu TK 155/156) hoặc sổ của một mặt hàng. */
@Component({
  selector: 'app-accounting-stock-book',
  standalone: true,
  imports: [RouterLink, NavIconComponent, PeriodFilterComponent, SearchSelectComponent, BookPrintComponent],
  template: `
   <div class="screen-only">
    <div class="page-header">
      <div>
        <h1>Sổ chi tiết vật tư</h1>
        <p class="subtitle">Nhập, xuất, tồn theo số lượng và giá trị, tính bằng giá vốn đã chốt trên từng phiếu kho.</p>
      </div>
      <div class="toolbar">
        <button type="button" class="btn" [disabled]="!ready()" (click)="printBook()"><app-nav-icon name="printer" />In {{ productId() ? 'S06-DNN' : 'S07-DNN' }}</button>
        <button type="button" class="btn" [disabled]="!ready()" (click)="exportExcel()"><app-nav-icon name="download" />Xuất Excel</button>
      </div>
    </div>

    <div class="filters-bar">
      <app-search-select ariaLabel="Mặt hàng" [options]="products()" [(value)]="productId" emptyLabel="Tất cả mặt hàng" searchPlaceholder="Tìm theo mã hoặc tên hàng (không cần dấu)…" (valueChange)="load()" />
      <app-period-filter [value]="period()" (valueChange)="onPeriod($event)" />
    </div>

    @if (uncosted(); as n) { <div class="notice is-error" role="alert">Có {{ n }} dòng phiếu kho chưa chốt giá vốn (lập từ bản cũ), nên giá trị của các dòng đó đang tính bằng 0.</div> }

    @if (summary(); as d) {
      <dl class="list-totals">
        <div><dt>Tồn đầu kỳ</dt><dd class="num">{{ money(d.totals.openingValue) }}</dd></div>
        <div><dt>Nhập trong kỳ</dt><dd class="num">{{ money(d.totals.inValue) }}</dd></div>
        <div><dt>Xuất trong kỳ</dt><dd class="num">{{ money(d.totals.outValue) }}</dd></div>
        <div><dt>Tồn cuối kỳ</dt><dd class="num">{{ money(d.totals.closingValue) }}</dd></div>
      </dl>
      @for (l of d.ledger; track l.account) {
        @if (l.book || l.ledger) {
          <div class="notice" [class.is-error]="!l.matched" [attr.role]="l.matched ? 'status' : 'alert'">
            TK {{ l.account }}: tồn cuối kỳ theo sổ này {{ money(l.book) }}, theo sổ cái {{ money(l.ledger) }}{{ !l.matched ? ', lệch ' + money(l.difference) + '. Kiểm tra số dư đầu năm của TK này trước.' : l.difference ? '. Khớp (chênh ' + money(l.difference) + ' do làm tròn).' : '. Khớp.' }}
          </div>
        }
      }
      <div class="rp-surface rp-grid">
        <table class="book-table">
          <thead>
            <tr>
              <th rowspan="2" scope="col">Mã hàng</th><th rowspan="2" scope="col">Mặt hàng</th><th rowspan="2" scope="col">ĐVT</th><th rowspan="2" scope="col">TK</th>
              <th colspan="2" scope="colgroup" class="c">Tồn đầu kỳ</th><th colspan="2" scope="colgroup" class="c">Nhập</th><th colspan="2" scope="colgroup" class="c">Xuất</th><th colspan="2" scope="colgroup" class="c">Tồn cuối kỳ</th>
            </tr>
            <tr>
              @for (g of [0, 1, 2, 3]; track g) { <th scope="col" class="r">Số lượng</th><th scope="col" class="r">Giá trị</th> }
            </tr>
          </thead>
          <tbody>
            @for (r of d.rows; track r.productId) {
              <tr>
                <td class="code"><button type="button" class="link-btn" (click)="open(r.productId)">{{ r.code }}</button></td><td>{{ r.name }}</td><td>{{ r.unit }}</td><td class="code">{{ r.account }}</td>
                @for (c of [[r.openingQuantity, r.openingValue], [r.inQuantity, r.inValue], [r.outQuantity, r.outValue], [r.closingQuantity, r.closingValue]]; track $index) {
                  <td class="r num" [class.is-zero]="!c[0]" [class.amt-neg]="c[0] < 0">{{ c[0] ? qty(c[0]) : '—' }}</td>
                  <td class="r num" [class.is-zero]="!c[1]" [class.amt-neg]="c[1] < 0">{{ c[1] ? money(c[1]) : '—' }}</td>
                }
              </tr>
            } @empty { <tr><td class="book-none" colspan="12">Chưa có chứng từ kho đến cuối kỳ này.</td></tr> }
          </tbody>
          <tfoot>
            <tr>
              <td colspan="5">TỔNG CỘNG</td><td class="r num">{{ money(d.totals.openingValue) }}</td><td></td><td class="r num">{{ money(d.totals.inValue) }}</td>
              <td></td><td class="r num">{{ money(d.totals.outValue) }}</td><td></td><td class="r num">{{ money(d.totals.closingValue) }}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    }

    @if (book(); as d) {
      <dl class="list-totals">
        <div><dt>Tồn đầu kỳ</dt><dd class="num">{{ qty(d.sum.openingQuantity) }} {{ d.product.unit }} · {{ money(d.sum.openingValue) }}</dd></div>
        <div><dt>Nhập trong kỳ</dt><dd class="num">{{ qty(d.sum.inQuantity) }} · {{ money(d.sum.inValue) }}</dd></div>
        <div><dt>Xuất trong kỳ</dt><dd class="num">{{ qty(d.sum.outQuantity) }} · {{ money(d.sum.outValue) }}</dd></div>
        <div><dt>Tồn cuối kỳ</dt><dd class="num">{{ qty(d.sum.closingQuantity) }} {{ d.product.unit }} · {{ money(d.sum.closingValue) }}</dd></div>
      </dl>
      <div class="rp-surface rp-grid">
        <table class="book-table">
          <thead>
            <tr>
              <th rowspan="2" scope="col">Ngày</th><th rowspan="2" scope="col">Số chứng từ</th><th rowspan="2" scope="col">Diễn giải</th><th rowspan="2" scope="col">TK đối ứng</th><th rowspan="2" scope="col" class="r">Đơn giá</th>
              <th colspan="2" scope="colgroup" class="c">Nhập</th><th colspan="2" scope="colgroup" class="c">Xuất</th><th colspan="2" scope="colgroup" class="c">Tồn</th>
            </tr>
            <tr>@for (g of [0, 1, 2]; track g) { <th scope="col" class="r">Số lượng</th><th scope="col" class="r">Giá trị</th> }</tr>
          </thead>
          <tbody>
            <tr class="book-open"><td colspan="9">Tồn đầu kỳ</td><td class="r num">{{ qty(d.sum.openingQuantity) }}</td><td class="r num">{{ money(d.sum.openingValue) }}</td></tr>
            @for (r of d.rows; track $index) {
              <tr>
                <td class="num">{{ day(r.date) }}</td>
                <td class="code">@if (r.link) { <a class="code-link" [routerLink]="['/kho/phieu', r.link]">{{ r.code }}</a> } @else { {{ r.code }} }</td>
                <td>{{ r.description }}</td><td class="code">{{ r.counterAccount }}</td>
                <td class="r num" [class.is-zero]="r.unitCost === null">{{ r.unitCost === null ? '—' : money(r.unitCost) }}</td>
                @for (c of [[r.inQuantity, r.inValue], [r.outQuantity, r.outValue]]; track $index) {
                  <td class="r num" [class.is-zero]="!c[0]">{{ c[0] ? qty(c[0]) : '—' }}</td><td class="r num" [class.is-zero]="!c[1]">{{ c[1] ? money(c[1]) : '—' }}</td>
                }
                <td class="r num" [class.amt-neg]="r.balanceQuantity < 0">{{ qty(r.balanceQuantity) }}</td><td class="r num" [class.amt-neg]="r.balanceValue < 0">{{ money(r.balanceValue) }}</td>
              </tr>
            } @empty { <tr><td class="book-none" colspan="11">Không có chứng từ kho trong khoảng ngày này.</td></tr> }
          </tbody>
          <tfoot>
            <tr>
              <td colspan="5">Cộng</td><td class="r num">{{ qty(d.sum.inQuantity) }}</td><td class="r num">{{ money(d.sum.inValue) }}</td><td class="r num">{{ qty(d.sum.outQuantity) }}</td><td class="r num">{{ money(d.sum.outValue) }}</td>
              <td class="r num">{{ qty(d.sum.closingQuantity) }}</td><td class="r num">{{ money(d.sum.closingValue) }}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    }
    <p class="rp-notes">Cộng tất cả các kho, quy về ĐVT chính. Chuyển kho không đổi tổng tồn nên không có trong sổ; phiếu đã huỷ không tính.</p>
   </div>

   @if (doc(); as b) {
     <app-book-print [formNo]="b.formNo" [title]="b.title" [sub]="b.sub" [sub2]="b.sub2" [columns]="b.columns" [rows]="b.rows" />
   }
  `,
})
export class AccountingStockBookComponent {
  private readonly toast = inject(ToastService);
  private readonly svc = inject(AccountingService);
  private readonly store = inject(DataStore);
  private readonly printer = inject(PrintService);
  readonly productId = signal('');
  readonly period = signal<PeriodValue>({ preset: 'thisYear', range: presetRange('thisYear') });
  readonly summary = signal<StockSummaryView | null>(null);
  readonly book = signal<StockBookView | null>(null);
  readonly doc = signal<BookSpec | null>(null);
  readonly ready = computed(() => !!(this.summary() || this.book()));
  readonly uncosted = computed(() => this.summary()?.uncosted ?? this.book()?.uncosted ?? 0);
  readonly products = computed<SearchOption[]>(() => this.store.products().filter((p) => p.type !== 'DICH_VU').map((p) => ({ value: p.id, label: p.name, code: p.code })));
  readonly money = formatVnd;
  readonly day = formatDay;
  /** Lần tải mới nhất: kết quả về muộn của lần trước bị bỏ. */
  private run = 0;

  constructor() { this.load(); }

  qty(n: number): string { return n.toLocaleString('vi-VN', { maximumFractionDigits: 4 }); }

  open(id: string) {
    this.productId.set(id);
    this.load();
  }

  onPeriod(v: PeriodValue) {
    this.period.set(v);
    this.load();
  }

  async load() {
    const run = ++this.run;
    const { from, to } = this.period().range;
    const id = this.productId();
    const show = (summary: StockSummaryView | null, book: StockBookView | null) => {
      if (run !== this.run) return;
      this.summary.set(summary);
      this.book.set(book);
    };
    const bad = !from || !to ? 'Chọn kỳ có ngày bắt đầu và kết thúc.' : from.slice(0, 4) !== to.slice(0, 4) ? 'Chọn khoảng trong cùng một năm.' : '';
    if (bad) { show(null, null); this.toast.error(bad); return; }
    try {
      if (id) show(null, await this.svc.stockBook(id, from!, to!));
      else show(await this.svc.stockSummary(from!, to!), null);
    } catch (e) {
      show(null, null);
      this.toast.error(errorText(e));
    }
  }

  async printBook() {
    const s = this.summary(), b = this.book();
    const spec = b ? stockBookSpec(b) : s ? stockSummarySpec(s) : null;
    if (spec) await this.printer.print('tt133-stock-book', 'A4', () => this.doc.set(spec), () => this.doc.set(null));
  }

  async exportExcel() {
    const s = this.summary(), b = this.book();
    const m = { width: 16, numFmt: '#,##0' }, q = { width: 12, numFmt: '#,##0.####' };
    if (b) {
      await downloadWorkbook(exportFileName(`Sổ chi tiết vật tư ${b.product.code}`), [{
        name: b.product.code,
        columns: [
          { header: 'Ngày', width: 12 }, { header: 'Số chứng từ', width: 14 }, { header: 'Diễn giải', width: 44 }, { header: 'TK đối ứng', width: 11 }, { ...m, header: 'Đơn giá' },
          { ...q, header: 'SL nhập' }, { ...m, header: 'Giá trị nhập' }, { ...q, header: 'SL xuất' }, { ...m, header: 'Giá trị xuất' }, { ...q, header: 'SL tồn' }, { ...m, header: 'Giá trị tồn' },
        ],
        rows: [
          ['', '', 'Tồn đầu kỳ', '', '', '', '', '', '', b.sum.openingQuantity, b.sum.openingValue],
          ...b.rows.map((r) => [formatDay(r.date), r.code, r.description, r.counterAccount, r.unitCost ?? '', r.inQuantity, r.inValue, r.outQuantity, r.outValue, r.balanceQuantity, r.balanceValue]),
          ['', '', 'Cộng', '', '', b.sum.inQuantity, b.sum.inValue, b.sum.outQuantity, b.sum.outValue, b.sum.closingQuantity, b.sum.closingValue],
        ],
      }]);
    } else if (s) {
      await downloadWorkbook(exportFileName('Tổng hợp chi tiết vật tư'), [{
        name: 'S07-DNN',
        columns: [
          { header: 'Mã hàng', width: 14 }, { header: 'Mặt hàng', width: 40 }, { header: 'ĐVT', width: 8 }, { header: 'TK', width: 8 },
          { ...q, header: 'SL đầu kỳ' }, { ...m, header: 'Giá trị đầu kỳ' }, { ...q, header: 'SL nhập' }, { ...m, header: 'Giá trị nhập' },
          { ...q, header: 'SL xuất' }, { ...m, header: 'Giá trị xuất' }, { ...q, header: 'SL cuối kỳ' }, { ...m, header: 'Giá trị cuối kỳ' },
        ],
        rows: [
          ...s.rows.map((r) => [r.code, r.name, r.unit, r.account, r.openingQuantity, r.openingValue, r.inQuantity, r.inValue, r.outQuantity, r.outValue, r.closingQuantity, r.closingValue]),
          ['', 'TỔNG CỘNG', '', '', '', s.totals.openingValue, '', s.totals.inValue, '', s.totals.outValue, '', s.totals.closingValue],
        ],
      }]);
    }
  }
}
