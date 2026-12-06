import { NoteTable, NotesInput, buildNotes } from './notes.rules.js';
import type { PositionInput } from './statements.rules.js';

const position = (net: Record<string, number>, unclosedProfit = 0): PositionInput => ({
  net, receivable: { debit: net['131'] ?? 0, credit: 0 }, payable: { debit: 0, credit: -(net['331'] ?? 0) }, unclosedProfit,
});
const table = (tables: NoteTable[], no: string) => tables.find((t) => t.no === no)!;
const row = (t: NoteTable, label: string) => t.rows.find((r) => r.label === label)!.values;

// Đầu năm: tiền mặt 10tr, TSCĐ 60tr hao mòn 12tr, thuế GTGT còn nộp 2tr, vốn 50tr, lãi chưa phân phối 6tr.
// Trong năm: mua TSCĐ 40tr, thanh lý 20tr (hao mòn 5tr), khấu hao 9tr; GTGT phát sinh làm cuối năm còn 3tr sau khi nộp 7tr;
// lãi năm nay chưa kết chuyển 15tr.
const input: NotesInput = {
  opening: position({ '111': 10_000_000, '211': 60_000_000, '214': -12_000_000, '3331': -2_000_000, '411': -50_000_000, '421': -6_000_000 }),
  current: position({ '111': 25_000_000, '112': 5_000_000, '211': 80_000_000, '214': -16_000_000, '3331': -3_000_000, '411': -50_000_000, '421': -6_000_000 }, 15_000_000),
  moves: { '211': { d: 40_000_000, c: 20_000_000 }, '214': { d: 5_000_000, c: 9_000_000 } },
  paid: { '3331': 7_000_000 },
  income: { '511': { d: 0, c: 300_000_000 }, '5212': { d: 4_000_000, c: 0 }, '5213': { d: 1_000_000, c: 0 }, '632': { d: 200_000_000, c: 0 }, '641': { d: 30_000_000, c: 0 }, '642': { d: 50_000_000, c: 0 } },
  incomePrior: { '511': { d: 0, c: 250_000_000 } },
};

describe('B09-DNN: số liệu thuyết minh', () => {
  const { balance, income } = buildNotes(input);

  it('lists cash by account with a total, end of year then start of year', () => {
    const cash = table(balance, '01');
    expect(cash.heads).toEqual(['Cuối năm', 'Đầu năm']);
    expect(row(cash, 'Tiền mặt')).toEqual([25_000_000, 10_000_000]);
    expect(row(cash, 'Tiền gửi ngân hàng không kỳ hạn')).toEqual([5_000_000, 0]);
    expect(row(cash, 'Cộng')).toEqual([30_000_000, 10_000_000]);
  });

  it('rolls fixed assets forward: opening + increase − decrease = closing', () => {
    const fa = table(balance, '04');
    const cost = row(fa, 'Nguyên giá');
    const dep = row(fa, 'Giá trị hao mòn lũy kế');
    expect(cost).toEqual([60_000_000, 40_000_000, 20_000_000, 80_000_000]);
    expect(dep).toEqual([12_000_000, 9_000_000, 5_000_000, 16_000_000]);
    expect(cost[0]! + cost[1]! - cost[2]!).toBe(cost[3]);
    expect(dep[0]! + dep[1]! - dep[2]!).toBe(dep[3]);
    expect(row(fa, 'Giá trị còn lại')).toEqual([48_000_000, null, null, 64_000_000]);
  });

  it('reconciles taxes: opening + payable − paid = closing', () => {
    const vat = row(table(balance, '07'), 'Thuế giá trị gia tăng');
    expect(vat).toEqual([2_000_000, 8_000_000, 7_000_000, 3_000_000]);
    expect(vat[0]! + vat[1]! - vat[2]!).toBe(vat[3]);
  });

  it('shows the year profit not yet closed as an increase in retained earnings', () => {
    const eq = table(balance, '09');
    expect(row(eq, 'Lợi nhuận sau thuế chưa phân phối')).toEqual([6_000_000, 15_000_000, 0, 21_000_000]);
    expect(row(eq, 'Vốn góp của chủ sở hữu')).toEqual([50_000_000, 0, 0, 50_000_000]);
  });

  it('details the income statement lines for this year and last year', () => {
    expect(row(table(income, '10'), 'Doanh thu bán hàng và cung cấp dịch vụ')).toEqual([300_000_000, 250_000_000]);
    expect(row(table(income, '11'), 'Cộng')).toEqual([5_000_000, 0]);
    expect(row(table(income, '12'), 'Giá vốn của hàng hóa, thành phẩm, dịch vụ đã bán')).toEqual([200_000_000, 0]);
    expect(row(table(income, '14'), 'Cộng')).toEqual([80_000_000, 0]);
  });
});
