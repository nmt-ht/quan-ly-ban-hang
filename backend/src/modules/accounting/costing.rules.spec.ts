import { describe, expect, it } from 'vitest';
import { CostInput, CostLine, CostingEntry, NO_STOCK, costedAllocation, monthRange, periodCosts } from './costing.rules.js';

const line = (id: string, productId: string, quantity: number, over: Partial<CostLine> = {}): CostLine => ({ id, productId, quantity, cost: 0, mode: 'FLOAT', ...over });
const input = (over: Partial<CostInput>): CostInput => ({ openings: new Map(), lines: [], extras: [], orders: new Map(), blocked: new Map(), ...over });

describe('Giá xuất kho bình quân cuối kỳ', () => {
  it('mọi phiếu xuất của tháng cùng một giá, kể cả phiếu xuất trước lần nhập sau', () => {
    const r = periodCosts(input({
      openings: new Map([['A', { quantity: 10, value: 1_000 }]]),
      lines: [line('x1', 'A', -5, { cost: 100 }), line('n1', 'A', 10, { cost: 130, mode: 'FIXED' }), line('x2', 'A', -5, { cost: 120 })],
    }));
    expect(r.averages.get('A')).toBe(115); // (1.000 + 1.300) / 20
    expect([r.costs.get('x1'), r.costs.get('n1'), r.costs.get('x2')]).toEqual([115, 130, 115]);
  });

  it('chi phí mua hàng và trả hàng mua nằm trong giá bình quân; khách trả và kiểm kê thừa thì không làm đổi giá', () => {
    const r = periodCosts(input({
      lines: [
        line('n', 'A', 10, { cost: 100, mode: 'FIXED' }), line('tra', 'A', -2, { cost: 100, mode: 'FIXED' }),
        line('khach', 'A', 1, { cost: 90 }), line('kk', 'A', 3, { cost: 90 }),
      ],
      extras: [{ productId: 'A', value: 80 }],
    }));
    expect(r.averages.get('A')).toBe(110); // (1.000 − 200 + 80) / 8
    expect(r.costs.get('khach')).toBe(110);
    expect(r.costs.get('kk')).toBe(110);
  });

  it('giá thành phẩm đi theo giá vật tư qua nhiều cấp, không phụ thuộc thứ tự dòng', () => {
    const r = periodCosts(input({
      lines: [
        line('banTP', 'TP', -1, { cost: 1 }),
        line('nhapTP', 'TP', 2, { cost: 1, mode: 'PRODUCED', orderId: 'L2' }), line('xuatBTP', 'BTP', -2, { cost: 1 }),
        line('nhapBTP', 'BTP', 4, { cost: 1, mode: 'PRODUCED', orderId: 'L1' }), line('xuatVT', 'VT', -8, { cost: 1 }),
        line('nhapVT', 'VT', 10, { cost: 50, mode: 'FIXED' }),
      ],
      orders: new Map([['L1', { otherCost: 100, materialIds: ['xuatVT'] }], ['L2', { otherCost: 0, materialIds: ['xuatBTP'] }]]),
    }));
    expect(r.averages.get('VT')).toBe(50);
    expect(r.averages.get('BTP')).toBe(125); // (8 × 50 + 100) / 4
    expect(r.costs.get('banTP')).toBe(125); // 2 × 125 / 2
  });

  it('không đủ tồn hoặc bị chặn thì giữ giá cũ và nêu lý do', () => {
    const r = periodCosts(input({
      lines: [line('x', 'A', -3, { cost: 70 }), line('y', 'B', -1, { cost: 5 }), line('n', 'B', 1, { cost: 9, mode: 'FIXED' })],
      blocked: new Map([['B', 'chưa có giá']]),
    }));
    expect(r.costs.get('x')).toBe(70);
    expect(r.skipped.get('A')).toBe(NO_STOCK);
    expect(r.costs.get('y')).toBe(5);
    expect(r.skipped.get('B')).toBe('chưa có giá');
  });

  it('bút toán gộp theo tài khoản và luôn cân', () => {
    const e = new CostingEntry();
    e.add('632', '156', 500);
    e.add('156', '632', 200);
    e.add('632', '155', -100);
    e.add('154', '156', 0);
    expect(e.lines()).toEqual([{ accountCode: '155', debit: 100, credit: 0 }, { accountCode: '156', debit: 0, credit: 300 }, { accountCode: '632', debit: 200, credit: 0 }]);
  });

  it('chi phí mua hàng: hàng nhận trong tháng nhận đủ, hàng nhận từ trước giữ phần đã vào kho', () => {
    expect(costedAllocation({ amount: 1_000, stocked: 300, receivedBefore: 0, receivedTotal: 10, cancelled: false })).toBe(1_000);
    expect(costedAllocation({ amount: 1_000, stocked: 300, receivedBefore: 10, receivedTotal: 10, cancelled: false })).toBe(300);
    expect(costedAllocation({ amount: 1_000, stocked: 300, receivedBefore: 5, receivedTotal: 10, cancelled: false })).toBe(650);
    expect(costedAllocation({ amount: 1_000, stocked: 40, receivedBefore: 0, receivedTotal: 10, cancelled: true })).toBe(0);
  });

  it('khoảng ngày của tháng', () => {
    expect(monthRange('2024-02')).toEqual({ from: '2024-02-01', to: '2024-02-29', next: '2024-03-01' });
    expect(monthRange('2024-12')).toEqual({ from: '2024-12-01', to: '2024-12-31', next: '2025-01-01' });
  });
});
