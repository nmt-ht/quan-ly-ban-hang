import { describe, expect, it } from 'vitest';
import { RatioInput, buildRatios } from './ratios.rules.js';

const now: RatioInput = {
  closing: { '100': 600, '110': 100, '131': 200, '140': 300, '300': 1000, '400': 400, '410': 300, '411': 100, '500': 600 },
  opening: { '131': 100, '140': 100, '300': 800, '411': 100, '500': 400 }, income: { '10': 1500, '11': 1000, '20': 500, '23': 20, '50': 80, '60': 60 }, days: 100,
};
const none: RatioInput = { closing: {}, opening: {}, income: {}, days: 100 };
const get = (rows: ReturnType<typeof buildRatios>, key: string) => rows.find((r) => r.key === key)!;

describe('chỉ số tài chính', () => {
  it('tính theo công thức ghi cạnh chỉ số', () => {
    const rows = buildRatios(now, none);
    const v = (key: string) => get(rows, key).value;
    expect([v('current'), v('quick'), v('cash')]).toEqual([2, 1, 0.33]);
    expect([v('debt'), v('leverage'), v('interest')]).toEqual([40, 0.67, 5]);
    expect([v('gross'), v('net'), v('roa'), v('roe')]).toEqual([33.33, 4, 6.67, 12]);
    // tồn bình quân 200 trên giá vốn 10/ngày; phải thu bình quân 150 trên doanh thu 15/ngày; phải trả bình quân 100
    expect([v('turns'), v('stockDays'), v('collectDays'), v('payDays'), v('cycle')]).toEqual([5, 20, 10, 10, 20]);
  });

  it('mẫu số bằng 0 hoặc âm thì để trống, không ra số vô nghĩa', () => {
    expect(buildRatios(none, none).every((r) => r.value === null && r.prior === null)).toBe(true);
    expect(get(buildRatios({ ...now, closing: { ...now.closing, '500': -10 } }, none), 'leverage').value).toBeNull();
  });
});
