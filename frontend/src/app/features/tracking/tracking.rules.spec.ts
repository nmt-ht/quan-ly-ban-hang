import { TrackedOrder, trackingState } from './tracking.rules';

const order = (x: Partial<TrackedOrder> = {}): TrackedOrder => ({
  company: { name: 'Công ty' }, code: 'DH1', orderDate: '2026-01-01', status: 'CHO_GIAO_HANG', lines: [{ name: 'A', unit: 'Cái', quantity: 5, received: 0 }], onTheWay: [], delivered: [], ...x,
});
const line = (received: number) => [{ name: 'A', unit: 'Cái', quantity: 5, received }];

describe('trackingState', () => {
  it('nói bước giao hàng theo chuyến đang chạy và số khách đã nhận', () => {
    expect(trackingState(order()).title).toBe('Đang chuẩn bị hàng');
    expect(trackingState(order({ onTheWay: ['2026-01-02'] })).title).toBe('Đang giao hàng');
    expect(trackingState(order({ lines: line(3) })).title).toBe('Đã giao một phần');
    expect(trackingState(order({ lines: line(3), onTheWay: ['2026-01-03'] })).title).toBe('Đang giao hàng');
    expect(trackingState(order({ lines: line(5) })).title).toBe('Đã giao đủ');
    expect(trackingState(order({ status: 'TRA_TOAN_BO' })).title).toBe('Hàng đã trả lại');
    expect(trackingState(order({ status: 'HUY', lines: line(5) })).title).toBe('Đơn đã huỷ');
  });

  it('giao đủ thì mọi bước đều xong', () => {
    expect(trackingState(order({ lines: line(5) })).steps.map((s) => s.state)).toEqual(['done', 'done', 'done']);
  });
});
