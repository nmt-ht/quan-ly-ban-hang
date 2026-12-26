import { cleanPicks, pickByExpiry, pickReturned } from './lot.rules.js';

describe('Lô, hạn dùng, serial', () => {
  const stock = [
    { lotNo: 'KHONG', expiryDate: null, quantity: 9 }, { lotNo: 'SAU', expiryDate: '2026-12-31', quantity: 5 },
    { lotNo: 'TRUOC', expiryDate: '2026-06-30', quantity: 3 }, { lotNo: 'QUA', expiryDate: '2026-01-01', quantity: 7 },
  ];

  it('hết hạn trước ra trước, bỏ lô đã quá hạn, lô không ghi hạn ra sau cùng', () => {
    expect(pickByExpiry(stock, 10, '2026-03-01')).toEqual([{ lotNo: 'TRUOC', quantity: 3 }, { lotNo: 'SAU', quantity: 5 }, { lotNo: 'KHONG', quantity: 2 }]);
    expect(pickByExpiry(stock, 1, '2026-06-30')).toEqual([{ lotNo: 'TRUOC', quantity: 1 }]);
    expect(pickByExpiry([], 4, '2026-03-01')).toEqual([]);
  });

  it('hàng trả về lấy lại lô đã xuất; serial chỉ khi trả đủ', () => {
    const issued = [{ lotNo: 'A', expiryDate: null, quantity: 1 }, { lotNo: 'B', expiryDate: null, quantity: 1 }];
    expect(pickReturned(issued, 1, false)).toEqual([{ lotNo: 'A', quantity: 1 }]);
    expect(pickReturned(issued, 1, true)).toEqual([]);
    expect(pickReturned(issued, 2, true)).toHaveLength(2);
  });

  it('kiểm tra danh sách ghi tay', () => {
    expect(cleanPicks([{ lotNo: ' A ', quantity: 2 }], 3, false)).toEqual([{ lotNo: 'A', quantity: 2 }]);
    expect(cleanPicks([{ lotNo: 'A', quantity: 1 }, { lotNo: 'a', quantity: 1 }], 3, false)).toContain('hai lần');
    expect(cleanPicks([{ lotNo: 'A', quantity: 4 }], 3, false)).toContain('nhiều hơn');
    expect(cleanPicks([{ lotNo: 'S1', quantity: 2 }], 3, true)).toContain('một chiếc');
    expect(cleanPicks([{ lotNo: ' ', quantity: 1 }], 3, true)).toContain('serial');
  });
});
