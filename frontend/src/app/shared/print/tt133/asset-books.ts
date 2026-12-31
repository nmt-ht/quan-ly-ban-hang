// Sổ tài sản cố định theo mẫu Thông tư 133: S09-DNN, S10-DNN và phần bảng của S11-DNN. Số hiệu và cột lấy từ các trang hướng dẫn công khai.
import { AssetYearBook, AssetCardView, AssetPlaceBook, AssetPlacesView } from '../../../core/models/asset-book.models';
import { formatDay } from '../../period';
import { BookColumn, BookRow } from './book-print.component';
import { BookSpec } from './tt133-books';

const month = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const nz = (n: number) => (n ? n : null);
const UP = 'Ghi tăng TSCĐ', DOWN = 'Ghi giảm TSCĐ', WEAR = 'Khấu hao TSCĐ';

/** S09-DNN. Mỗi tài sản một dòng nguyên giá đầu năm (hoặc lúc đưa vào dùng); nâng cấp, đánh giá lại trong năm là dòng riêng bên dưới. */
export function assetBookSpec(d: AssetYearBook): BookSpec {
  const columns: BookColumn[] = [
    { mark: 'A', head: 'Số TT', center: true },
    { mark: 'B', head: 'Số hiệu chứng từ', group: UP, center: true }, { mark: 'C', head: 'Ngày, tháng', group: UP, center: true }, { mark: 'D', wide: true, head: 'Tên, đặc điểm, ký hiệu TSCĐ', group: UP },
    { mark: 'E', head: 'Nước sản xuất', group: UP }, { mark: 'G', head: 'Tháng, năm đưa vào sử dụng', group: UP, center: true }, { mark: 'H', head: 'Số hiệu TSCĐ', group: UP, center: true }, { mark: '1', head: 'Nguyên giá TSCĐ', group: UP, num: true },
    { mark: '2', head: 'Tỷ lệ (%) khấu hao', group: WEAR, num: true }, { mark: '3', head: 'Mức khấu hao', group: WEAR, num: true }, { mark: '4', head: 'Khấu hao đã tính đến khi ghi giảm TSCĐ', group: WEAR, num: true },
    { mark: 'I', head: 'Số hiệu chứng từ', group: DOWN, center: true }, { mark: 'K', head: 'Ngày, tháng, năm', group: DOWN, center: true }, { mark: 'L', head: 'Lý do giảm TSCĐ', group: DOWN },
  ];
  const rows = d.rows.flatMap((r, i): BookRow[] => [
    {
      cells: [
        String(i + 1), '', '', r.name, '', month(r.usageStartDate), r.code, r.firstCost, r.rate.toLocaleString('vi-VN'), nz(r.depreciation), r.disposal ? r.lastAccumulated : null,
        r.disposal?.code ?? '', r.disposal ? formatDay(r.disposal.date) : '', r.disposal?.reason ?? '',
      ],
    },
    ...r.changes.filter((c) => c.cost).map((c): BookRow => ({ cells: ['', c.code, formatDay(c.date), c.reason, '', '', r.code, c.cost, null, null, null, '', '', ''] })),
  ]);
  const sum = (f: (r: AssetYearBook['rows'][number]) => number) => d.rows.reduce((s, r) => s + f(r), 0);
  rows.push({ kind: 'sum', cells: [{ text: 'Cộng', span: 7 }, sum((r) => r.lastCost), '', sum((r) => r.depreciation), nz(sum((r) => (r.disposal ? r.lastAccumulated : 0))), '', '', ''] });
  return { formNo: 'S09-DNN', title: 'SỔ TÀI SẢN CỐ ĐỊNH', sub: `Năm: ${d.year}`, sub2: 'Loại tài sản: ……………… · Đơn vị tính: đồng', columns, rows };
}

const qty = (n: number) => (n ? n.toLocaleString('vi-VN') : '');
const IN = 'Ghi tăng tài sản cố định và công cụ, dụng cụ', OUT = 'Ghi giảm tài sản cố định và công cụ, dụng cụ';

/** S10-DNN của một bộ phận. Đang giữ từ năm trước thì ghi ở phần tăng, không có ngày chứng từ. */
export function placeBookSpec(d: AssetPlacesView, b: AssetPlaceBook): BookSpec {
  const columns: BookColumn[] = [
    { mark: 'A', head: 'Số hiệu chứng từ', group: IN, center: true }, { mark: 'B', head: 'Ngày, tháng', group: IN, center: true }, { mark: 'C', wide: true, head: 'Tên, nhãn hiệu, quy cách', group: IN }, { mark: 'D', head: 'Đơn vị tính', group: IN, center: true },
    { mark: '1', head: 'Số lượng', group: IN, num: true }, { mark: '2', head: 'Đơn giá', group: IN, num: true }, { mark: '3', head: 'Số tiền', group: IN, num: true },
    { mark: 'E', head: 'Số hiệu chứng từ', group: OUT, center: true }, { mark: 'G', head: 'Ngày, tháng', group: OUT, center: true }, { mark: 'H', head: 'Lý do', group: OUT }, { mark: '4', head: 'Số lượng', group: OUT, num: true }, { mark: '5', head: 'Số tiền', group: OUT, num: true },
    { mark: 'I', head: 'Ghi chú' },
  ];
  const rows = b.rows.map((r): BookRow => {
    const name = `${r.code} - ${r.name}`;
    return r.kind === 'out'
      ? { cells: ['', '', name, '', '', null, null, r.docCode, formatDay(r.date), r.reason, qty(r.quantity), nz(r.amount), ''] }
      : { cells: [r.docCode, r.kind === 'open' ? '' : formatDay(r.date), name, '', qty(r.quantity), r.quantity ? r.amount / r.quantity : null, nz(r.amount), '', '', '', '', null, r.kind === 'open' ? 'Năm trước chuyển sang' : r.reason] };
  });
  const sum = (out: boolean) => b.rows.filter((r) => (r.kind === 'out') === out).reduce((s, r) => s + r.amount, 0);
  rows.push({ kind: 'sum', cells: [{ text: 'Cộng', span: 6 }, sum(false), { text: '', span: 4 }, nz(sum(true)), ''] });
  rows.push({ kind: 'sum', cells: [{ text: `Còn giữ đến ngày ${formatDay(d.to)}`, span: 4 }, qty(b.closingQuantity), '', b.closingAmount, { text: '', span: 6 }] });
  return { formNo: 'S10-DNN', title: 'SỔ THEO DÕI TSCĐ VÀ CÔNG CỤ, DỤNG CỤ TẠI NƠI SỬ DỤNG', sub: `Năm: ${d.year}`, sub2: `Tên đơn vị (phòng, ban hoặc người sử dụng): ${b.department} · Đơn vị tính: đồng`, columns, rows };
}

/** Bảng của thẻ S11-DNN: các lần hình thành nguyên giá bên trái, hao mòn từng năm bên phải, ghép theo dòng. */
export function assetCardRows(d: AssetCardView): { code: string; date: string; reason: string; cost: number | null; year: string; amount: number | null; total: number | null }[] {
  const wear = [...(d.openingAccumulated ? [{ year: 'Trước khi ghi sổ', amount: d.openingAccumulated, total: d.openingAccumulated }] : []), ...d.years];
  return Array.from({ length: Math.max(d.costs.length, wear.length) }, (_, i) => {
    const c = d.costs[i], w = wear[i];
    return { code: c?.code ?? '', date: c ? formatDay(c.date) : '', reason: c?.reason ?? '', cost: c?.cost ?? null, year: w?.year ?? '', amount: w?.amount ?? null, total: w?.total ?? null };
  });
}
