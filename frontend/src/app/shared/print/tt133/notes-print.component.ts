import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, input } from '@angular/core';
import { CostingMethod } from '../../../core/models/costing.models';
import { FinancialNotesView } from '../../../core/models/statements.models';
import { PrintDocumentComponent, PrintSigner } from '../print-document.component';
import { statementAmount } from './statement-print.component';

const REPORT_SIGNERS: PrintSigner[] = [
  { role: 'Người lập biểu' },
  { role: 'Kế toán trưởng' },
  { role: 'Người đại diện theo pháp luật', hint: '(Ký, họ tên, đóng dấu)' },
];

const COSTING: Record<CostingMethod, string> = {
  TUC_THOI: 'bình quân gia quyền sau mỗi lần nhập', CUOI_KY: 'bình quân gia quyền cuối kỳ', NHAP_TRUOC: 'nhập trước, xuất trước',
};

/** Chỗ để kế toán điền tay những gì phần mềm không biết. */
const BLANK = '…………………………………………………………';

/**
 * Bản thuyết minh báo cáo tài chính mẫu B09-DNN (TT133). Mục I–IV là lời văn: kỳ kế toán, chế độ kế toán và các chính sách
 * phần mềm đang áp dụng được điền sẵn, phần còn lại để chấm cho kế toán điền. Mục V, VI là các bảng số liệu lấy từ sổ cái.
 * Dùng: <app-notes-print [notes]="v" [sub]="'Năm 2026'" />
 */
@Component({
  selector: 'app-notes-print',
  standalone: true,
  imports: [PrintDocumentComponent, NgTemplateOutlet],
  template: `
    <app-print-document formNo="B09-DNN" title="BẢN THUYẾT MINH BÁO CÁO TÀI CHÍNH" [sub]="sub()" [signers]="signers">
      <h2 class="pd-h3">I. Đặc điểm hoạt động của doanh nghiệp</h2>
      <p class="nt-p">1. Hình thức sở hữu vốn: {{ blank }}</p>
      <p class="nt-p">2. Lĩnh vực kinh doanh: {{ blank }}</p>
      <p class="nt-p">3. Ngành nghề kinh doanh: {{ blank }}</p>
      <p class="nt-p">4. Chu kỳ sản xuất, kinh doanh thông thường: {{ blank }}</p>
      <p class="nt-p">5. Đặc điểm hoạt động của doanh nghiệp trong năm tài chính có ảnh hưởng đến Báo cáo tài chính: {{ blank }}</p>

      <h2 class="pd-h3">II. Kỳ kế toán, đơn vị tiền tệ sử dụng trong kế toán</h2>
      <p class="nt-p">1. Kỳ kế toán năm: bắt đầu từ ngày 01/01/{{ year() }} kết thúc vào ngày 31/12/{{ year() }}.</p>
      @if (startedThisYear()) { <p class="nt-p">Doanh nghiệp bắt đầu ghi sổ trên phần mềm từ ngày {{ dmy(notes().ledgerStartDate!) }}.</p> }
      <p class="nt-p">2. Đơn vị tiền tệ sử dụng trong kế toán: Đồng Việt Nam (VND).</p>

      <h2 class="pd-h3">III. Chuẩn mực và chế độ kế toán áp dụng</h2>
      <p class="nt-p">1. Chế độ kế toán áp dụng: Chế độ kế toán doanh nghiệp nhỏ và vừa ban hành theo Thông tư số 133/2016/TT-BTC ngày 26/8/2016 của Bộ Tài chính.</p>
      <p class="nt-p">2. Tuyên bố về việc tuân thủ Chuẩn mực kế toán và Chế độ kế toán: Báo cáo tài chính được lập và trình bày phù hợp với các Chuẩn mực kế toán Việt Nam và Chế độ kế toán doanh nghiệp nhỏ và vừa hiện hành.</p>

      <h2 class="pd-h3">IV. Các chính sách kế toán áp dụng</h2>
      <p class="nt-p">1. Nguyên tắc chuyển đổi ngoại tệ: các nghiệp vụ bằng ngoại tệ được quy đổi ra Đồng Việt Nam theo tỷ giá thực tế tại ngày phát sinh.</p>
      <p class="nt-p">2. Nguyên tắc ghi nhận tiền: tiền gồm tiền mặt, tiền gửi ngân hàng không kỳ hạn và tiền đang chuyển.</p>
      <p class="nt-p">3. Nguyên tắc ghi nhận các khoản phải thu, phải trả: theo dõi chi tiết theo từng khách hàng, nhà cung cấp và kỳ hạn thanh toán.</p>
      <p class="nt-p">4. Nguyên tắc ghi nhận hàng tồn kho: hàng tồn kho ghi nhận theo giá gốc; giá xuất kho tính theo phương pháp {{ costing[notes().costingMethod] }}; hạch toán theo phương pháp kê khai thường xuyên.</p>
      <p class="nt-p">5. Nguyên tắc ghi nhận và khấu hao tài sản cố định: tài sản cố định ghi nhận theo nguyên giá, khấu hao theo phương pháp đường thẳng theo số tháng sử dụng ước tính.</p>
      <p class="nt-p">6. Nguyên tắc ghi nhận chi phí trả trước: phân bổ dần vào chi phí sản xuất, kinh doanh theo số tháng phân bổ.</p>
      <p class="nt-p">7. Nguyên tắc ghi nhận doanh thu: doanh thu bán hàng ghi nhận khi hàng hóa đã giao cho người mua; doanh thu cung cấp dịch vụ ghi nhận khi dịch vụ đã hoàn thành.</p>
      <p class="nt-p">8. Nguyên tắc ghi nhận chi phí thuế thu nhập doanh nghiệp: chi phí thuế TNDN hiện hành xác định trên thu nhập chịu thuế và thuế suất thuế TNDN của năm hiện hành.</p>

      <h2 class="pd-h3">V. Thông tin bổ sung cho các khoản mục trình bày trong Báo cáo tình hình tài chính</h2>
      <p class="pd-sub">Đơn vị tính: đồng</p>
      @for (t of notes().balance; track t.no) { <ng-container *ngTemplateOutlet="tableTpl; context: { $implicit: t }" /> }

      <h2 class="pd-h3">VI. Thông tin bổ sung cho các khoản mục trình bày trong Báo cáo kết quả hoạt động kinh doanh</h2>
      <p class="pd-sub">Đơn vị tính: đồng</p>
      @for (t of notes().income; track t.no) { <ng-container *ngTemplateOutlet="tableTpl; context: { $implicit: t }" /> }

      <h2 class="pd-h3">VII. Những thông tin khác</h2>
      <p class="nt-p">{{ blank }}{{ blank }}</p>
      <p class="nt-p">{{ blank }}{{ blank }}</p>

      <p class="pd-note">Số liệu mục V, VI lấy từ sổ cái đến ngày {{ dmy(notes().date) }}; số trong ngoặc đơn (…) là số âm. Kế toán điền các mục để chấm và
        bổ sung thuyết minh cho khoản mục khác nếu có (đầu tư tài chính, vay, dự phòng…).</p>

      <ng-template #tableTpl let-t>
        <p class="nt-title">{{ t.no }}. {{ t.title }}</p>
        <table class="pd-table pd-statement">
          <thead>
            <tr>
              <th scope="col">Chỉ tiêu</th>
              @for (h of t.heads; track h) { <th scope="col" class="nw">{{ h }}</th> }
            </tr>
          </thead>
          <tbody>
            @for (r of t.rows; track r.label) {
              <tr [class.bold]="r.bold">
                <td class="label-l1">{{ r.label }}</td>
                @for (v of r.values; track $index) { <td class="r">{{ amount(v) }}</td> }
              </tr>
            }
          </tbody>
        </table>
      </ng-template>
    </app-print-document>
  `,
  styles: [`
    .nt-p { margin: 1mm 0; font-size: 10pt; line-height: 1.45; }
    .nt-title { margin: 3mm 0 1mm; font-size: 10pt; font-weight: 600; }
  `],
})
export class NotesPrintComponent {
  readonly notes = input.required<FinancialNotesView>();
  /** Dòng dưới tiêu đề: "Năm 2026". */
  readonly sub = input<string>();
  readonly signers = REPORT_SIGNERS;
  readonly costing = COSTING;
  readonly blank = BLANK;
  readonly amount = statementAmount;
  readonly year = computed(() => this.notes().yearStart.slice(0, 4));
  /** Năm đầu tiên ghi sổ trên phần mềm (bắt đầu giữa năm): nói rõ để người đọc hiểu số đầu năm. */
  readonly startedThisYear = computed(() => {
    const s = this.notes().ledgerStartDate;
    return !!s && s.slice(0, 4) === this.year() && s !== this.notes().yearStart;
  });
  dmy(iso: string): string {
    return iso.slice(0, 10).split('-').reverse().join('/');
  }
}
