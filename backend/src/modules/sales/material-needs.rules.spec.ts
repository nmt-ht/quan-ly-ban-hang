import { allocate, buyQuantity, daysBefore, type MaterialDemand } from './material-needs.rules.js';
import { planJobs, workingDays } from './production-schedule.rules.js';

const d = (id: string, needs: Record<string, number>): MaterialDemand => ({ id, needs: new Map(Object.entries(needs)) });

describe('nhu cầu vật tư', () => {
  it('lệnh đứng trước lấy tồn trước, rồi hàng về sớm, rồi hàng chưa hẹn ngày, còn lại là thiếu', () => {
    const r = allocate(
      [d('a', { go: 8 }), d('b', { go: 8 }), d('c', { go: 8 }), d('e', { go: 8 })], new Map([['go', 10]]),
      [{ productId: 'go', date: null, quantity: 5 }, { productId: 'go', date: '2027-01-09', quantity: 4 }, { productId: 'go', date: '2027-01-05', quantity: 4 }],
    );
    expect(r.map((x) => [x.status, x.ready])).toEqual([['DU', null], ['CHO_HANG', '2027-01-09'], ['THIEU', '2027-01-09'], ['THIEU', null]]);
    expect(r[1].lines[0]).toMatchObject({ fromStock: 2, dated: 6, undated: 0, short: 0 });
    expect([r[2].lines[0], r[3].lines[0]].map((l) => [l.dated, l.undated, l.short])).toEqual([[2, 5, 1], [0, 0, 8]]);
    expect(r.flatMap((x) => x.lines).reduce((s, l) => s + l.short, 0)).toBe(32 - 10 - 13);
  });

  it('ngày đủ vật tư là ngày món về muộn nhất; tồn âm coi như hết; lệnh không có định mức là đủ', () => {
    const r = allocate([d('a', { go: 1, son: 2 }), d('b', {})], new Map([['go', -5]]), [{ productId: 'go', date: '2027-01-05', quantity: 1 }, { productId: 'son', date: '2027-01-20', quantity: 2 }]);
    expect(r.map((x) => [x.status, x.ready])).toEqual([['CHO_HANG', '2027-01-20'], ['DU', null]]);
  });

  it('số nên mua gồm mức tối thiểu, chỉ khi sản xuất thiếu', () => {
    expect(buyQuantity({ need: 10, stock: 4, incoming: 2, min: 3, short: 4 })).toBe(7);
    expect(buyQuantity({ need: 10.2, stock: -4, incoming: 0, min: 0, short: 10.2 })).toBe(11);
    expect(buyQuantity({ need: 4, stock: 5, incoming: 0, min: 3, short: 0 })).toBe(0);
    expect(daysBefore('2027-01-03', 5)).toBe('2026-12-29');
  });

  it('lịch: chờ hàng về rồi mới bắt đầu, lệnh sau dùng được giờ trống', () => {
    const days = workingDays('2027-01-04', 20, { workdays: [1, 2, 3, 4, 5, 6, 7], holidays: new Set() });
    const step = { name: 'Cắt', team: 'T', remaining: 8, minutes: 60, days: 0 };
    const job = (id: string, notBefore: string | null) => ({ id, code: id, quantity: 8, urgent: false, needed: null, notBefore, steps: [step] });
    const r = planJobs([job('a', '2027-01-08'), job('b', null)], new Map([['t', 8]]), days).jobs;
    expect(r.map((x) => [x.id, x.steps[0].start, x.finish, x.heldBy])).toEqual([['a', '2027-01-08', '2027-01-08', null], ['b', '2027-01-04', '2027-01-04', null]]);
    expect(planJobs([job('a', '2029-01-01')], new Map([['t', 8]]), days).jobs[0].finish).toBeNull();
  });
});
