import { AllocationOrder } from '../../core/models/costing.models';
import { previewShares } from './allocation-share';

const order = (id: string, o: Partial<AllocationOrder>): AllocationOrder =>
  ({ id, code: id, status: 'DANG_SAN_XUAT', productId: id, productCode: id, productName: id, quantity: 1, coefficient: 1, piecework: 0, material: 0, directLabor: 0, ...o });

describe('previewShares', () => {
  const orders = [order('a', { material: 300_000, quantity: 2, coefficient: 1.5, piecework: 100_000, directLabor: 100_000 }), order('b', { material: 150_000, quantity: 3 })];
  it('chia theo vật tư, lương khoán vào đúng lệnh của nó', () => {
    const s = previewShares(orders, 'VAT_TU', 1_000_000, 600_000);
    expect(s.get('a')).toEqual({ labor: 700_000, overhead: 400_000 });
    expect(s.get('b')).toEqual({ labor: 300_000, overhead: 200_000 });
  });
  it('chia theo số lượng nhân hệ số', () => {
    const s = previewShares(orders, 'HE_SO', 1_000_000, 600_000);
    expect(s.get('a')).toEqual({ labor: 550_000, overhead: 300_000 });
    expect(s.get('b')).toEqual({ labor: 450_000, overhead: 300_000 });
  });
  it('không phân bổ lương thì cũng không lấy lương khoán', () => {
    expect(previewShares(orders, 'SAN_LUONG', 0, 500).get('a')).toEqual({ labor: 0, overhead: 200 });
  });
});
