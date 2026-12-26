import { CostLine } from './costing.rules.js';
import { FifoInput, SHORT, fifoCosts, openingLayers } from './fifo.rules.js';

const input = (lines: Partial<CostLine>[], x: Partial<FifoInput> = {}): FifoInput => ({
  openings: new Map(), layers: new Map(), extras: [], orders: new Map(), blocked: new Map(),
  lines: lines.map((l, i) => ({ id: `L${i}`, productId: 'P', quantity: 0, cost: 0, mode: l.quantity! > 0 ? 'FIXED' : 'FLOAT', day: `2019-01-${String(i + 1).padStart(2, '0')}`, ...l }) as CostLine), ...x,
});

describe('Giá xuất kho nhập trước xuất trước', () => {
  it('hàng nhập trước ra trước, phần còn tồn giữ giá của lần nhập sau', () => {
    const r = fifoCosts(input([{ quantity: 10, cost: 100 }, { quantity: 10, cost: 200 }, { quantity: -15 }]));
    expect(r.costs.get('L2')).toBeCloseTo((10 * 100 + 5 * 200) / 15, 3);
    expect(r.layers.get('P')).toEqual([{ q: 5, v: 1000 }]);
    expect(r.averages.get('P')).toBe(200);
  });

  it('dùng các lần nhập còn tồn của tháng trước; số lượng không khớp sổ thì gộp theo bình quân', () => {
    const openings = new Map([['P', { quantity: 10, value: 1500 }]]);
    const saved = [{ q: 5, v: 500 }, { q: 5, v: 1000 }];
    expect(fifoCosts(input([{ quantity: -5 }], { openings, layers: new Map([['P', saved]]) })).costs.get('L0')).toBe(100);
    expect(fifoCosts(input([{ quantity: -5 }], { openings })).costs.get('L0')).toBe(150);
    expect(openingLayers({ quantity: 9, value: 1350 }, saved)).toEqual([{ q: 9, v: 1350 }]);
  });

  it('cùng ngày thì hàng mua vào kho trước khi xuất; xuất trước khi có hàng thì lấy giá lần nhập kế tiếp', () => {
    expect(fifoCosts(input([{ quantity: -3, day: '2019-01-05' }, { quantity: 5, cost: 70, purchaseId: 'PO', day: '2019-01-05' }])).costs.get('L0')).toBe(70);
    const late = fifoCosts(input([{ quantity: -3 }, { quantity: 2, cost: 60 }, { quantity: 5, cost: 90 }]));
    expect(late.costs.get('L0')).toBe(70);
    expect(late.layers.get('P')).toEqual([{ q: 4, v: 360 }]);
  });

  it('thiếu hàng đến hết tháng: không tính, giữ giá tạm tính', () => {
    const r = fifoCosts(input([{ quantity: 2, cost: 50 }, { quantity: -3, cost: 44 }]));
    expect([r.skipped.get('P'), r.costs.get('L1'), r.layers.has('P')]).toEqual([SHORT, 44, false]);
  });

  it('trả hàng NCC lấy đúng hàng của đơn đó; khách trả hàng về theo giá đã xuất', () => {
    const r = fifoCosts(input([
      { quantity: 10, cost: 100, purchaseId: 'A' }, { quantity: 10, cost: 200, purchaseId: 'B' }, { quantity: -4, cost: 200, mode: 'FIXED', purchaseId: 'B' },
      { quantity: -10 }, { quantity: 2, mode: 'FLOAT', issueIds: ['L3'] }, { quantity: -1 },
    ]));
    expect([r.costs.get('L3'), r.costs.get('L4'), r.costs.get('L5')]).toEqual([100, 100, 200]);
    expect(r.layers.get('P')).toEqual([{ q: 5, v: 1000, po: 'B' }, { q: 2, v: 200 }]);
  });

  it('chi phí mua hàng cộng vào hàng của đơn đó; tổng giá trị vào bằng tổng ra cộng tồn', () => {
    const r = fifoCosts(input([{ quantity: 10, cost: 100, purchaseId: 'A' }, { quantity: 10, cost: 100, purchaseId: 'B' }, { quantity: -12 }, { quantity: -2, cost: 100, mode: 'FIXED', purchaseId: 'B' }], { extras: [{ productId: 'P', value: 500, po: 'B' }] }));
    const left = r.layers.get('P')!.reduce((s, l) => s + l.v, 0);
    expect(12 * r.costs.get('L2')! + 2 * 100 + left).toBeCloseTo(2500, 1);
    expect(r.costs.get('L2')).toBeCloseTo((1000 + 2 * 150) / 12, 3);
  });

  it('thành phẩm lấy giá vật tư đã xuất theo nhập trước xuất trước', () => {
    const r = fifoCosts(input([
      { quantity: 1, cost: 100 }, { quantity: 1, cost: 300 }, { quantity: -1 },
      { id: 'TP', productId: 'T', quantity: 2, mode: 'PRODUCED', orderId: 'O' }, { id: 'BAN', productId: 'T', quantity: -1 },
    ], { orders: new Map([['O', { otherCost: 20, materialIds: ['L2'] }]]) }));
    expect([r.costs.get('TP'), r.costs.get('BAN')]).toEqual([60, 60]);
  });

  it('tồn đầu tháng âm: lần nhập đầu bù phần đã xuất, hết hàng thì không còn giá trị', () => {
    const r = fifoCosts(input([{ quantity: 5, cost: 100 }, { quantity: -3 }], { openings: new Map([['P', { quantity: -2, value: -160 }]]) }));
    expect(r.layers.get('P')).toEqual([]);
    expect(3 * r.costs.get('L1')!).toBeCloseTo(340, 1);
  });
});
