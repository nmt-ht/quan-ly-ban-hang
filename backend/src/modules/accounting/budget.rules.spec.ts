import { describe, expect, it } from 'vitest';
import { BudgetAccount, budgetRows, overlapping, overspent } from './budget.rules.js';

const accounts: BudgetAccount[] = [
  { code: '511', name: 'Doanh thu', kind: 'DOANH_THU', normalSide: 'CO' }, { code: '5211', name: 'Chiết khấu', kind: 'DOANH_THU', normalSide: 'NO' },
  { code: '642', name: 'Quản lý', kind: 'CHI_PHI', normalSide: 'NO' }, { code: '6421', name: 'Điện', kind: 'CHI_PHI', normalSide: 'NO' },
  { code: '635', name: 'Tài chính', kind: 'CHI_PHI', normalSide: 'NO' }, { code: '111', name: 'Tiền', kind: 'TAI_SAN', normalSide: 'NO' },
];

describe('ngân sách', () => {
  const rows = budgetRows(accounts, [{ accountCode: '642', month: 1, amount: 100 }, { accountCode: '642', month: 2, amount: 100 }, { accountCode: '511', month: 1, amount: 500 }], [
    { accountCode: '6421', month: 1, debit: 80, credit: 0 }, { accountCode: '642', month: 2, debit: 150, credit: 10 }, { accountCode: '511', month: 1, debit: 20, credit: 420 },
    { accountCode: '635', month: 1, debit: 30, credit: 0 }, { accountCode: '5211', month: 1, debit: 5, credit: 0 }, { accountCode: '111', month: 1, debit: 999, credit: 0 },
  ]);

  it('số thực tế gồm TK chi tiết; doanh thu theo bên Có, chi phí theo bên Nợ', () => {
    expect(rows.map((r) => [r.accountCode, r.side, r.planned, r.plan[0], r.actual[0], r.actual[1]])).toEqual([
      ['511', 'THU', true, 500, 400, 0], ['5211', 'CHI', false, 0, 5, 0], ['635', 'CHI', false, 0, 30, 0], ['642', 'CHI', true, 100, 80, 140],
    ]);
  });

  it('vượt chi tính theo số luỹ kế, bỏ khoản không có dự toán', () => {
    expect(overspent(rows, 1)).toEqual([]);
    expect(overspent(rows, 2)).toEqual([{ accountCode: '642', name: 'Quản lý', plan: 200, actual: 220 }]);
  });

  it('không cho lập dự toán chồng nhau', () => {
    expect(overlapping(['6421', '511', '642'])).toEqual(['642', '6421']);
    expect(overlapping(['641', '642', '6350'])).toBeNull();
  });
});
