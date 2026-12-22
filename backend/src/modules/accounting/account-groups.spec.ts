import { groupMove, groupSum, unmappedIncome } from './account-groups.js';

describe('Gộp theo đầu số hiệu tài khoản', () => {
  const moves = { '642': { d: 100, c: 0 }, '6421': { d: 20, c: 5 }, '3331': { d: 0, c: 7 }, '331': { d: 0, c: 9 }, '631': { d: 3, c: 0 } };

  it('TK tự thêm tính cùng TK chuẩn; 331 không nuốt 3331', () => {
    expect(groupMove(moves, '642')).toEqual({ d: 120, c: 5 });
    expect(groupMove(moves, '331')).toEqual({ d: 0, c: 9 });
    expect(groupSum({ '112': 10, '1121': 5, '111': 1 }, '112')).toBe(15);
  });

  it('nêu TK doanh thu, chi phí có phát sinh mà không có chỉ tiêu', () => {
    const accounts = [{ code: '642', kind: 'CHI_PHI' }, { code: '6421', kind: 'CHI_PHI' }, { code: '631', kind: 'CHI_PHI' }, { code: '621', kind: 'CHI_PHI' }, { code: '331', kind: 'NO_PHAI_TRA' }];
    expect(unmappedIncome(accounts, moves)).toEqual(['631']);
  });
});
