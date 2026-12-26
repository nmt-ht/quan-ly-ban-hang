import { describe, expect, it } from 'vitest';
import { adjustmentLines, monthlyOf, monthsLeft } from './asset-adjustment.rules.js';

const asset = (x: object = {}) => ({ cost: 120, accumulated: 0, usefulLifeMonths: 12, depreciationBase: null, depreciationMonths: null, ...x });

describe('nâng cấp, đánh giá lại tài sản', () => {
  it('mức khấu hao tháng trước và sau điều chỉnh', () => {
    expect(monthlyOf(asset())).toBe(10);
    expect(monthlyOf(asset({ cost: 200, accumulated: 40, depreciationBase: 160, depreciationMonths: 8 }))).toBe(20);
  });
  it('số tháng còn lại, bỏ qua phần lẻ do làm tròn', () => {
    expect(monthsLeft(asset({ accumulated: 40 }))).toBe(8);
    expect(monthsLeft(asset({ accumulated: 120 }))).toBe(0);
    expect(monthsLeft(asset({ cost: 1_000_000, accumulated: 333_333, usefulLifeMonths: 3 }))).toBe(2);
  });
  it('bút toán cân cả hai chiều', () => {
    expect(adjustmentLines(50, 0, '2412')).toEqual([{ accountCode: '211', debit: 50 }, { accountCode: '2412', credit: 50 }]);
    expect(adjustmentLines(-30, 10, '811')).toEqual([{ accountCode: '211', credit: 30 }, { accountCode: '214', credit: 10 }, { accountCode: '811', debit: 40 }]);
    expect(adjustmentLines(0, -20, '711')).toEqual([{ accountCode: '214', debit: 20 }, { accountCode: '711', credit: 20 }]);
  });
});
