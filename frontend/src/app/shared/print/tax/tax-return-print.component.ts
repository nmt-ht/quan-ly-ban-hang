import { Component, input } from '@angular/core';
import { PrintDocumentComponent, PrintSigner } from '../print-document.component';
import { statementAmount } from '../tt133/statement-print.component';
import { TaxReturnLine } from './tax-return-line';

const RETURN_SIGNER: PrintSigner[] = [
  { role: 'NGƯỜI NỘP THUẾ hoặc ĐẠI DIỆN HỢP PHÁP CỦA NGƯỜI NỘP THUẾ', hint: '(Ký, ghi rõ họ tên, chức vụ và đóng dấu)' },
];

/**
 * Tờ khai thuế in theo mẫu: đầu trang mẫu số + căn cứ ban hành, kỳ tính thuế, bảng Chỉ tiêu | Mã số | Số tiền, khối ký của
 * người nộp thuế. Dùng cho 01/GTGT và 03/TNDN:
 *   <app-tax-return-print formNo="01/GTGT" formNote="(Ban hành …)" title="TỜ KHAI …" [lines]="…" [sub]="'Kỳ tính thuế: …'" [date]="today" />
 */
@Component({
  selector: 'app-tax-return-print',
  standalone: true,
  imports: [PrintDocumentComponent],
  template: `
    <app-print-document [formNo]="formNo()" [formNote]="formNote()" [title]="title()" [sub]="sub()" [date]="date()" [signers]="signers">
      @if (intro()) { <p class="pd-sub">{{ intro() }}</p> }
      <table class="pd-table pd-statement">
        <thead>
          <tr>
            <th scope="col">CHỈ TIÊU</th><th scope="col" class="nw">Mã số</th><th scope="col" class="nw">Số tiền</th>
          </tr>
        </thead>
        <tbody>
          @for (l of lines(); track $index) {
            @if (l.head) {
              <tr class="bold"><td colspan="3">{{ l.label }}</td></tr>
            } @else {
              <tr [class.bold]="l.bold">
                <td class="label-l1">{{ l.label }}</td>
                <td class="code-cell">{{ l.code }}</td>
                <td class="r">{{ l.percent ? (l.value ?? '') + (l.value === null || l.value === undefined ? '' : '%') : amount(l.value) }}</td>
              </tr>
            }
          }
        </tbody>
      </table>
      @if (note()) { <p class="pd-note">{{ note() }}</p> }
    </app-print-document>
  `,
})
export class TaxReturnPrintComponent {
  /** Mẫu số, ví dụ "01/GTGT". */
  readonly formNo = input.required<string>();
  /** Câu trích dẫn văn bản ban hành dưới mẫu số. */
  readonly formNote = input.required<string>();
  readonly title = input.required<string>();
  /** Dòng dưới tiêu đề: "Kỳ tính thuế: Tháng 01 năm 2026". */
  readonly sub = input.required<string>();
  /** ISO day lập tờ khai. */
  readonly date = input<string>();
  /** Dòng nhỏ dưới tiêu đề (phạm vi áp dụng, đơn vị tiền). */
  readonly intro = input<string>();
  /** Ghi chú cuối bảng: nguồn số liệu, việc kế toán phải tự đối chiếu. */
  readonly note = input<string>();
  readonly lines = input.required<TaxReturnLine[]>();
  readonly signers = RETURN_SIGNER;
  readonly amount = statementAmount;
}
