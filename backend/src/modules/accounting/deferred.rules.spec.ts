import { describe, expect, it } from 'vitest';
import { dueRevenue, lastPeriod } from './deferred.rules.js';

const item = (recognized = 0) => ({ amount: 1_000_000, months: 3, startPeriod: '2026-11', recognized });

describe('doanh thu nhận trước', () => {
  it('chia đều, tháng cuối hết đúng số tiền', () => {
    expect(dueRevenue(item(), '2026-10')).toBe(0);
    expect(dueRevenue(item(), '2026-11')).toBe(333_333);
    expect(dueRevenue(item(333_333), '2026-12')).toBe(333_334);
    expect(dueRevenue(item(666_667), '2027-01')).toBe(333_333);
    expect(dueRevenue(item(1_000_000), '2027-02')).toBe(0);
  });

  it('bỏ sót một tháng thì tháng sau ghi bù; chạy lại tháng cũ không ghi thêm', () => {
    expect(dueRevenue(item(333_333), '2027-01')).toBe(666_667);
    expect(dueRevenue(item(1_000_000), '2026-12')).toBe(0);
  });

  it('kỳ cuối', () => {
    expect(lastPeriod('2026-11', 3)).toBe('2027-01');
    expect(lastPeriod('2026-01', 12)).toBe('2026-12');
  });
});
