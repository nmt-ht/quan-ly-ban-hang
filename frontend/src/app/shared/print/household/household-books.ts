// Cách bày các sổ của hộ kinh doanh theo mẫu ban hành kèm Thông tư 152/2025/TT-BTC: S1a, S2a, S2b (doanh thu), S2c (doanh thu, chi phí),
// S2d (vật liệu, hàng hoá), S2e (tiền). Màn hình, bản in và file Excel dùng chung một bảng này nên luôn giống nhau.
import { HouseholdIncomeView, HouseholdMoneyView, HouseholdRevenueRow, HouseholdRevenueView, HouseholdSetup } from '../../../core/models/household.models';
import { StockBookView } from '../../../core/models/stock-book.models';
import { SheetSpec } from '../../excel.util';
import { formatDay } from '../../period';
import { PrintSigner } from '../print-document.component';
import { BookCell, BookColumn, BookRow } from '../tt133/book-print.component';

export const HOUSEHOLD_FORM_NOTE = '(Kèm theo Thông tư số 152/2025/TT-BTC ngày 31 tháng 12 năm 2025 của Bộ trưởng Bộ Tài chính)';

export interface HouseholdRow extends BookRow {
  /** Đường dẫn mở chứng từ trên màn hình. */
  link?: string[];
}
export interface HouseholdSpec { formNo: string; title: string; sub: string; sub2: string; columns: BookColumn[]; rows: HouseholdRow[] }

export const householdSigner = (setup: HouseholdSetup): PrintSigner[] => [
  { role: 'NGƯỜI ĐẠI DIỆN HỘ KINH DOANH / CÁ NHÂN KINH DOANH', hint: '(Ký, ghi rõ họ tên, đóng dấu (nếu có))', name: setup.ownerName ?? undefined },
];

const NO: BookColumn = { head: 'Số hiệu', group: 'Chứng từ', center: true };
const DAY: BookColumn = { head: 'Ngày, tháng', group: 'Chứng từ', center: true };
const TEXT: BookColumn = { head: 'Diễn giải' };
const AMOUNT: BookColumn = { head: 'Số tiền', num: true };
const period = (d: { from: string; to: string }) => `Kỳ kê khai: từ ngày ${formatDay(d.from)} đến ngày ${formatDay(d.to)}`;
const place = (setup: HouseholdSetup) => `${setup.place ? `Địa điểm kinh doanh: ${setup.place} · ` : ''}Đơn vị tính: đồng`;
const rate = (n: number) => `${n.toLocaleString('vi-VN', { maximumFractionDigits: 4 })}%`;
const vnd = (n: number) => n.toLocaleString('vi-VN');
const qty = (n: number) => (n ? n.toLocaleString('vi-VN', { maximumFractionDigits: 4 }) : '');
const nz = (n: number) => n || null;
const order = (r: HouseholdRevenueRow) => (r.link ? { link: ['/don-hang', r.link] } : {});

/** S1a-HKD: chỉ ngày, diễn giải, số tiền. S2a, S2b: theo từng ngành nghề, dưới mỗi ngành là tổng cộng và thuế. */
export function householdRevenueSpec(d: HouseholdRevenueView): HouseholdSpec {
  const head = { formNo: d.form, title: 'SỔ DOANH THU BÁN HÀNG HÓA, DỊCH VỤ', sub: period(d), sub2: place(d.setup) };
  if (d.form === 'S1a-HKD') {
    return {
      ...head, columns: [{ head: 'Ngày, tháng', center: true }, TEXT, AMOUNT],
      rows: [...d.rows.map((r): HouseholdRow => ({ cells: [formatDay(r.date), `${r.code}: ${r.description}`, r.amount], ...order(r) })), { kind: 'sum', cells: [{ text: 'Tổng cộng', span: 2 }, d.totals.revenue] }],
    };
  }
  const withPit = d.form === 'S2a-HKD';
  const line = (text: string, value: number, kind?: 'sum'): HouseholdRow => ({ kind, cells: [{ text, span: 3 }, value] });
  const rows = d.groups.flatMap((g, i): HouseholdRow[] => [
    { kind: 'open', cells: [{ text: `${i + 1}. ${g.label}`, span: 4 }] },
    ...d.rows.filter((r) => r.group === g.key).map((r): HouseholdRow => ({ cells: [r.code, formatDay(r.date), r.description, r.amount], ...order(r) })),
    line(`Tổng cộng (${i + 1})`, g.revenue, 'sum'),
    line(`Thuế GTGT (${rate(g.vatRate)})`, g.vat),
    ...(withPit ? [line(`Thuế TNCN (${rate(g.pitRate)} trên ${vnd(g.pitBase)} đ sau khi trừ mức miễn thuế)`, g.pit)] : []),
  ]);
  return {
    ...head, columns: [NO, DAY, TEXT, AMOUNT],
    rows: [
      ...rows, line('Tổng số thuế GTGT phải nộp', d.totals.vat, 'sum'),
      ...(withPit ? [
        ...(d.setup.pitReduction ? [line(`Thuế TNCN được giảm (${rate(d.setup.pitReduction)})`, d.totals.pitPayable - d.totals.pit)] : []),
        line('Tổng số thuế TNCN phải nộp', d.totals.pitPayable, 'sum'),
      ] : []),
    ],
  };
}

/** S2c-HKD. `detail` = ghi theo từng chứng từ dưới mỗi khoản mục, không thì chỉ số tổng (Thông tư cho chọn cách nào cũng được). */
export function householdIncomeSpec(d: HouseholdIncomeView, detail: boolean): HouseholdSpec {
  const line = (text: string, value: number, kind?: 'sum' | 'open'): HouseholdRow => ({ kind, cells: [{ text, span: 3 }, value] });
  const costs = d.expenses.filter((e) => e.key !== 'KHONG_TRU').flatMap((e) => [
    line(e.label, e.amount),
    ...(detail ? d.rows.filter((r) => r.key === e.key).map((r): HouseholdRow => ({ cells: [r.code, formatDay(r.date), r.description, r.amount] })) : []),
  ]);
  return {
    formNo: d.form, title: 'SỔ CHI TIẾT DOANH THU, CHI PHÍ', sub: period(d), sub2: place(d.setup), columns: [NO, DAY, TEXT, AMOUNT],
    rows: [
      line('1. Doanh thu bán hàng hóa, dịch vụ', d.revenue, 'open'), line('2. Chi phí hợp lý', d.expense, 'open'), ...costs,
      line('3. Chênh lệch (3) = (1) − (2)', d.income, 'sum'),
      ...(d.taxed ? [
        ...(d.setup.pitReduction ? [line(`Thuế TNCN trước khi giảm (${rate(d.setup.incomeRate)})`, d.tax), line(`Thuế TNCN được giảm (${rate(d.setup.pitReduction)})`, d.payable - d.tax)] : []),
        line(`4. Tổng số thuế TNCN phải nộp (4) = (3) × ${rate(d.setup.incomeRate)}${d.setup.pitReduction ? ' − phần được giảm' : ''}`, d.payable, 'sum'),
      ] : []),
    ],
  };
}

/** S2d-HKD của một mặt hàng. */
export function householdStockSpec(d: StockBookView): HouseholdSpec {
  const s = d.sum;
  const pair = (group: string): BookColumn[] => [{ head: 'Số lượng', group, num: true }, { head: 'Thành tiền', group, num: true }];
  return {
    formNo: 'S2d-HKD', title: 'SỔ CHI TIẾT VẬT LIỆU, DỤNG CỤ, SẢN PHẨM, HÀNG HÓA', sub: period(d), sub2: `Tên vật liệu, dụng cụ, sản phẩm, hàng hóa: ${d.product.code} - ${d.product.name}`,
    columns: [NO, DAY, TEXT, { head: 'Đơn vị tính', center: true }, { head: 'Đơn giá', num: true }, ...pair('Nhập'), ...pair('Xuất'), ...pair('Tồn'), { head: 'Ghi chú' }],
    rows: [
      { kind: 'open', cells: [{ text: 'Số dư đầu kỳ', span: 9 }, qty(s.openingQuantity), s.openingValue, ''] },
      ...d.rows.map((r): HouseholdRow => ({
        cells: [r.code, formatDay(r.date), r.description, d.product.unit, r.unitCost, qty(r.inQuantity), nz(r.inValue), qty(r.outQuantity), nz(r.outValue), qty(r.balanceQuantity), r.balanceValue, ''],
        ...(r.link ? { link: ['/kho/phieu', r.link] } : {}),
      })),
      { kind: 'sum', cells: [{ text: 'Cộng phát sinh trong kỳ', span: 5 }, qty(s.inQuantity), s.inValue, qty(s.outQuantity), s.outValue, '', '', ''] },
      { kind: 'sum', cells: [{ text: 'Số dư cuối kỳ', span: 9 }, qty(s.closingQuantity), s.closingValue, ''] },
    ],
  };
}

/** S2e-HKD: tiền mặt trước, rồi từng tài khoản ngân hàng. */
export function householdMoneySpec(d: HouseholdMoneyView): HouseholdSpec {
  const line = (text: string, received: number | null, paid: number | null, kind?: 'sum' | 'open'): HouseholdRow => ({ kind, cells: [{ text, span: 3 }, received, paid] });
  const part = (title: string, type: 'TIEN_MAT' | 'NGAN_HANG', words: { open: string; received: string; paid: string; close: string }): HouseholdRow[] => {
    const mine = d.accounts.filter((a) => a.type === type);
    return !mine.length ? [] : [
      { kind: 'open', cells: [{ text: title, span: 5 }] },
      ...mine.flatMap((a): HouseholdRow[] => [
        { cells: [{ text: type === 'NGAN_HANG' ? `Ngân hàng ${[a.bankName, a.accountNumber].filter(Boolean).join(' · ') || a.name}` : a.name, span: 5 }], kind: 'open' },
        line(words.open, a.opening, null),
        ...a.rows.map((r): HouseholdRow => ({ cells: [r.code, formatDay(r.date), r.description, nz(r.received), nz(r.paid)] })),
        line(words.received, a.received, null), line(words.paid, null, a.paid), line(words.close, a.closing, null, 'sum'),
      ]),
    ];
  };
  return {
    formNo: d.form, title: 'SỔ CHI TIẾT TIỀN', sub: period(d), sub2: 'Đơn vị tính: đồng',
    columns: [NO, DAY, TEXT, { head: 'Thu/Gửi vào', group: 'Số tiền', num: true }, { head: 'Chi/Rút ra', group: 'Số tiền', num: true }],
    rows: [
      ...part('Tiền mặt', 'TIEN_MAT', { open: 'Tiền mặt đầu kỳ', received: 'Tổng tiền thu vào trong kỳ', paid: 'Tổng tiền chi ra trong kỳ', close: 'Tiền mặt tồn cuối kỳ' }),
      ...part('Tiền gửi không kỳ hạn', 'NGAN_HANG', { open: 'Tiền gửi đầu kỳ', received: 'Tổng gửi vào trong kỳ', paid: 'Tổng tiền rút ra trong kỳ', close: 'Tiền gửi cuối kỳ' }),
    ],
  };
}

const span = (c: BookCell) => (typeof c === 'object' && c !== null ? c.span : 1);
/** Một sổ thành một trang Excel: ô gộp ghi ở cột cuối của phần gộp dạng chữ, các cột còn lại để trống. */
export function householdSheet(s: HouseholdSpec): SheetSpec {
  const text = s.columns.findIndex((c) => c.head === TEXT.head);
  return {
    name: s.formNo,
    columns: s.columns.map((c) => ({ header: c.group ? `${c.group}: ${c.head}` : c.head, width: c.head === TEXT.head ? 60 : c.num ? 18 : 14, ...(c.num ? { numFmt: '#,##0.####' } : {}) })),
    rows: s.rows.map((r) => {
      const out: (string | number | null)[] = [];
      for (const c of r.cells) {
        const at = out.length;
        for (let i = 0; i < span(c); i++) out.push(null);
        out[typeof c === 'object' && c !== null ? Math.max(at, Math.min(text, at + c.span - 1)) : at] = typeof c === 'object' && c !== null ? c.text : c;
      }
      return out;
    }),
  };
}
