// Gộp số liệu theo đầu số hiệu tài khoản: TK chi tiết người dùng tự thêm (6421, 1121…) tính cùng TK chuẩn mà nó mở rộng.

/** Số hiệu `code` là chính `group` hoặc TK chi tiết của nó ("6421" thuộc "642"). */
export const inGroup = (code: string, group: string): boolean => code.startsWith(group);

/** Tổng của một nhóm TK trong bảng mã → số. */
export function groupSum(values: Record<string, number>, group: string): number {
  return Object.entries(values).reduce((s, [code, v]) => (inGroup(code, group) ? s + v : s), 0);
}

export interface Move { d: number; c: number }

/** Phát sinh Nợ / Có của một nhóm TK. */
export function groupMove(moves: Record<string, Move>, group: string): Move {
  const out = { d: 0, c: 0 };
  for (const [code, m] of Object.entries(moves)) {
    if (!inGroup(code, group)) continue;
    out.d += m.d;
    out.c += m.c;
  }
  return out;
}

/** Các nhóm TK doanh thu, chi phí mà báo cáo kết quả kinh doanh có chỉ tiêu. */
export const INCOME_GROUPS = ['511', '515', '521', '632', '635', '641', '642', '711', '811', '821'];

/** TK doanh thu, chi phí có phát sinh nhưng không thuộc chỉ tiêu nào: báo cáo phải nói ra, nếu không lợi nhuận thiếu mà không ai biết. */
export function unmappedIncome(accounts: { code: string; kind: string }[], moves: Record<string, Move>): string[] {
  return accounts
    .filter((a) => (a.kind === 'DOANH_THU' || a.kind === 'CHI_PHI') && !INCOME_GROUPS.some((g) => inGroup(a.code, g)))
    .filter((a) => Math.round((moves[a.code]?.d ?? 0) - (moves[a.code]?.c ?? 0)) !== 0)
    .map((a) => a.code)
    .sort();
}
