import { describe, expect, it } from 'vitest';
import { BoardRow } from '../../core/models/production-step.models';
import { NO_TEAM, blankStep, byTeam, moveStep, parseCount, stepsPayload } from './production-step.rules';

describe('công đoạn sản xuất', () => {
  it('bỏ dòng trống, giữ mã công đoạn đã có; đơn giá bỏ trống = 0', () => {
    expect(stepsPayload([{ ...blankStep(), id: 'a', name: ' Cắt ', team: 'Tổ 1' }, blankStep(), { ...blankStep(), days: 2 }])).toEqual([
      { id: 'a', name: 'Cắt', team: 'Tổ 1', days: 0, minutes: 0, unitPrice: 0 }, { id: undefined, name: '', team: undefined, days: 2, minutes: 0, unitPrice: 0 },
    ]);
  });

  it('đổi chỗ dòng, đứng yên ở hai đầu', () => {
    expect(moveStep([1, 2, 3], 1, -1)).toEqual([2, 1, 3]);
    expect(moveStep([1, 2, 3], 2, 1)).toEqual([1, 2, 3]);
  });

  it('số gõ tay: dấu phẩy, bỏ trống, chữ', () => {
    expect([parseCount('1,5'), parseCount('')]).toEqual([1.5, 0]);
    expect(() => parseCount('abc')).toThrow();
    expect(() => parseCount('-1')).toThrow();
  });

  it('gom theo tổ: tổ có việc trễ trước, trong tổ việc trễ rồi đến hạn gần', () => {
    const r = (orderCode: string, team: string | undefined, late: boolean, dueDate?: string) => ({ orderCode, team, late, dueDate }) as BoardRow;
    const g = byTeam([r('1', 'Cắt', false, '2027-01-05'), r('2', undefined, true, '2026-12-01'), r('3', 'Cắt', false, '2027-01-02')]);
    expect(g.map((x) => [x.team, x.late, x.rows.map((y) => y.orderCode)])).toEqual([[NO_TEAM, 1, ['2']], ['Cắt', 0, ['3', '1']]]);
  });
});
