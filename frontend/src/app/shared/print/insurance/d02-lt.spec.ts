import { describe, expect, it } from 'vitest';
import { InsuranceDeclarationLine } from '../../../core/models/insurance.models';
import { D02_COLUMNS, d02Cells } from './d02-lt';

describe('D02-LT', () => {
  const line: InsuranceDeclarationLine = {
    employeeId: 'e', code: 'NV1', name: 'An', kind: 'GIAM_THAI_SAN', salary: 10_000_000, fromMonth: '2026-03', toMonth: '2026-08', missing: [],
    jobTitle: 'Thợ may', workplace: 'Xã A', laborContract: 'CO_THOI_HAN', contractDate: '2025-01-15',
  };
  const at = (cells: (string | number)[], mark: string) => cells[D02_COLUMNS.findIndex((c) => c.mark === mark)];

  it('đủ 21 cột A, B, 1–19; mỗi ô vào đúng cột', () => {
    expect(D02_COLUMNS.map((c) => c.mark)).toEqual(['A', 'B', ...Array.from({ length: 19 }, (_, i) => String(i + 1))]);
    const c = d02Cells(line, 0);
    expect(c).toHaveLength(21);
    expect(['A', '3', '4', '10', '11', '13', '14', '15', '18'].map((m) => at(c, m))).toEqual(['1', 'Thợ may. Xã A', 10_000_000, '', 'x', '', '03/2026', '08/2026', 'Nghỉ thai sản']);
  });

  it('cột 13: ngày của lần báo; tăng mới chưa ghi ngày thì lấy ngày hợp đồng, loại khác để trống', () => {
    expect(at(d02Cells({ ...line, effectiveDate: '2026-03-01' }, 0), '13')).toBe('01/03/2026');
    expect(at(d02Cells({ ...line, kind: 'TANG_MOI' }, 0), '13')).toBe('15/01/2025');
  });
});
