import { describe, expect, it } from 'vitest';
import { FlowLine, buildStatement, classifyEntries, isCash } from './cash-flow.rules.js';
import { OtherMove, indirectItems, indirectOperating } from './cash-flow-indirect.rules.js';

type E = { refType?: string; indicator?: string; lines: [string, number, number][] };
/** Chia bút toán như CashFlowService: có tiền thì giữ nguyên, không có tiền thì cộng theo TK, bỏ kết chuyển 911. */
function run(entries: E[]) {
  const cash: FlowLine[][] = [], other: OtherMove[] = [];
  for (const e of entries) {
    const lines = e.lines.map(([accountCode, debit, credit]) => ({ accountCode, debit, credit, indicator: e.indicator }));
    if (lines.some((l) => isCash(l.accountCode))) cash.push(lines);
    else if (!lines.some((l) => l.accountCode === '911')) for (const l of lines) other.push({ refType: e.refType ?? null, accountCode: l.accountCode, amount: l.credit - l.debit });
  }
  const items = indirectItems(indirectOperating(cash, other));
  const direct = buildStatement(classifyEntries(cash), 0).items;
  const get = (code: string) => items.find((i) => i.code === code)!.amount;
  expect(get('20')).toBe(direct.find((i) => i.code === '20')!.amount);
  return get;
}

describe('lưu chuyển tiền tệ gián tiếp', () => {
  it('bán chịu, mua chịu, thu và trả một phần: lợi nhuận điều chỉnh về đúng tiền', () => {
    const get = run([
      { lines: [['156', 600, 0], ['133', 60, 0], ['331', 0, 660]] },
      { lines: [['131', 1100, 0], ['511', 0, 1000], ['3331', 0, 100]] },
      { lines: [['632', 400, 0], ['156', 0, 400]] },
      { lines: [['111', 700, 0], ['131', 0, 700]] },
      { lines: [['331', 300, 0], ['112', 0, 300]] },
    ]);
    expect([get('01'), get('09'), get('10'), get('11'), get('20')]).toEqual([600, -460, -200, 460, 400]);
  });

  it('khấu hao, phân bổ trả trước không phải tiền; kết chuyển 911 không tính hai lần', () => {
    const get = run([
      { refType: 'Depreciation', lines: [['642', 100, 0], ['214', 0, 100]] },
      { lines: [['242', 240, 0], ['111', 0, 240]] },
      { refType: 'PrepaidAllocation', lines: [['642', 20, 0], ['242', 0, 20]] },
      { refType: 'PeriodClosing', lines: [['911', 120, 0], ['642', 0, 120]] },
      { refType: 'PeriodClosing', lines: [['421', 120, 0], ['911', 0, 120]] },
    ]);
    expect([get('01'), get('02'), get('08'), get('12'), get('20')]).toEqual([-120, 100, -20, -220, -240]);
  });

  it('lãi vay: cộng lại toàn bộ chi phí, trừ đúng số đã trả, kể cả lãi trích trước', () => {
    const get = run([
      { refType: 'LoanAccrual', lines: [['635', 50, 0], ['335', 0, 50]] },
      { lines: [['635', 80, 0], ['112', 0, 80]] }, // trả 80, trong đó 50 đã trích
      { refType: 'LoanEntry', lines: [['335', 50, 0], ['635', 0, 50]] },
      { lines: [['112', 1000, 0], ['341', 0, 1000]] },
    ]);
    expect([get('01'), get('06'), get('08'), get('14'), get('20')]).toEqual([-80, 80, 0, -80, -80]);
  });

  it('thanh lý tài sản: lãi lỗ đưa hết sang hoạt động đầu tư', () => {
    const get = run([
      { indicator: '22', lines: [['111', 330, 0], ['711', 0, 330]] },
      { refType: 'AssetDisposal', lines: [['214', 400, 0], ['811', 200, 0], ['211', 0, 600], ['711', 30, 0], ['3331', 0, 30]] },
    ]);
    expect([get('01'), get('05'), get('20')]).toEqual([100, -100, 0]);
  });

  it('thuế TNDN, lãi tiền gửi, đánh giá lại ngoại tệ', () => {
    const get = run([
      { refType: 'CitAssessment', lines: [['821', 200, 0], ['3334', 0, 200]] },
      { lines: [['3334', 150, 0], ['112', 0, 150]] },
      { lines: [['112', 30, 0], ['515', 0, 30]] },
      { refType: 'FxRevaluation', lines: [['131', 40, 0], ['413', 0, 40]] },
      { lines: [['112', 10, 0], ['413', 0, 10]] },
      { refType: 'FxRevaluation', lines: [['413', 50, 0], ['515', 0, 50]] },
    ]);
    expect([get('01'), get('04'), get('05'), get('09'), get('15'), get('20')]).toEqual([80, -50, -30, 0, -150, -150]);
  });
});
