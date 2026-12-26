import { describe, expect, it } from 'vitest';
import { LoanShape, extremes, interestDue, interestFrom, loanState, longTermPrincipal, principalAt, principalMoves, yearAfter } from './loan.rules.js';

const loan = (x: Partial<LoanShape> = {}): LoanShape => ({ startDate: '2026-01-01', dueDate: '2026-12-31', openingPrincipal: 0, openingDate: null, entries: [], ...x });
const draw = (date: string, principal: number) => ({ kind: 'GIAI_NGAN' as const, date, principal, interestTo: null });
const pay = (date: string, principal: number, interestTo: string | null = null) => ({ kind: 'TRA_NO' as const, date, principal, interestTo });

describe('khế ước vay', () => {
  it('lãi tính theo dư gốc từng ngày: ngày giải ngân có lãi, ngày trả không', () => {
    const moves = principalMoves(loan({ entries: [draw('2026-01-01', 365_000_000), pay('2026-01-21', 165_000_000)] }));
    // 20 ngày × 365 triệu + 11 ngày × 200 triệu, 10%/năm
    expect(interestDue(moves, '2026-01-01', '2026-02-01', 10, 365)).toBe(Math.round((20 * 365_000_000 + 11 * 200_000_000) * 0.1 / 365));
    expect(interestDue(moves, '2026-01-01', '2026-01-11', 10, 365)).toBe(1_000_000);
    expect(interestDue(moves, '2026-01-01', '2026-01-11', 10, 360)).toBe(1_013_889);
    expect(interestDue(moves, '2026-02-01', '2026-02-01', 10, 365)).toBe(0);
  });

  it('giải ngân giữa khoảng thì chỉ tính lãi từ ngày đó', () => {
    const moves = principalMoves(loan({ entries: [draw('2026-01-11', 365_000_000)] }));
    expect(interestDue(moves, '2026-01-01', '2026-01-21', 10, 365)).toBe(1_000_000);
  });

  it('lãi lần sau tính từ ngày đã trả lãi đến; vay từ trước khi dùng phần mềm thì từ ngày ghi dư gốc', () => {
    expect(interestFrom(loan())).toBeNull();
    expect(interestFrom(loan({ entries: [draw('2026-01-05', 1), pay('2026-02-05', 0, '2026-02-05')] }))).toBe('2026-02-05');
    const old = loan({ startDate: '2024-06-01', openingPrincipal: 500, openingDate: '2025-12-31' });
    expect(interestFrom(old)).toBe('2025-12-31');
    expect(principalAt(principalMoves(old), '2025-12-30')).toBe(0);
    expect(principalAt(principalMoves(old), '2025-12-31')).toBe(500);
  });

  it('dư gốc thấp nhất và cao nhất theo thứ tự ngày, cùng ngày thì tiền vào trước', () => {
    expect(extremes(principalMoves(loan({ entries: [pay('2026-01-05', 100), draw('2026-01-05', 100)] })))).toEqual({ low: 0, high: 100 });
    expect(extremes(principalMoves(loan({ entries: [draw('2026-01-06', 100), pay('2026-01-05', 100)] })))).toEqual({ low: -100, high: 0 });
  });

  it('trạng thái', () => {
    expect(loanState(loan(), '2026-06-01')).toBe('CHUA_GIAI_NGAN');
    expect(loanState(loan({ entries: [draw('2026-01-05', 100)] }), '2026-06-01')).toBe('DANG_VAY');
    expect(loanState(loan({ entries: [draw('2026-01-05', 100)] }), '2027-01-01')).toBe('QUA_HAN');
    expect(loanState(loan({ entries: [draw('2026-01-05', 100), pay('2026-05-05', 100)] }), '2027-01-01')).toBe('DA_TAT_TOAN');
  });

  it('dài hạn là khoản đáo hạn sau hơn 12 tháng kể từ ngày báo cáo', () => {
    expect(yearAfter('2024-02-29')).toBe('2025-02-28');
    const loans = [loan({ dueDate: '2027-12-31', entries: [draw('2026-01-05', 100)] }), loan({ dueDate: '2028-01-01', entries: [draw('2026-01-05', 30)] })];
    expect(longTermPrincipal(loans, '2026-12-31')).toBe(30);
    expect(longTermPrincipal(loans, '2026-06-30')).toBe(130);
    expect(longTermPrincipal(loans, '2025-12-31')).toBe(0);
  });
});
