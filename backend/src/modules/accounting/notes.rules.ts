// Bản thuyết minh báo cáo tài chính mẫu B09-DNN (TT133): phần số liệu (mục V cho Báo cáo tình hình tài chính, mục VI cho Báo cáo
// kết quả hoạt động kinh doanh). Phần tính thuần, không chạm cơ sở dữ liệu (notes.rules.spec.ts). Các mục lời văn (I–IV) do
// giao diện in, kế toán điền nốt phần phần mềm không biết (hình thức sở hữu, ngành nghề…).
import type { PositionInput } from './statements.rules.js';
import { groupMove, groupSum } from './account-groups.js';

export interface NoteRow {
  label: string;
  /** Một số cho mỗi cột của bảng; null = để trống. */
  values: (number | null)[];
  bold?: boolean;
}

export interface NoteTable {
  /** Số thứ tự thuyết minh, ví dụ "01". */
  no: string;
  title: string;
  heads: string[];
  rows: NoteRow[];
}

/** Phát sinh Nợ / Có trong năm của từng tài khoản chi tiết. */
export type Moves = Record<string, { d: number; c: number }>;

export interface NotesInput {
  /** Số dư cuối kỳ và đầu năm, như khi lập B01b-DNN. */
  current: PositionInput;
  opening: PositionInput;
  /** Phát sinh từ đầu năm đến ngày báo cáo (gồm cả bút toán kết chuyển). */
  moves: Moves;
  /** Số đã nộp ngân sách trong năm (phát sinh Nợ từ phiếu chi) theo tài khoản thuế. */
  paid: Record<string, number>;
  /** Phát sinh doanh thu, chi phí năm nay và cùng kỳ năm trước, bỏ bút toán kết chuyển. */
  income: Moves;
  incomePrior: Moves;
}

const r0 = (n: number) => Math.round(n);
const net = (p: PositionInput, code: string) => groupSum(p.net, code);
/** Số dư bên Có (nguồn vốn, nợ phải trả) là số dương. */
const credit = (p: PositionInput, code: string) => -net(p, code);
const total = (rows: NoteRow[], label = 'Cộng'): NoteRow => ({
  label, bold: true, values: rows[0].values.map((_, i) => r0(rows.reduce((s, r) => s + (r.values[i] ?? 0), 0))),
});
const TAXES: [string, string][] = [
  ['3331', 'Thuế giá trị gia tăng'],
  ['3332', 'Thuế tiêu thụ đặc biệt'],
  ['3333', 'Thuế xuất, nhập khẩu'],
  ['3334', 'Thuế thu nhập doanh nghiệp'],
  ['3335', 'Thuế thu nhập cá nhân'],
  ['3338', 'Thuế bảo vệ môi trường và thuế khác'],
];

/** Mục V và VI của B09-DNN. */
export function buildNotes(i: NotesInput): { balance: NoteTable[]; income: NoteTable[] } {
  const mv = (code: string) => groupMove(i.moves, code);
  /** Bảng hai cột Cuối năm | Đầu năm. */
  const balanceTable = (no: string, title: string, rows: [string, (p: PositionInput) => number][], withTotal = true): NoteTable => {
    const body = rows.map(([label, f]): NoteRow => ({ label, values: [r0(f(i.current)), r0(f(i.opening))] }));
    return { no, title, heads: ['Cuối năm', 'Đầu năm'], rows: withTotal ? [...body, total(body)] : body };
  };

  const cash = balanceTable('01', 'Tiền và các khoản tương đương tiền', [
    ['Tiền mặt', (p) => net(p, '111')],
    ['Tiền gửi ngân hàng không kỳ hạn', (p) => net(p, '112')],
    ['Tiền đang chuyển', (p) => net(p, '113')],
  ]);
  const receivables = balanceTable('02', 'Các khoản phải thu', [
    ['Phải thu của khách hàng', (p) => p.receivable.debit],
    ['Trả trước cho người bán', (p) => p.payable.debit],
    ['Tạm ứng', (p) => net(p, '141')],
    ['Tài sản thiếu chờ xử lý', (p) => net(p, '1381')],
  ]);
  const inventory = balanceTable('03', 'Hàng tồn kho (giá gốc)', [
    ['Nguyên liệu, vật liệu', (p) => net(p, '152')],
    ['Công cụ, dụng cụ', (p) => net(p, '153')],
    ['Chi phí sản xuất, kinh doanh dở dang', (p) => net(p, '154')],
    ['Thành phẩm', (p) => net(p, '155')],
    ['Hàng hóa', (p) => net(p, '156')],
  ]);

  // TSCĐ: nguyên giá (211) và hao mòn luỹ kế (214, số dư Có) đầu năm, tăng, giảm, cuối năm.
  const cost = { open: net(i.opening, '211'), up: mv('211').d, down: mv('211').c, close: net(i.current, '211') };
  const dep = { open: credit(i.opening, '214'), up: mv('214').c, down: mv('214').d, close: credit(i.current, '214') };
  const fixedAssets: NoteTable = {
    no: '04', title: 'Tài sản cố định hữu hình', heads: ['Đầu năm', 'Tăng trong năm', 'Giảm trong năm', 'Cuối năm'],
    rows: [
      { label: 'Nguyên giá', values: [cost.open, cost.up, cost.down, cost.close].map(r0) },
      { label: 'Giá trị hao mòn lũy kế', values: [dep.open, dep.up, dep.down, dep.close].map(r0) },
      { label: 'Giá trị còn lại', bold: true, values: [r0(cost.open - dep.open), null, null, r0(cost.close - dep.close)] },
    ],
  };
  const prepaid = balanceTable('05', 'Chi phí trả trước', [['Chi phí trả trước (TK 242)', (p) => net(p, '242')]], false);
  const payables = balanceTable('06', 'Phải trả người bán và người mua trả tiền trước', [
    ['Phải trả người bán', (p) => p.payable.credit],
    ['Người mua trả tiền trước', (p) => p.receivable.credit],
  ]);

  // Thuế: đầu năm, phải nộp trong năm, đã nộp trong năm, cuối năm. "Phải nộp" suy từ ba số kia để bảng luôn khớp
  // (đã gồm phần khấu trừ thuế GTGT đầu vào và các điều chỉnh).
  const taxRows = TAXES.map(([code, label]): NoteRow => {
    const open = credit(i.opening, code);
    const close = credit(i.current, code);
    const paid = groupSum(i.paid, code);
    return { label, values: [open, close - open + paid, paid, close].map(r0) };
  });
  const taxes: NoteTable = {
    no: '07', title: 'Thuế và các khoản phải nộp Nhà nước', heads: ['Đầu năm', 'Phải nộp trong năm', 'Đã nộp trong năm', 'Cuối năm'],
    rows: [...taxRows, total(taxRows)],
  };
  const staff = balanceTable('08', 'Phải trả người lao động và phải trả khác', [
    ['Phải trả người lao động', (p) => credit(p, '334')],
    ['Kinh phí công đoàn', (p) => credit(p, '3382')],
    ['Bảo hiểm xã hội', (p) => credit(p, '3383')],
    ['Bảo hiểm y tế', (p) => credit(p, '3384')],
    ['Bảo hiểm thất nghiệp', (p) => credit(p, '3385')],
    ['Tài sản thừa chờ giải quyết', (p) => credit(p, '3381')],
    ['Doanh thu chưa thực hiện', (p) => credit(p, '3387')],
    ['Chi phí phải trả', (p) => credit(p, '335')],
  ]);

  // Vốn chủ sở hữu: số đầu năm, tăng, giảm, cuối năm (tăng/giảm là chênh lệch cuối − đầu).
  const equityRow = (label: string, open: number, close: number): NoteRow => {
    const change = close - open;
    return { label, values: [open, Math.max(change, 0), Math.max(-change, 0), close].map(r0) };
  };
  const equityRows = [
    equityRow('Vốn góp của chủ sở hữu', credit(i.opening, '411'), credit(i.current, '411')),
    equityRow('Lợi nhuận sau thuế chưa phân phối', credit(i.opening, '421') + i.opening.unclosedProfit, credit(i.current, '421') + i.current.unclosedProfit),
  ];
  const equity: NoteTable = {
    no: '09', title: 'Vốn chủ sở hữu', heads: ['Đầu năm', 'Tăng trong năm', 'Giảm trong năm', 'Cuối năm'],
    rows: [...equityRows, total(equityRows)],
  };

  // Mục VI: phát sinh theo chiều tự nhiên, năm nay | năm trước.
  const rev = (m: Moves, code: string) => { const x = groupMove(m, code); return x.c - x.d; };
  const exp = (m: Moves, code: string) => { const x = groupMove(m, code); return x.d - x.c; };
  const pair = (f: (m: Moves) => number) => [r0(f(i.income)), r0(f(i.incomePrior))];
  const incomeTable = (no: string, title: string, rows: [string, (m: Moves) => number][], withTotal = false): NoteTable => {
    const body = rows.map(([label, f]): NoteRow => ({ label, values: pair(f) }));
    return { no, title, heads: ['Năm nay', 'Năm trước'], rows: withTotal ? [...body, total(body)] : body };
  };
  const otherDeductions = (m: Moves) => exp(m, '521') - exp(m, '5211') - exp(m, '5212') - exp(m, '5213');
  const income = [
    incomeTable('10', 'Doanh thu bán hàng và cung cấp dịch vụ', [['Doanh thu bán hàng và cung cấp dịch vụ', (m) => rev(m, '511')]]),
    incomeTable('11', 'Các khoản giảm trừ doanh thu', [
      ['Chiết khấu thương mại', (m) => exp(m, '5211')],
      ['Hàng bán bị trả lại', (m) => exp(m, '5212')],
      ['Giảm giá hàng bán', (m) => exp(m, '5213')],
      // TK 521 tự thêm ngoài ba TK chuẩn: chỉ hiện khi có số, để tổng luôn bằng chỉ tiêu 02 của B02.
      ...(pair(otherDeductions).some((v) => v !== 0) ? [['Giảm trừ khác', otherDeductions] as [string, (m: Moves) => number]] : []),
    ], true),
    incomeTable('12', 'Giá vốn hàng bán', [['Giá vốn của hàng hóa, thành phẩm, dịch vụ đã bán', (m) => exp(m, '632')]]),
    incomeTable('13', 'Doanh thu và chi phí hoạt động tài chính', [
      ['Doanh thu hoạt động tài chính', (m) => rev(m, '515')],
      ['Chi phí tài chính', (m) => exp(m, '635')],
    ]),
    incomeTable('14', 'Chi phí quản lý kinh doanh', [
      ['Chi phí bán hàng', (m) => exp(m, '641')],
      ['Chi phí quản lý doanh nghiệp', (m) => exp(m, '642')],
    ], true),
    incomeTable('15', 'Thu nhập khác và chi phí khác', [
      ['Thu nhập khác', (m) => rev(m, '711')],
      ['Chi phí khác', (m) => exp(m, '811')],
    ]),
    incomeTable('16', 'Chi phí thuế thu nhập doanh nghiệp hiện hành', [['Chi phí thuế TNDN tính trên thu nhập chịu thuế năm hiện hành', (m) => exp(m, '821')]]),
  ];

  return { balance: [cash, receivables, inventory, fixedAssets, prepaid, payables, taxes, staff, equity], income };
}
