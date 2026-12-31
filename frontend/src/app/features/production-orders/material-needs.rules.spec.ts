import { MaterialNeed } from '../../core/models/material-needs.models';
import { buyGroups, needStatus, purchaseNote } from './material-needs.rules';

const use = { orderId: 'l', code: 'LSX1', kind: 'LENH' as const, productName: 'Bàn', customerName: 'A', quantity: 4, short: 0, undated: 0, start: '2027-01-04' };
const need: MaterialNeed = { productId: 'p', code: 'VT1', name: 'Gỗ', unit: 'Tấm', made: false, need: 4, stock: 4, min: 0, incoming: 0, short: 0, suggest: 0, transfer: 0, uses: [use], orders: [] };

describe('nhu cầu vật tư', () => {
  it('nói tình trạng: thiếu, chưa rõ ngày, chờ hàng, đủ', () => {
    expect(needStatus({ ...need, short: 2.5 })).toBe('Thiếu 2,5 Tấm');
    expect(needStatus({ ...need, uses: [{ ...use, undated: 1, ready: '2027-01-05' }] })).toBe('Đang về, chưa rõ ngày');
    expect(needStatus({ ...need, uses: [{ ...use, ready: '2027-01-05' }, { ...use, ready: '2027-01-09' }] })).toBe('Đủ khi hàng về 09/01/2027');
    expect(needStatus(need)).toBe('Đủ');
  });

  it('đơn mua: nháp, chưa hẹn, quá hẹn, có hẹn', () => {
    const o = { orderId: 'o', code: 'DN1', quantity: 1, draft: false };
    expect([{ ...o, draft: true, expectedDate: '2027-01-09' }, o, { ...o, expectedDate: '2027-01-03' }, { ...o, expectedDate: '2027-01-04' }].map((x) => purchaseNote(x, '2027-01-04')))
      .toEqual(['còn nháp, chưa gửi', 'chưa hẹn ngày', 'quá hẹn 03/01/2027', 'hẹn 04/01/2027']);
  });

  it('gom dòng đã chọn theo nhà cung cấp, bỏ dòng không có số lượng, chưa rõ để cuối', () => {
    const c = (supplierId: string, quantity: number | null, picked = true) => ({ supplierId, quantity, picked });
    expect(buyGroups(new Map([['a', c('', 1)], ['b', c('n1', 2)], ['c', c('n1', null)], ['d', c('n1', 3)], ['e', c('n2', 3, false)]]))).toEqual([
      { supplierId: 'n1', lines: [{ productId: 'b', quantity: 2 }, { productId: 'd', quantity: 3 }] }, { supplierId: '', lines: [{ productId: 'a', quantity: 1 }] },
    ]);
  });
});
