import { describe, expect, it } from 'vitest';
import { buildForecast, interestPlan, occurrences, openOrderItems, payableItems, periods, receivableItems } from './cash-forecast.rules.js';

const T = '2026-01-14'; // thứ Tư

describe('Dự báo dòng tiền', () => {
  it('đơn hàng chưa giao: ngày đã qua tính hôm nay, tiền trả trước trừ đơn sớm nhất trước', () => {
    const p = { code: 'KH1', name: 'A', prepaid: 150, orders: [{ ref: 'DH2', date: '2026-02-01', amount: 200 }, { ref: 'DH1', date: '2026-01-01', amount: 100 }, { ref: 'DH3', date: '2026-03-01', amount: 0 }] };
    expect(openOrderItems(p, 1, T)).toEqual([{ group: 'PHAI_THU', name: 'KH1 A', ref: 'DH2', amount: 150, date: '2026-02-01', basis: 'DON_HANG' }]);
    expect(openOrderItems({ ...p, prepaid: 0 }, -1, T).map((i) => [i.ref, i.date, i.amount, i.group])).toEqual([['DH1', T, -100, 'PHAI_TRA'], ['DH2', '2026-02-01', -200, 'PHAI_TRA']]);
  });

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

  it('lãi vay: trả hằng tháng thì chia theo ngày trả lãi, không thì dồn vào ngày đáo hạn; quá hạn thì hôm nay', () => {
    const loan = { startDate: '2026-01-01', dueDate: '2026-04-15', openingPrincipal: 0, openingDate: null, entries: [{ kind: 'GIAI_NGAN' as const, date: '2026-01-01', principal: 365_000_000, interestTo: null }] };
    const plan = (x: { interestDay?: number; dueDate?: string; to?: string } = {}) => interestPlan({ ...loan, dueDate: x.dueDate ?? loan.dueDate }, { rate: 10, basis: 365, interestDay: x.interestDay ?? null }, T, x.to ?? '2026-06-30').map((i) => [i.date, i.amount]);
    expect(plan({ interestDay: 31 })).toEqual([['2026-01-31', 3_000_000], ['2026-02-28', 2_800_000], ['2026-03-31', 3_100_000], ['2026-04-15', 1_500_000]]);
    expect(plan()).toEqual([['2026-04-15', 10_400_000]]);
    expect(plan({ to: '2026-03-01' })).toEqual([]);
    expect(plan({ dueDate: '2026-01-10' })).toEqual([[T, 1_300_000]]);
  });
});
