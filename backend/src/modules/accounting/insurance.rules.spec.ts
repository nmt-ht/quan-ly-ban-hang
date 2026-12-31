import { describe, expect, it } from 'vitest';
import type { InsuranceChange } from '@prisma/client';
import { lineProblem, shiftMonth, stateAt, suggestChange } from './insurance.rules.js';

const line = (kind: InsuranceChange, fromMonth: string, salary = 10, jobTitle: string | null = 'Thợ') => ({ kind, fromMonth, salary, jobTitle });
const work = { sickDays: 0, unpaidDays: 0, isActive: true };
const runs = (...bases: number[]) => bases.map((base, i) => ({ period: shiftMonth('2026-03', -1 - i), base })); // 2026-02, 2026-01, 2025-12 …

describe('báo tăng, giảm bảo hiểm', () => {
  it('lùi, tới tháng qua năm', () => {
    expect([shiftMonth('2026-01', -1), shiftMonth('2025-12', 1), shiftMonth('2026-03', -24)]).toEqual(['2025-12', '2026-01', '2024-03']);
  });

  it('tình trạng tại một tháng lấy dòng áp dụng gần nhất', () => {
    const l = [line('TANG_MOI', '2026-01'), line('DIEU_CHINH_LUONG', '2026-03', 12), line('GIAM_THAI_SAN', '2026-05', 12)];
    expect(stateAt(l, '2025-12')).toBeNull();
    expect(stateAt(l, '2026-04')).toMatchObject({ insured: true, salary: 12, since: '2026-03' });
    expect(stateAt(l, '2026-05')).toMatchObject({ insured: false, salary: 12 });
  });

  it('khớp thì không gợi ý; đã báo cho tháng sau thì thôi', () => {
    expect(suggestChange([line('TANG_MOI', '2026-01')], '2026-03', 10, 'Thợ', work, [])).toBeNull();
    expect(suggestChange([], '2026-03', 0, null, work, [])).toBeNull();
    expect(suggestChange([line('TANG_MOI', '2026-04')], '2026-03', 10, 'Thợ', work, [])).toBeNull();
  });

  it('tăng mới, đi làm lại, tuyển lại', () => {
    expect(suggestChange([], '2026-03', 10, null, work, [])).toMatchObject({ kind: 'TANG_MOI', salary: 10, previousSalary: null, fromMonth: '2026-03' });
    const paused = [line('TANG_MOI', '2025-01'), line('GIAM_OM_DAU', '2026-02')];
    expect(suggestChange(paused, '2026-03', 10, null, work, runs(0, 10))).toMatchObject({ kind: 'TANG_LAI', fromMonth: '2026-03' });
    const quit = [line('TANG_MOI', '2025-01'), line('GIAM_NGHI_VIEC', '2026-02')];
    expect(suggestChange(quit, '2026-03', 10, null, work, runs(0))).toMatchObject({ kind: 'TANG_MOI' });
  });

  it('tháng trước đã lệch mà chưa báo: áp dụng từ tháng đầu tiên lệch', () => {
    expect(suggestChange([], '2026-03', 10, null, work, runs(10, 10, 0))).toMatchObject({ kind: 'TANG_MOI', fromMonth: '2026-01' });
    const l = [line('TANG_MOI', '2025-01')];
    expect(suggestChange(l, '2026-03', 12, null, work, runs(12, 10))).toMatchObject({ kind: 'DIEU_CHINH_LUONG', salary: 12, previousSalary: 10, fromMonth: '2026-02' });
    expect(suggestChange(l, '2026-03', 0, null, { ...work, isActive: false }, runs(0, 0, 10))).toMatchObject({ kind: 'GIAM_NGHI_VIEC', salary: 10, fromMonth: '2026-01' });
    // Tháng 1 không có bảng lương: không đoán xa hơn tháng 2.
    expect(suggestChange([], '2026-03', 10, null, work, [{ period: '2026-02', base: 10 }, { period: '2025-12', base: 10 }])).toMatchObject({ fromMonth: '2026-02' });
  });

  it('lý do giảm theo bảng công; đổi chức danh', () => {
    const l = [line('TANG_MOI', '2025-01')];
    const kind = (a: object) => suggestChange(l, '2026-03', 0, null, { ...work, ...a }, [])!.kind;
    expect([kind({ sickDays: 20 }), kind({ unpaidDays: 20 }), kind({ sickDays: 20, isActive: false }), kind({})]).toEqual(['GIAM_OM_DAU', 'GIAM_KHONG_LUONG', 'GIAM_NGHI_VIEC', 'GIAM_KHAC']);
    expect(suggestChange(l, '2026-03', 10, 'Tổ trưởng', work, [])).toMatchObject({ kind: 'DIEU_CHINH_CHUC_DANH' });
    expect(suggestChange([line('TANG_MOI', '2025-01', 10, null)], '2026-03', 10, 'Tổ trưởng', work, [])).toBeNull();
  });

  it('dòng báo không hợp lệ', () => {
    const l = [line('TANG_MOI', '2026-02')];
    expect(lineProblem(l, { kind: 'TANG_LAI', fromMonth: '2026-03' })).toContain('đang tham gia');
    expect(lineProblem([], { kind: 'GIAM_OM_DAU', fromMonth: '2026-03' })).toContain('chưa tham gia');
    expect(lineProblem(l, { kind: 'GIAM_OM_DAU', fromMonth: '2026-01' })).toContain('02/2026');
    expect(lineProblem(l, { kind: 'GIAM_OM_DAU', fromMonth: '2026-03', toMonth: '2026-02' })).toContain('tháng kết thúc');
    expect(lineProblem(l, { kind: 'GIAM_OM_DAU', fromMonth: '2026-03', toMonth: '2026-04' })).toBeNull();
  });
});
