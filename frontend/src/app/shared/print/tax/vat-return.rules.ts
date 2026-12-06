import { TaxBucket, VatSummaryView } from '../../../core/models/books-vat.models';
import { TaxReturnLine } from './tax-return-line';

export type VatReturnLine = TaxReturnLine;

const sumTaxable = (bs: TaxBucket[], pred: (r: number) => boolean) =>
  bs.filter((b) => pred(b.rate)).reduce((s, b) => s + b.taxable, 0);
const sumVat = (bs: TaxBucket[], pred: (r: number) => boolean) =>
  bs.filter((b) => pred(b.rate)).reduce((s, b) => s + b.vat, 0);
const isOther = (r: number) => r !== 0 && r !== 5 && r !== 10;

/**
 * Các chỉ tiêu tờ khai thuế GTGT mẫu 01/GTGT (Thông tư 89/2026/TT-BTC) từ số liệu tổng hợp trong kỳ.
 * Thuế suất 8% và các mức khác gộp vào dòng "thuế suất khác" (không mã số: mẫu không có chỉ tiêu riêng).
 * [26], [32a], [32b], [34a] app không theo dõi riêng nên để 0; khi có số, [27] = [29]+[30]+[32]+[32a]−[32b] và [34] = [26]+[27]+[34a].
 */
export function vatReturnLines(s: VatSummaryView): VatReturnLine[] {
  const ob = s.output.buckets;
  const val0 = sumTaxable(ob, (r) => r === 0);
  const val5 = sumTaxable(ob, (r) => r === 5);
  const vat5 = sumVat(ob, (r) => r === 5);
  const val10 = sumTaxable(ob, (r) => r === 10);
  const vat10 = sumVat(ob, (r) => r === 10);
  const valOther = sumTaxable(ob, isOther);
  const vatOther = sumVat(ob, isOther);

  const soldValue = s.output.taxable; // [27]
  const outputVat = s.output.vat; // [28] = [35]
  const deductible = s.input.vat; // [25]
  const arising = outputVat - deductible; // [36] = [35] − [25]
  const totalRevenue = soldValue; // [34] = [26] + [27] + [34a], [26] = [34a] = 0

  return [
    { code: '[22]', label: 'Thuế GTGT còn được khấu trừ kỳ trước chuyển sang', value: s.carryForward },

    { label: 'I. HÀNG HOÁ, DỊCH VỤ MUA VÀO TRONG KỲ', head: true },
    { code: '[23]', label: 'Giá trị HHDV mua vào (chưa thuế)', value: s.input.taxable },
    { code: '[24]', label: 'Thuế GTGT của HHDV mua vào', value: s.input.vat },
    { code: '[25]', label: 'Thuế GTGT được khấu trừ kỳ này', value: deductible },

    { label: 'II. HÀNG HOÁ, DỊCH VỤ BÁN RA TRONG KỲ', head: true },
    { code: '[26]', label: 'Giá trị HHDV bán ra không chịu thuế GTGT', value: 0 },
    { code: '[27]', label: 'Giá trị HHDV bán ra chịu thuế GTGT ([29] + [30] + [32] + [32a] − [32b])', value: soldValue },
    { code: '[28]', label: 'Thuế GTGT của HHDV bán ra chịu thuế', value: outputVat },
    { code: '[29]', label: 'HHDV bán ra chịu thuế suất 0% (giá trị)', value: val0 },
    { code: '[30]', label: 'HHDV bán ra chịu thuế suất 5% (giá trị)', value: val5 },
    { code: '[31]', label: 'Thuế GTGT (thuế suất 5%)', value: vat5 },
    { code: '[32]', label: 'HHDV bán ra chịu thuế suất 10% (giá trị)', value: val10 },
    { code: '[33]', label: 'Thuế GTGT (thuế suất 10%)', value: vat10 },
    { label: 'HHDV bán ra chịu thuế suất khác, vd. 8% (giá trị) — không có mã số trên mẫu', value: valOther },
    { label: 'Thuế GTGT (thuế suất khác) — không có mã số trên mẫu', value: vatOther },
    { code: '[32a]', label: 'HHDV bán ra không kê khai, tính nộp thuế', value: 0 },
    { code: '[32b]', label: 'HHDV bán ra không tính vào giá tính thuế GTGT', value: 0 },
    { code: '[34a]', label: 'HHDV bán ra không thuộc phạm vi điều chỉnh của pháp luật thuế GTGT', value: 0 },
    { code: '[34]', label: 'Tổng doanh thu HHDV bán ra ([26] + [27] + [34a])', value: totalRevenue, bold: true },
    { code: '[35]', label: 'Tổng thuế GTGT của HHDV bán ra', value: outputVat, bold: true },

    { label: 'III. XÁC ĐỊNH NGHĨA VỤ THUẾ GTGT', head: true },
    { code: '[36]', label: 'Thuế GTGT phát sinh trong kỳ ([35] − [25])', value: arising },
    { code: '[37]', label: 'Điều chỉnh giảm thuế GTGT còn được khấu trừ của các kỳ trước', value: null },
    { code: '[38]', label: 'Điều chỉnh tăng thuế GTGT còn được khấu trừ của các kỳ trước', value: null },
    { code: '[40a]', label: 'Thuế GTGT phải nộp trong kỳ', value: s.payable, bold: true },
    { code: '[43]', label: 'Thuế GTGT còn được khấu trừ chuyển kỳ sau', value: s.carryOver, bold: true },
  ];
}
