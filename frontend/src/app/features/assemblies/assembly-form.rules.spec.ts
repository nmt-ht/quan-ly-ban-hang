import { AssemblyDraft, assemblyInput, assemblyIssue, blankPart, partsOfBom } from './assembly-form.rules';

const draft = (x: Partial<AssemblyDraft> = {}): AssemblyDraft => ({
  kind: 'THAO_DO', date: '2026-03-05', productId: 'kit', quantity: 2, fromWarehouseId: 'k1', toWarehouseId: 'k1', note: ' ', lines: [{ productId: 'a', quantity: 1, percent: null }, { productId: 'b', quantity: 4, percent: null }, blankPart()], ...x,
});
const T = '2026-03-10';

describe('Phiếu lắp ráp, tháo dỡ', () => {
  it('lấy bộ phận theo định mức, nhân số lượng', () => {
    const bom = [{ finishedProductId: 'kit', componentId: 'a', quantityPerUnit: 0.35 }, { finishedProductId: 'khac', componentId: 'b', quantityPerUnit: 1 }];
    expect(partsOfBom(bom, 'kit', 3)).toEqual([{ productId: 'a', quantity: 1.05, percent: null }]);
  });

  it('báo đúng điều còn thiếu', () => {
    expect(assemblyIssue(draft(), T)).toBe('');
    expect(assemblyIssue(draft({ date: '2026-03-11' }), T)).toContain('sau hôm nay');
    expect(assemblyIssue(draft({ quantity: 0 }), T)).toContain('số lượng tháo');
    expect(assemblyIssue(draft({ lines: [blankPart()] }), T)).toContain('ít nhất một');
    expect(assemblyIssue(draft({ productId: 'a' }), T)).toContain('chính nó');
    const pct = (a: number | null, b: number | null) => draft({ lines: [{ productId: 'a', quantity: 1, percent: a }, { productId: 'b', quantity: 1, percent: b }] });
    expect(assemblyIssue(pct(60, null), T)).toContain('mọi bộ phận');
    expect(assemblyIssue(pct(60, 30), T)).toContain('90%');
    expect(assemblyIssue(pct(33.3, 66.7), T)).toBe('');
  });

  it('chỉ gửi tỷ lệ khi tháo dỡ, bỏ dòng trống', () => {
    const lines = [{ productId: 'a', quantity: 1, percent: 100 }, blankPart()];
    expect(assemblyInput(draft({ lines })).lines).toEqual([{ productId: 'a', quantity: 1, percent: 100 }]);
    expect(assemblyInput(draft({ lines, kind: 'LAP_RAP' })).lines).toEqual([{ productId: 'a', quantity: 1 }]);
    expect(assemblyInput(draft()).note).toBeUndefined();
  });
});
