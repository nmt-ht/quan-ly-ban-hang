/** Xếp lịch sản xuất theo năng lực tổ: lệnh nào trước lấy giờ của tổ trước, công đoạn sau chỉ bắt đầu khi công đoạn trước xong. */

export interface PlanStep {
  name: string;
  team: string | null;
  /** Số còn phải làm. */
  remaining: number;
  /** Phút công cho 1 đơn vị. */
  minutes: number;
  /** Số ngày dự kiến cho cả lệnh, dùng khi không có phút công hoặc tổ chưa khai năng lực. */
  days: number;
}
/** `notBefore`: chưa đủ vật tư trước ngày này nên chưa bắt đầu được. */
export interface PlanJob { id: string; quantity: number; urgent: boolean; needed: string | null; code: string; steps: PlanStep[]; notBefore?: string | null }
export interface PlanCalendar { workdays: number[]; holidays: Set<string> }

export interface PlannedStep { name: string; team: string | null; start: string; end: string; hours: number; waitDays: number }
export interface PlannedJob {
  id: string;
  /** null = quá tầm xếp lịch (hơn hai năm). */
  finish: string | null;
  late: boolean;
  steps: PlannedStep[];
  /** Tổ khiến lệnh phải chờ lâu nhất. */
  heldBy: { team: string; days: number } | null;
  /** Thông tin còn thiếu làm ngày dự kiến kém tin cậy. */
  gaps: string[];
}
export interface TeamSlot { team: string; day: string; jobId: string; step: string; hours: number }

const EPS = 1e-6;
/** Khoảng hai năm ngày làm việc. */
export const HORIZON = 600;

/** So tên tổ không phân biệt hoa thường và khoảng trắng thừa. */
export const teamKey = (name: string | null | undefined) => (name ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi').normalize('NFC');

/** `count` ngày làm việc tính từ `from` (kể cả). */
export function workingDays(from: string, count: number, cal: PlanCalendar): string[] {
  const out: string[] = [];
  let t = Date.parse(from);
  for (let guard = 0; out.length < count && guard < count * 7 + 1000; guard++, t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10), weekday = new Date(t).getUTCDay() || 7;
    if (cal.workdays.includes(weekday) && !cal.holidays.has(day)) out.push(day);
  }
  return out;
}

/** Số mỗi công đoạn còn phải làm: đủ số của lệnh cộng phần các công đoạn sau đã làm hỏng, trừ số đã đạt. */
export function remainingOf(quantity: number, steps: { done: number; scrap: number }[]): number[] {
  return steps.map((s, i) => Math.max(0, quantity + steps.slice(i + 1).reduce((n, x) => n + x.scrap, 0) - s.done));
}

/** Gấp trước, rồi đến ngày khách cần sớm hơn; không hẹn ngày thì sau cùng. */
export const byPriority = (a: PlanJob, b: PlanJob) =>
  Number(b.urgent) - Number(a.urgent) || (a.needed ?? '9999').localeCompare(b.needed ?? '9999') || a.code.localeCompare(b.code);

/**
 * Xếp lần lượt từng lệnh theo thứ tự ưu tiên. `capacity`: giờ công mỗi ngày của tổ, khoá là teamKey. Cả tổ dồn vào một việc rồi mới sang việc
 * kế; vị trí trong ngày của lệnh là số lẻ (1,5 = giữa ngày làm việc thứ hai) để hai công đoạn ngắn nối nhau được trong một ngày.
 */
export function planJobs(jobs: PlanJob[], capacity: Map<string, number>, days: string[]): { jobs: PlannedJob[]; slots: TeamSlot[] } {
  const used = new Map<string, number[]>();
  const slots: TeamSlot[] = [];
  const planned = [...jobs].sort(byPriority).map((job): PlannedJob => {
    const from = job.notBefore ? days.findIndex((d) => d >= job.notBefore!) : 0;
    let pos = Math.max(0, from), last = pos, beyond = from < 0;
    const steps: PlannedStep[] = [], gaps = new Set<string>();
    let held: PlannedJob['heldBy'] = null;
    for (const s of job.steps) {
      if (beyond) break;
      if (s.remaining <= EPS) continue;
      const key = teamKey(s.team), cap = capacity.get(key) ?? 0, hours = (s.remaining * s.minutes) / 60;
      const ready = Math.floor(pos + EPS);
      let first = ready;
      if (hours > EPS && cap > EPS) {
        const load = used.get(key) ?? [];
        used.set(key, load);
        first = -1;
        for (let need = hours; need > EPS;) {
          const d = Math.floor(pos + EPS);
          if (d >= days.length) { beyond = true; break; }
          const at = Math.max(0, pos - d), busy = load[d] ?? 0;
          const take = Math.min(need, cap - busy, cap * (1 - at));
          if (take <= EPS) { pos = d + 1; continue; }
          if (first < 0) first = d;
          load[d] = busy + take;
          slots.push({ team: s.team!.trim(), day: days[d], jobId: job.id, step: s.name, hours: take });
          pos = d + Math.max(at, busy / cap) + take / cap;
          last = Math.max(last, d);
          need -= take;
        }
        if (beyond) break;
        if (first - ready > (held?.days ?? 0)) held = { team: s.team!.trim(), days: first - ready };
      } else {
        if (hours > EPS) gaps.add(s.team ? `${s.team.trim()} chưa khai số người` : `${s.name} chưa phân tổ`);
        else if (!s.days) gaps.add(`${s.name} chưa có định mức thời gian`);
        pos += s.days * Math.min(1, s.remaining / (job.quantity || 1));
        const end = Math.max(0, Math.ceil(pos - EPS) - 1);
        first = Math.min(first, end); // việc không tốn ngày nào thì nằm trong ngày công đoạn trước xong
        if (end >= days.length) { beyond = true; break; }
        last = Math.max(last, end);
      }
      steps.push({ name: s.name, team: s.team, start: days[first], end: days[last], hours: cap > EPS ? hours : 0, waitDays: Math.max(0, first - ready) });
    }
    const finish = beyond ? null : days[last] ?? null;
    return { id: job.id, finish, late: !!job.needed && (!finish || finish > job.needed), steps, heldBy: held, gaps: [...gaps] };
  });
  return { jobs: planned, slots };
}
