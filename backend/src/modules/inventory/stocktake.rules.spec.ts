import { describe, expect, it } from 'vitest';
import { stocktakeLines } from './stocktake.rules.js';

describe('Bút toán chênh lệch kiểm kê', () => {
  it('thiếu treo 1381, thừa treo 3381, tách TK 155 và 156', () => {
    expect(stocktakeLines([
      { account: '156', delta: -2, unitCost: 10_000 }, { account: '155', delta: -1, unitCost: 50_000 },
      { account: '156', delta: 3, unitCost: 7_000.5 }, { account: '156', delta: 0, unitCost: 99 },
    ])).toEqual([
      { accountCode: '1381', debit: 70_000 }, { accountCode: '155', credit: 50_000 }, { accountCode: '156', credit: 20_000 },
      { accountCode: '156', debit: 21_002 }, { accountCode: '3381', credit: 21_002 },
    ]);
  });

  it('không chênh lệch hoặc hàng chưa có giá vốn thì không có dòng nào', () => {
    expect(stocktakeLines([{ account: '156', delta: 0, unitCost: 5 }, { account: '156', delta: 4, unitCost: 0 }])).toEqual([]);
  });
});
