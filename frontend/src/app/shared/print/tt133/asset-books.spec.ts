import { describe, expect, it } from 'vitest';
import { AssetYearBook, AssetCardView, AssetPlacesView } from '../../../core/models/asset-book.models';
import { assetBookSpec, assetCardRows, placeBookSpec } from './asset-books';
import { BookSpec } from './tt133-books';

const widths = (s: BookSpec) => s.rows.map((r) => r.cells.reduce<number>((n, c) => n + (typeof c === 'object' && c !== null ? c.span : 1), 0));

describe('Sổ tài sản theo mẫu Thông tư 133', () => {
  it('S09: nâng cấp là dòng riêng, cộng bằng nguyên giá cuối; tài sản thanh lý có hao mòn và lý do', () => {
    const base = { usageStartDate: '2025-03-01', isNew: false, firstAccumulated: 20, rate: 20, depreciation: 10, lastAccumulated: 30 };
    const d: AssetYearBook = {
      year: 2026, from: '2026-01-01', to: '2026-12-31', opening: { cost: 300, accumulated: 40 }, closing: { cost: 150, accumulated: 30 }, ledger: [],
      rows: [
        { ...base, id: 'a', code: 'TS1', name: 'Xe', firstCost: 100, lastCost: 150, changes: [{ date: '2026-05-02', code: 'DGT1', reason: 'Nâng cấp: máy', cost: 50, accumulated: 0 }] },
        { ...base, id: 'b', code: 'TS2', name: 'Máy', firstCost: 200, lastCost: 200, changes: [], disposal: { date: '2026-08-01', code: 'PT9', reason: 'Bán' } },
      ],
    };
    const s = assetBookSpec(d);
    expect(widths(s).every((n) => n === s.columns.length)).toBe(true);
    expect(s.rows.map((r) => r.cells[7])).toEqual([100, 50, 200, '']);
    expect(s.rows[2].cells.slice(9)).toEqual([10, 30, 'PT9', '01/08/2026', 'Bán']);
    expect(s.rows.at(-1)!.cells[1]).toBe(350);
  });

  it('S10: tăng bên trái, giảm bên phải, đơn giá = số tiền / số lượng', () => {
    const d: AssetPlacesView = { year: 2026, from: '2026-01-01', to: '2026-12-31', books: [{
      department: 'Kho', closingQuantity: 2, closingAmount: 800, rows: [
        { kind: 'open', date: '2026-01-01', docCode: '', code: 'CC1', name: 'Khoan', quantity: 3, amount: 1200, reason: '' },
        { kind: 'out', date: '2026-06-05', docCode: '', code: 'CC1', name: 'Khoan', quantity: 1, amount: 400, reason: 'Hỏng' },
      ],
    }] };
    const s = placeBookSpec(d, d.books[0]);
    expect(widths(s).every((n) => n === s.columns.length)).toBe(true);
    expect(s.rows[0].cells.slice(4, 7)).toEqual(['3', 400, 1200]);
    expect(s.rows[1].cells.slice(8, 12)).toEqual(['05/06/2026', 'Hỏng', '1', 400]);
  });

  it('S11: ghép nguyên giá và hao mòn theo dòng, kể cả hao mòn trước khi ghi sổ', () => {
    const d: AssetCardView = {
      id: 'a', code: 'TS1', name: 'Xe', usageStartDate: '2024-01-01', usefulLifeMonths: 60, costs: [{ date: '2024-01-01', reason: 'Nguyên giá ban đầu', cost: 100 }],
      openingAccumulated: 20, years: [{ year: '2025', amount: 20, total: 40 }],
    };
    expect(assetCardRows(d)).toEqual([
      { code: '', date: '01/01/2024', reason: 'Nguyên giá ban đầu', cost: 100, year: 'Trước khi ghi sổ', amount: 20, total: 20 },
      { code: '', date: '', reason: '', cost: null, year: '2025', amount: 20, total: 40 },
    ]);
  });
});
