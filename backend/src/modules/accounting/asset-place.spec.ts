import { describe, expect, it } from 'vitest';
import { placeAt } from './asset-place.js';

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const moves = [
  { date: d('2026-03-10'), fromDepartment: 'Kho', toDepartment: 'Xưởng', fromAccount: '642', toAccount: '154' },
  { date: d('2026-06-01'), fromDepartment: 'Xưởng', toDepartment: 'Cửa hàng', fromAccount: '154', toAccount: '641' },
];
const asset = { department: 'Cửa hàng', expenseAccount: '641' };

describe('placeAt', () => {
  it('lùi về bộ phận và TK của đúng thời điểm', () => {
    expect(placeAt(asset, moves, '2026-02-28')).toEqual({ department: 'Kho', account: '642' });
    expect(placeAt(asset, moves, '2026-03-10')).toEqual({ department: 'Xưởng', account: '154' });
    expect(placeAt(asset, moves, '2026-05-31')).toEqual({ department: 'Xưởng', account: '154' });
    expect(placeAt(asset, moves, '2026-06-30')).toEqual({ department: 'Cửa hàng', account: '641' });
  });
  it('chưa điều chuyển lần nào thì lấy giá trị hiện tại', () => {
    expect(placeAt(asset, [], '2020-01-01')).toEqual({ department: 'Cửa hàng', account: '641' });
  });
});
