import { Component, computed, input } from '@angular/core';
import { AssetCardView } from '../../../core/models/asset-book.models';
import { formatDay } from '../../period';
import { PrintDocumentComponent, PrintSigner } from '../print-document.component';
import { assetCardRows } from './asset-books';

/** Ba người ký trên S09-DNN, S10-DNN và S11-DNN. */
export const ASSET_BOOK_SIGNERS: PrintSigner[] = [{ role: 'Người lập biểu' }, { role: 'Kế toán trưởng' }, { role: 'Người đại diện theo pháp luật', hint: '(Ký, họ tên, đóng dấu)' }];

/** Thẻ tài sản cố định S11-DNN. Mục phần mềm không có số liệu (nước sản xuất, công suất, phụ tùng) để dòng chấm cho kế toán ghi tay. */
@Component({
  selector: 'app-asset-card-print',
  standalone: true,
  imports: [PrintDocumentComponent],
  template: `
    @let d = card();
    <app-print-document formNo="S11-DNN" title="THẺ TÀI SẢN CỐ ĐỊNH" [no]="d.code" [date]="date()" [signers]="signers">
      <p>Căn cứ vào Biên bản giao nhận TSCĐ số ……………… ngày …… tháng …… năm ………</p>
      <p>Tên, ký mã hiệu, quy cách (cấp hạng) TSCĐ: <strong>{{ d.name }}</strong> · Số hiệu TSCĐ: <strong>{{ d.code }}</strong></p>
      <p>Nước sản xuất (xây dựng): ……………………………… Năm sản xuất: ………………</p>
      <p>Bộ phận quản lý, sử dụng: {{ d.department || '………………………………' }} · Năm đưa vào sử dụng: {{ d.usageStartDate.slice(0, 4) }}</p>
      <p>Công suất (diện tích thiết kế): ………………………………</p>
      <p>Đình chỉ sử dụng TSCĐ ngày …… tháng …… năm ……… Lý do đình chỉ: ………………………………</p>
      <table class="pd-table pd-book">
        <thead>
          <tr><th scope="col" rowspan="2">Số hiệu chứng từ</th><th scope="colgroup" colspan="3">Nguyên giá tài sản cố định</th><th scope="colgroup" colspan="3">Giá trị hao mòn tài sản cố định</th></tr>
          <tr><th scope="col">Ngày, tháng, năm</th><th scope="col">Diễn giải</th><th scope="col">Nguyên giá</th><th scope="col">Năm</th><th scope="col">Giá trị hao mòn</th><th scope="col">Cộng dồn</th></tr>
        </thead>
        <tbody>
          @for (r of rows(); track $index) {
            <tr><td class="c">{{ r.code }}</td><td class="c">{{ r.date }}</td><td>{{ r.reason }}</td><td class="num-cell">{{ vnd(r.cost) }}</td><td class="c">{{ r.year }}</td><td class="num-cell">{{ vnd(r.amount) }}</td><td class="num-cell">{{ vnd(r.total) }}</td></tr>
          }
        </tbody>
      </table>
      <p><strong>Dụng cụ phụ tùng kèm theo</strong></p>
      <table class="pd-table pd-book">
        <thead><tr><th scope="col">Số TT</th><th scope="col">Tên, quy cách dụng cụ, phụ tùng</th><th scope="col">Đơn vị tính</th><th scope="col">Số lượng</th><th scope="col">Giá trị</th></tr></thead>
        <tbody>@for (i of [1, 2, 3]; track i) { <tr><td class="c">{{ i }}</td><td>&nbsp;</td><td></td><td></td><td></td></tr> }</tbody>
      </table>
      @if (d.disposal; as x) {
        <p>Ghi giảm TSCĐ chứng từ số: {{ x.code || '………………' }} ngày {{ day(x.date) }}. Lý do giảm: {{ x.reason }}</p>
      } @else {
        <p>Ghi giảm TSCĐ chứng từ số: ……………… ngày …… tháng …… năm ……… Lý do giảm: ………………………………</p>
      }
    </app-print-document>
  `,
})
export class AssetCardPrintComponent {
  readonly card = input.required<AssetCardView>();
  /** Ngày lập thẻ. */
  readonly date = input.required<string>();
  readonly signers = ASSET_BOOK_SIGNERS;
  readonly day = formatDay;
  readonly rows = computed(() => assetCardRows(this.card()));
  vnd(n: number | null): string { return n === null ? '' : Math.round(n).toLocaleString('vi-VN'); }
}
