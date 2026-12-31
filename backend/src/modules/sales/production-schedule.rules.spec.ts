import { byPriority, planJobs, remainingOf, teamKey, workingDays, type PlanJob, type PlanStep } from './production-schedule.rules.js';

const cal = { workdays: [1, 2, 3, 4, 5, 6], holidays: new Set(['2027-01-01']) };
const days = workingDays('2026-12-31', 30, cal); // T5 31/12, (nghỉ 1/1), T7 2/1, T2 4/1, 5/1…
const step = (name: string, team: string | null, remaining: number, minutes: number, d = 0): PlanStep => ({ name, team, remaining, minutes, days: d });
const job = (id: string, steps: PlanStep[], x: Partial<PlanJob> = {}): PlanJob => ({ id, code: id, quantity: 10, urgent: false, needed: null, steps, ...x });
const cap = new Map([[teamKey('Tổ cắt'), 8], [teamKey('Tổ ráp'), 16]]);
const plan = (...jobs: PlanJob[]) => planJobs(jobs, cap, days);
const of = (r: ReturnType<typeof plan>, id: string) => r.jobs.find((x) => x.id === id)!;

describe('xếp lịch sản xuất', () => {
  it('ngày làm việc bỏ Chủ nhật và ngày nghỉ', () => {
    expect(days.slice(0, 4)).toEqual(['2026-12-31', '2027-01-02', '2027-01-04', '2027-01-05']);
    expect(workingDays('2027-01-01', 1, { workdays: [], holidays: new Set() })).toEqual([]);
  });

  it('số còn phải làm gồm phần làm bù của hàng hỏng ở công đoạn sau', () => {
    expect(remainingOf(10, [{ done: 10, scrap: 0 }, { done: 4, scrap: 1 }, { done: 0, scrap: 0 }])).toEqual([1, 6, 10]);
    expect(remainingOf(10, [{ done: 12, scrap: 0 }])).toEqual([0]);
  });

  it('hai công đoạn ngắn nối nhau trong một ngày; việc dài tràn sang ngày sau', () => {
    const a = of(plan(job('a', [step('Cắt', 'Tổ cắt', 10, 24), step('Ráp', 'tổ  ráp', 10, 48)])), 'a'); // 4 giờ cắt, 8 giờ công ráp = nửa ngày
    expect([a.finish, a.gaps]).toEqual(['2026-12-31', []]);
    const b = of(plan(job('b', [step('Cắt', 'Tổ cắt', 10, 60), step('Ráp', 'Tổ ráp', 10, 48)])), 'b'); // 10 giờ cắt
    expect(b.steps.map((s) => [s.start, s.end])).toEqual([['2026-12-31', '2027-01-02'], ['2027-01-02', '2027-01-02']]);
  });

  it('lệnh trước chiếm giờ của tổ: lệnh sau chờ, ghi rõ chờ tổ nào; không vượt năng lực ngày nào', () => {
    const r = plan(job('a', [step('Cắt', 'Tổ cắt', 10, 96)], { needed: '2027-01-02' }), job('b', [step('Cắt', 'Tổ cắt', 10, 48)], { needed: '2027-01-03' }));
    expect([of(r, 'a').finish, of(r, 'a').late]).toEqual(['2027-01-02', false]);
    expect(of(r, 'b')).toMatchObject({ finish: '2027-01-04', late: true, heldBy: { team: 'Tổ cắt', days: 2 } });
    const byDay = new Map<string, number>();
    for (const s of r.slots) byDay.set(s.day, (byDay.get(s.day) ?? 0) + s.hours);
    expect(Math.max(...byDay.values())).toBeLessThanOrEqual(8);
    expect(r.slots.reduce((n, s) => n + s.hours, 0)).toBeCloseTo(24);
  });

  it('ưu tiên: gấp, rồi ngày cần, không hẹn sau cùng', () => {
    const l = [job('c', []), job('b', [], { needed: '2027-02-01' }), job('d', [], { urgent: true }), job('a', [], { needed: '2027-03-01' })];
    expect(l.sort(byPriority).map((x) => x.id)).toEqual(['d', 'b', 'a', 'c']);
  });

  it('thiếu năng lực hoặc định mức: tạm tính theo số ngày và nêu chỗ thiếu', () => {
    const r = of(plan(job('a', [step('Sơn', 'Tổ sơn', 5, 30, 4), step('Phơi', null, 10, 0, 1), step('Gói', null, 10, 0)])), 'a');
    expect(r.finish).toBe('2027-01-04'); // còn nửa số lượng: 2 ngày sơn, 1 ngày phơi
    expect(r.gaps).toEqual(['Tổ sơn chưa khai số người', 'Gói chưa có định mức thời gian']);
  });

  it('đã làm xong hết thì xong hôm nay; quá tầm xếp lịch thì không có ngày và coi là trễ', () => {
    expect(of(plan(job('a', [step('Cắt', 'Tổ cắt', 0, 60)])), 'a').finish).toBe('2026-12-31');
    expect(of(plan(job('a', [step('Cắt', 'Tổ cắt', 1000, 60)], { needed: '2027-06-01' })), 'a')).toMatchObject({ finish: null, late: true });
  });
});
