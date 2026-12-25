import { describe, expect, it } from 'vitest';
import { buildForecast, occurrences, payableItems, periods, receivableItems } from './cash-forecast.rules.js';

const T = '2026-01-14'; // thứ Tư

describe('Dự báo dòng tiền', () => {
  it('khoản lặp hằng tháng: ngày 31 rơi vào cuối tháng ngắn, dừng đúng hạn', () => {
    expect(occurrences({ date: '2025-10-31', monthly: true }, T, '2026-04-30')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    expect(occurrences({ date: '2025-12-05', monthly: true, untilDate: '2026-02-05' }, T, '2026-06-30')).toEqual(['2026-02-05']);
    expect(occurrences({ date: '2026-01-14', monthly: false }, T, '2026-06-30')).toEqual([T]);
    expect(occurrences({ date: '2026-01-13', monthly: false }, T, '2026-06-30')).toEqual([]);
  });

  it('chia kỳ theo tuần và tháng, không hở và không trùng ngày', () => {
    expect(periods(T, '2026-02-01', 'week')).toEqual([{ from: T, to: '2026-01-18' }, { from: '2026-01-19', to: '2026-01-25' }, { from: '2026-01-26', to: '2026-02-01' }]);
    expect(periods('2026-01-18', '2026-01-19', 'week')).toEqual([{ from: '2026-01-18', to: '2026-01-18' }, { from: '2026-01-19', to: '2026-01-19' }]); // Chủ nhật
    expect(periods(T, '2026-03-10', 'month').map((p) => p.to)).toEqual(['2026-01-31', '2026-02-28', '2026-03-10']);
    expect(periods(T, '2026-01-16', 'day')).toHaveLength(3);
  });

  const debtor = { code: 'KH1', name: 'An', items: [{ ref: 'DH1', dueDate: '2026-01-01', amount: 300 }, { ref: 'DH2', dueDate: '2026-01-10', amount: 200 }, { ref: 'DH3', dueDate: '2026-01-20', amount: 100 }] };

  it('nợ quá hạn chỉ vào dự báo khi có ngày hẹn, tối đa số đã hẹn', () => {
    const none = receivableItems(debtor, T);
    expect([none.items.map((i) => [i.ref, i.date, i.amount]), none.unscheduled]).toEqual([[['DH3', '2026-01-20', 100]], 500]);
    const promised = receivableItems(debtor, T, { date: '2026-01-25', amount: 350, basis: 'HEN' });
    expect(promised.items.map((i) => [i.ref, i.date, i.amount])).toEqual([['DH1', '2026-01-25', 300], ['DH2', '2026-01-25', 50], ['DH3', '2026-01-20', 100]]);
    expect(promised.unscheduled).toBe(150);
    expect(receivableItems(debtor, T, { date: '2026-01-25', amount: null, basis: 'HEN' }).unscheduled).toBe(0);
  });

  it('số dư luỹ kế, ngày thấp nhất và ngày đầu tiên thiếu tiền', () => {
    const supplier = { code: 'NCC1', name: 'Bình', items: [{ ref: 'DN1', dueDate: '2026-01-02', amount: 50 }, { ref: 'DN2', dueDate: '2026-01-19', amount: 120 }] };
    const items = [...receivableItems(debtor, T).items, ...payableItems(supplier, T), { date: '2026-02-05', group: 'KHAC' as const, amount: -30, basis: 'TU_NHAP' as const, ref: 'x', name: 'Lương' }];
    const f = buildForecast(100, items, T, '2026-01-25', 'week');
    // Hôm nay trả nợ quá hạn 50 → 50; 19/1 trả 120 → −70; 20/1 thu 100 → 30. Khoản 5/2 ngoài khoảng.
    expect(f.buckets.map((b) => [b.receivable, b.payable, b.otherOut, b.closing])).toEqual([[0, 50, 0, 50], [100, 120, 0, 30]]);
    expect(f.lowest).toEqual({ date: '2026-01-19', balance: -70 }); // giữa tuần âm dù cuối tuần dương
    expect(f.firstNegative).toBe('2026-01-19');
    expect(f.closing).toBe(30);
  });
});
