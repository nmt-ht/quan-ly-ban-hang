import { Component, computed, input } from '@angular/core';
import { PrintDocumentComponent, PrintSigner } from '../print-document.component';

/** Cột của một sổ. `group` gộp các cột liền nhau cùng nhóm dưới một tiêu đề chung (Số phát sinh: Nợ | Có). */
export interface BookColumn {
  head: string;
  group?: string;
  /** Số liệu: căn phải, không xuống dòng. */
  num?: boolean;
  /** Căn giữa (ngày, số hiệu). */
  center?: boolean;
  /** Ký hiệu cột in trên mẫu (A, B, 1, 2 …); bỏ trống = chữ cái theo thứ tự. */
  mark?: string;
  /** Cột tên dài: giữ bề rộng tối thiểu. */
  wide?: boolean;
}

/** Một ô: chuỗi / số, hoặc ô gộp nhiều cột (nhãn "Số dư đầu kỳ" trải qua `span` cột). */
export type BookCell = string | number | null | { text: string | number | null; span: number };

export interface BookRow {
  cells: BookCell[];
  /** `open` = số dư đầu kỳ, `sum` = cộng phát sinh / số dư cuối kỳ: tô nền, chữ đậm. */
  kind?: 'open' | 'sum';
}

const BOOK_SIGNERS: PrintSigner[] = [
  { role: 'Người ghi sổ' },
  { role: 'Kế toán trưởng' },
  { role: 'Người đại diện theo pháp luật', hint: '(Ký, họ tên, đóng dấu)' },
];

export interface HeaderCell { text: string; colspan: number; rowspan: number }

/** Tiêu đề cột hai tầng: hàng trên cột đơn chiếm hai hàng, nhóm gộp theo chiều ngang; hàng dưới là tên từng cột của các nhóm (rỗng khi không có nhóm). */
export function bookHeader(columns: BookColumn[]): { top: HeaderCell[]; bottom: HeaderCell[] } {
  const one = (c: BookColumn, rowspan: number): HeaderCell => ({ text: c.head, colspan: 1, rowspan });
  const grouped = columns.filter((c) => c.group);
  if (!grouped.length) return { top: columns.map((c) => one(c, 1)), bottom: [] };
  const top: HeaderCell[] = [];
  for (let i = 0; i < columns.length; i++) {
    const g = columns[i].group;
    if (!g) { top.push(one(columns[i], 2)); continue; }
    let n = 1;
    while (i + n < columns.length && columns[i + n].group === g) n++;
    top.push({ text: g, colspan: n, rowspan: 1 });
    i += n - 1;
  }
  return { top, bottom: grouped.map((c) => one(c, 1)) };
}

/** Cột thật của ô thứ i trong một dòng (tính cả các ô gộp đứng trước). */
export const cellColumn = (r: BookRow, i: number): number => r.cells.slice(0, i).reduce<number>((n, c) => n + (typeof c === 'object' && c !== null ? c.span : 1), 0);

/**
 * Sổ kế toán theo mẫu TT133 (S03a-DNN, S03b-DNN, S04a-DNN, S05-DNN, S12-DNN, S19-DNN): đầu trang có mẫu số, tiêu đề cột hai tầng,
 * số liệu căn phải, dòng số dư và cộng phát sinh tô nền. Mỗi sổ chỉ khai cột và dòng (tt133-books.ts), giấy và khối ký dùng chung.
 */
@Component({
  selector: 'app-book-print',
  standalone: true,
  imports: [PrintDocumentComponent],
  template: `
    <app-print-document [formNo]="formNo()" [formNote]="formNote()" [date]="date()" [title]="title()" [sub]="sub()" [landscape]="landscape()" [pageBreak]="pageBreak()" [signers]="signers()">
      @if (sub2()) { <p class="pd-sub">{{ sub2() }}</p> }
      <ng-content select="[bookMeta]" />
      <table class="pd-table pd-book" [class.pd-dense]="dense()">
        <thead>
          <tr>
            @for (h of header().top; track $index) { <th scope="col" [attr.colspan]="h.colspan" [attr.rowspan]="h.rowspan">{{ h.text }}</th> }
          </tr>
          @if (header().bottom.length) {
            <tr>@for (h of header().bottom; track $index) { <th scope="col">{{ h.text }}</th> }</tr>
          }
          <tr class="c">@for (c of columns(); track $index) { <th scope="col" [class.wide]="c.wide">{{ c.mark ?? letter($index) }}</th> }</tr>
        </thead>
        <tbody>
          @for (r of rows(); track $index) {
            <tr [class.open]="r.kind === 'open'" [class.sum]="r.kind === 'sum'">
              @for (c of r.cells; track $index; let i = $index) {
                <td [attr.colspan]="span(c)" [class.num-cell]="numeric(r, i)" [class.c]="centered(r, i)">{{ text(c) }}</td>
              }
            </tr>
          }
        </tbody>
      </table>
      @if (bookNote()) { <p class="pd-note">Sổ này có … trang, đánh số từ trang 01 đến trang … · Ngày mở sổ: …</p> }
    </app-print-document>
  `,
})
export class BookPrintComponent {
  readonly formNo = input.required<string>();
  /** Văn bản ban hành mẫu sổ; mặc định Thông tư 133. */
  readonly formNote = input('(Ban hành theo Thông tư số 133/2016/TT-BTC ngày 26/8/2016 của Bộ Tài chính)');
  /** Ngày lập sổ in dưới tiêu đề. */
  readonly date = input<string>();
  readonly title = input.required<string>();
  readonly sub = input<string>();
  readonly sub2 = input<string>();
  readonly landscape = input(true);
  /** Sổ từ 13 cột: chữ nhỏ hơn để vừa khổ A4 ngang. */
  readonly dense = input(false);
  /** Dòng "Sổ này có … trang"; tờ khai không phải sổ thì tắt. */
  readonly bookNote = input(true);
  /** Còn sổ nữa in sau sổ này: sang trang mới. */
  readonly pageBreak = input(false);
  readonly columns = input.required<BookColumn[]>();
  readonly rows = input.required<BookRow[]>();
  readonly signers = input<PrintSigner[]>(BOOK_SIGNERS);

  readonly header = computed(() => bookHeader(this.columns()));

  letter(i: number): string {
    return 'ABCDEFGHIJKLMNOP'[i] ?? String(i + 1);
  }
  span(c: BookCell): number | null {
    return typeof c === 'object' && c !== null ? c.span : null;
  }
  text(c: BookCell): string {
    const v = typeof c === 'object' && c !== null ? c.text : c;
    if (v === null || v === undefined || v === '') return '';
    return typeof v === 'number' ? Math.round(v).toLocaleString('vi-VN') : v;
  }
  numeric(r: BookRow, i: number): boolean {
    return !!this.columns()[cellColumn(r, i)]?.num && this.span(r.cells[i]) === null;
  }
  centered(r: BookRow, i: number): boolean {
    return !!this.columns()[cellColumn(r, i)]?.center && this.span(r.cells[i]) === null;
  }
}
