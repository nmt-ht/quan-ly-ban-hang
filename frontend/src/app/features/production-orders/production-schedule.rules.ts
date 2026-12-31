import { CapacityInput, TeamDay, WorkshopCapacity } from '../../core/models/production-schedule.models';

/** Số ngày lịch từ a đến b; âm = b trước a. */
export const dayGap = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** So ngày dự kiến xong với ngày khách cần. */
export function slackText(finish: string | undefined, needed: string | undefined): string {
  if (!finish) return needed ? 'Trễ hơn hai năm' : 'Hơn hai năm';
  if (!needed) return 'Không hẹn ngày';
  const d = dayGap(finish, needed);
  return d < 0 ? `Trễ ${-d} ngày` : d ? `Sớm ${d} ngày` : 'Vừa kịp';
}

export const loadPercent = (day: TeamDay, capacity: number) => (capacity ? Math.round((day.hours / capacity) * 100) : 0);

export interface TeamDraft { name: string; workers: number | null; hours: number | null }
export interface CapacityDraft { teams: TeamDraft[]; workdays: number[]; holidays: { date: string; name: string }[] }

/** Bảng sửa năng lực: tổ đã khai, rồi tổ có trong công đoạn mà chưa khai (để trống số người). */
export const capacityDraft = (c: WorkshopCapacity): CapacityDraft => ({
  teams: [...c.teams, ...c.missing.map((name) => ({ name, workers: null, hours: 8 }))], workdays: [...c.workdays], holidays: c.holidays.map((h) => ({ date: h.date, name: h.name ?? '' })),
});

/** Tổ chưa điền số người và ngày nghỉ chưa chọn ngày thì chưa lưu. */
export const capacityPayload = (d: CapacityDraft): CapacityInput => ({
  teams: d.teams.filter((t) => t.workers).map((t) => ({ name: t.name.trim(), workers: t.workers!, hours: t.hours ?? 0 })),
  workdays: d.workdays, holidays: d.holidays.filter((h) => h.date).map((h) => ({ date: h.date, name: h.name.trim() })),
});
