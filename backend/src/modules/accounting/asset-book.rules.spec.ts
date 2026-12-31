import { describe, expect, it } from 'vitest';
import { PlaceItem, placeBooks, valueOn } from './asset-book.rules.js';

describe('valueOn', () => {
  const changes = [{ date: '2026-03-10', fromCost: 100, toCost: 150, fromAccumulated: 20, toAccumulated: 20 }, { date: '2026-05-01', fromCost: 150, toCost: 120, fromAccumulated: 40, toAccumulated: 30 }];
  const charges = [{ period: '2026-01', amount: 10 }, { period: '2026-02', amount: 10 }, { period: '2026-03', amount: 10 }, { period: '2026-04', amount: 10 }, { period: '2026-05', amount: 5 }];
  const now = { cost: 120, accumulated: 35 };
  it('tính lùi nguyên giá và hao mòn về đúng ngày', () => {
    expect(valueOn(now, changes, charges, '2025-12-31')).toEqual({ cost: 100, accumulated: 0 });
    expect(valueOn(now, changes, charges, '2026-03-10')).toEqual({ cost: 150, accumulated: 20 });
    expect(valueOn(now, changes, charges, '2026-04-30')).toEqual({ cost: 150, accumulated: 40 });
    expect(valueOn(now, changes, charges, '2026-12-31')).toEqual(now);
  });
});

describe('placeBooks', () => {
  const item = (o: Partial<PlaceItem> = {}): PlaceItem => ({ code: 'CC1', name: 'Máy khoan', department: 'Cửa hàng', cost: 800, quantity: 2, start: '2025-04-01', end: null, events: [
    { type: 'change', date: '2026-06-05', at: 2, code: '', quantity: -1, amount: -400, reason: 'Hỏng' },
    { type: 'move', date: '2026-05-10', at: 1, code: 'DCC1', from: 'Kho', to: 'Cửa hàng', reason: null },
  ], ...o });
  const brief = (year: string, items: PlaceItem[]) => placeBooks(items, `${year}-01-01`, `${year}-12-31`)
    .map((b) => [b.department, b.rows.map((r) => [r.kind, r.quantity, r.amount, r.docCode]), b.closingQuantity, b.closingAmount]);

  it('đầu năm ở bộ phận cũ, chuyển đi rồi ghi giảm ở bộ phận mới', () => {
    expect(brief('2026', [item()])).toEqual([
      ['Cửa hàng', [['in', 3, 1200, 'DCC1'], ['out', 1, 400, '']], 2, 800],
      ['Kho', [['open', 3, 1200, ''], ['out', 3, 1200, 'DCC1']], 0, 0],
    ]);
  });
  it('năm đưa vào dùng, năm sau, và năm trước khi có', () => {
    expect(brief('2025', [item()])).toEqual([['Kho', [['in', 3, 1200, '']], 3, 1200]]);
    expect(brief('2027', [item()])).toEqual([['Cửa hàng', [['open', 2, 800, '']], 2, 800]]);
    expect(brief('2024', [item()])).toEqual([]);
  });
  it('rời sổ trong năm; năm sau không còn; chưa ghi bộ phận xếp cuối', () => {
    const gone = item({ events: [], end: { date: '2026-08-01', reason: 'Thanh lý' }, department: null });
    expect(brief('2026', [gone, item({ events: [] })])).toEqual([
      ['Cửa hàng', [['open', 2, 800, '']], 2, 800], ['Chưa ghi bộ phận', [['open', 2, 800, ''], ['out', 2, 800, '']], 0, 0],
    ]);
    expect(brief('2027', [gone])).toEqual([]);
  });
  it('đổi TK chi phí trong cùng bộ phận không sinh dòng', () => {
    const same = item({ events: [{ type: 'move', date: '2026-05-10', at: 1, code: 'DCC2', from: 'Cửa hàng', to: 'Cửa hàng', reason: null }] });
    expect(brief('2026', [same])).toEqual([['Cửa hàng', [['open', 2, 800, '']], 2, 800]]);
  });
});
