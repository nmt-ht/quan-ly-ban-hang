import { CitAssessmentRow } from '../../../core/models/cit.models';
import { TaxReturnLine } from './tax-return-line';

/** Số liệu quyết toán năm cần cho tờ khai: lấy từ lần tính "Quyết toán năm" còn hiệu lực. */
export type CitReturnSource = Pick<CitAssessmentRow, 'accountingProfit' | 'addbacks' | 'deductions' | 'lossUsed' | 'taxableIncome' | 'rate' | 'taxCumulative' | 'taxPrior'>;

/**
 * Các chỉ tiêu tờ khai quyết toán thuế TNDN mẫu 03/TNDN (Thông tư 89/2026/TT-BTC) từ lần quyết toán năm.
 * Điều chỉnh tăng vào [B4] (chi không được trừ), điều chỉnh giảm vào [C2] (thu nhập miễn thuế), lỗ chuyển vào [C3a];
 * số đã tạm nộp [E] lấy bằng thuế đã tạm tính 4 quý. App không theo dõi chuyển nhượng BĐS, ưu đãi, miễn giảm nên các dòng đó để 0.
 * Mã chỉ tiêu theo hướng dẫn công khai — đối chiếu mẫu hiện hành khi nộp.
 */
export function citReturnLines(a: CitReturnSource): TaxReturnLine[] {
  const a1 = a.accountingProfit;
  const b4 = a.addbacks;
  const b1 = b4;
  const b8 = 0;
  const b12 = a1 + b1 - b8;
  const b14 = 0;
  const b13 = b12 - b14;
  const c1 = b13;
  const c3a = a.lossUsed;
  const c4 = a.taxableIncome; // = max(0, C1 − C2 − C3), như lần quyết toán đã tính
  const c6 = c4;
  const standard = a.rate === 20;
  const c10 = a.taxCumulative; // = C7 × 20% + C9 × C9a
  const d = c10;
  const e = a.taxPrior;
  const g = d - e;
  const h = Math.round(d * 0.2);

  return [
    { label: 'A. KẾT QUẢ KINH DOANH GHI NHẬN THEO BÁO CÁO TÀI CHÍNH', head: true },
    { code: '[A1]', label: 'Tổng lợi nhuận kế toán trước thuế thu nhập doanh nghiệp', value: a1, bold: true },

    { label: 'B. XÁC ĐỊNH THU NHẬP CHỊU THUẾ THEO LUẬT THUẾ THU NHẬP DOANH NGHIỆP', head: true },
    { code: '[B1]', label: '1. Điều chỉnh tăng tổng lợi nhuận trước thuế TNDN ([B1] = [B2] + … + [B7])', value: b1 },
    { code: '[B2]', label: '1.1 Các khoản điều chỉnh tăng doanh thu', value: 0 },
    { code: '[B3]', label: '1.2 Chi phí của phần doanh thu điều chỉnh giảm', value: 0 },
    { code: '[B4]', label: '1.3 Các khoản chi không được trừ khi xác định thu nhập chịu thuế', value: b4 },
    { code: '[B5]', label: '1.4 Thuế thu nhập đã nộp cho phần thu nhập nhận được ở nước ngoài', value: 0 },
    { code: '[B6]', label: '1.5 Điều chỉnh tăng lợi nhuận do xác định giá thị trường đối với giao dịch liên kết', value: 0 },
    { code: '[B7]', label: '1.6 Các khoản điều chỉnh làm tăng lợi nhuận trước thuế khác', value: 0 },
    { code: '[B8]', label: '2. Điều chỉnh giảm tổng lợi nhuận trước thuế TNDN ([B8] = [B9] + [B10] + [B11])', value: b8 },
    { code: '[B9]', label: '2.1 Giảm trừ các khoản doanh thu đã tính thuế năm trước', value: 0 },
    { code: '[B10]', label: '2.2 Chi phí của phần doanh thu điều chỉnh tăng', value: 0 },
    { code: '[B11]', label: '2.3 Các khoản điều chỉnh làm giảm lợi nhuận trước thuế khác', value: 0 },
    { code: '[B12]', label: '3. Tổng thu nhập chịu thuế ([B12] = [A1] + [B1] − [B8])', value: b12, bold: true },
    { code: '[B13]', label: '3.1 Thu nhập chịu thuế từ hoạt động sản xuất kinh doanh ([B13] = [B12] − [B14])', value: b13 },
    { code: '[B14]', label: '3.2 Thu nhập chịu thuế từ hoạt động chuyển nhượng bất động sản', value: b14 },

    { label: 'C. XÁC ĐỊNH THUẾ TNDN PHẢI NỘP TỪ HOẠT ĐỘNG SẢN XUẤT KINH DOANH', head: true },
    { code: '[C1]', label: '1. Thu nhập chịu thuế ([C1] = [B13])', value: c1 },
    { code: '[C2]', label: '2. Thu nhập miễn thuế', value: a.deductions },
    { code: '[C3]', label: '3. Chuyển lỗ và bù trừ lãi, lỗ ([C3] = [C3a] + [C3b])', value: c3a },
    { code: '[C3a]', label: '3.1 Lỗ từ hoạt động sản xuất kinh doanh được chuyển trong kỳ', value: c3a },
    { code: '[C3b]', label: '3.2 Lỗ từ chuyển nhượng bất động sản được bù trừ với lãi của hoạt động sản xuất kinh doanh', value: 0 },
    { code: '[C4]', label: '4. Thu nhập tính thuế ([C4] = [C1] − [C2] − [C3])', value: c4, bold: true },
    { code: '[C5]', label: '5. Trích lập quỹ khoa học và công nghệ (nếu có)', value: 0 },
    { code: '[C6]', label: '6. Thu nhập tính thuế sau khi đã trích lập quỹ KH&CN ([C6] = [C4] − [C5] = [C7] + [C8] + [C9])', value: c6 },
    { code: '[C7]', label: '6.1 Thu nhập tính thuế tính theo thuế suất 20%', value: standard ? c6 : 0 },
    { code: '[C8]', label: '6.2 Thu nhập tính thuế tính theo thuế suất ưu đãi', value: 0 },
    { code: '[C9]', label: '6.3 Thu nhập tính thuế tính theo thuế suất không ưu đãi khác', value: standard ? 0 : c6 },
    { code: '[C9a]', label: '6.4 Thuế suất không ưu đãi khác (%)', value: standard ? null : a.rate, percent: true },
    { code: '[C10]', label: '7. Thuế TNDN từ hoạt động sản xuất kinh doanh tính theo thuế suất không ưu đãi', value: c10 },
    { code: '[C11]', label: '8. Thuế TNDN chênh lệch do áp dụng mức thuế suất ưu đãi', value: 0 },
    { code: '[C12]', label: '9. Thuế TNDN được miễn, giảm trong kỳ', value: 0 },
    { code: '[C13]', label: '9.1 Số thuế TNDN được miễn, giảm theo Hiệp định', value: 0 },
    { code: '[C14]', label: '9.2 Số thuế được miễn, giảm không theo Luật Thuế TNDN', value: 0 },
    { code: '[C15]', label: '10. Số thuế thu nhập đã nộp ở nước ngoài được trừ trong kỳ tính thuế', value: 0 },
    { code: '[C16]', label: '11. Thuế TNDN của hoạt động sản xuất kinh doanh ([C16] = [C10] − [C11] − [C12] − [C15])', value: c10, bold: true },

    { label: 'D. TỔNG SỐ THUẾ TNDN PHẢI NỘP', head: true },
    { code: '[D]', label: 'Tổng số thuế TNDN phải nộp ([D] = [D1] + [D2] + [D3])', value: d, bold: true },
    { code: '[D1]', label: '1. Thuế TNDN của hoạt động sản xuất kinh doanh ([D1] = [C16])', value: d },
    { code: '[D2]', label: '2. Thuế TNDN từ hoạt động chuyển nhượng bất động sản', value: 0 },
    { code: '[D3]', label: '3. Thuế TNDN phải nộp khác (nếu có)', value: 0 },

    { label: 'E. SỐ THUẾ TNDN ĐÃ TẠM NỘP TRONG NĂM', head: true },
    { code: '[E]', label: 'Số thuế TNDN đã tạm nộp trong năm ([E] = [E1] + [E2] + [E3])', value: e, bold: true },
    { code: '[E1]', label: '1. Thuế TNDN của hoạt động sản xuất kinh doanh', value: e },
    { code: '[E2]', label: '2. Thuế TNDN từ hoạt động chuyển nhượng bất động sản', value: 0 },
    { code: '[E3]', label: '3. Thuế TNDN phải nộp khác', value: 0 },

    { label: 'G. TỔNG SỐ THUẾ TNDN CÒN PHẢI NỘP', head: true },
    { code: '[G]', label: 'Tổng số thuế TNDN còn phải nộp ([G] = [G1] + [G2] + [G3])', value: g, bold: true },
    { code: '[G1]', label: '1. Thuế TNDN của hoạt động sản xuất kinh doanh ([G1] = [D1] − [E1])', value: g },
    { code: '[G2]', label: '2. Thuế TNDN từ hoạt động chuyển nhượng bất động sản ([G2] = [D2] − [E2])', value: 0 },
    { code: '[G3]', label: '3. Thuế TNDN phải nộp khác ([G3] = [D3] − [E3])', value: 0 },

    { code: '[H]', label: 'H. 20% số thuế TNDN phải nộp ([H] = [D] × 20%)', value: h },
    { code: '[I]', label: 'I. Chênh lệch giữa số thuế TNDN còn phải nộp với 20% số thuế TNDN phải nộp ([I] = [G] − [H])', value: g - h, bold: true },
  ];
}
