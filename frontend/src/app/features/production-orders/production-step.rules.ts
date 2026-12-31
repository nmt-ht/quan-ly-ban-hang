import { BoardRow, RoutingStep, StepDraft } from '../../core/models/production-step.models';

export const blankStep = (): StepDraft => ({ name: '', team: '', days: null, minutes: null, unitPrice: null });

export const draftOf = (s: RoutingStep & { id?: string }): StepDraft => ({ id: s.id, name: s.name, team: s.team ?? '', days: s.days || null, minutes: s.minutes || null, unitPrice: s.unitPrice ?? null });

/** Dòng trống hẳn thì bỏ; dòng có dữ liệu mà thiếu tên thì để máy chủ báo. Ô đơn giá bỏ trống = 0; người không xem được đơn giá thì máy chủ bỏ qua số này. */
export function stepsPayload(steps: StepDraft[]) {
  return steps
    .filter((s) => s.name.trim() || s.team.trim() || s.days || s.minutes || s.unitPrice)
    .map((s) => ({ id: s.id, name: s.name.trim(), team: s.team.trim() || undefined, days: s.days ?? 0, minutes: s.minutes ?? 0, unitPrice: s.unitPrice ?? 0 }));
}

/** Đổi chỗ dòng i với dòng trên (−1) hoặc dưới (+1). */
export function moveStep<T>(list: T[], i: number, by: -1 | 1): T[] {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Số gõ trong hộp thoại, dấu phẩy là dấu thập phân; bỏ trống = 0. */
export function parseCount(text: string): number {
  const n = Number((text ?? '').trim().replace(',', '.') || 0);
  if (!Number.isFinite(n) || n < 0) throw new Error('Số lượng phải là số, không âm.');
  return n;
}

export const NO_TEAM = 'Chưa phân tổ';

/** Việc của xưởng gom theo tổ, tổ nào trễ lên trước; trong tổ, việc trễ rồi đến hạn gần. */
export function byTeam(rows: BoardRow[]): { team: string; rows: BoardRow[]; late: number }[] {
  const groups = new Map<string, BoardRow[]>();
  for (const r of rows) groups.set(r.team || NO_TEAM, [...(groups.get(r.team || NO_TEAM) ?? []), r]);
  const due = (r: BoardRow) => r.dueDate ?? r.neededByDate ?? '9999';
  return [...groups]
    .map(([team, list]) => ({ team, late: list.filter((r) => r.late).length, rows: [...list].sort((a, b) => Number(b.late) - Number(a.late) || due(a).localeCompare(due(b)) || a.orderCode.localeCompare(b.orderCode)) }))
    .sort((a, b) => Number(b.late > 0) - Number(a.late > 0) || a.team.localeCompare(b.team, 'vi'));
}
