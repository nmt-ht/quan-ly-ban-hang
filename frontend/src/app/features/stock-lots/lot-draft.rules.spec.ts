import { expiryState, lotDrafts, lotInputs, lotIssue, openingRest, parseSerials } from './lot-draft.rules';

describe('ghi lô, serial', () => {
  it('đọc danh sách serial dán từ Excel', () => {
    expect(parseSerials(' S1\nS2\r\ns1; S3,\tS4 \n')).toEqual(['s1', 'S2', 'S3', 'S4']);
    expect(parseSerials('  ')).toEqual([]);
  });

  it('hàng vào bắt đầu bằng một dòng đủ số lượng', () => {
    expect(lotDrafts(true, [], [], 5)).toEqual([{ lotNo: '', expiryDate: '', quantity: 5 }]);
  });

  it('hàng ra liệt kê lô đang có và điền số đã ghi', () => {
    const rows = lotDrafts(false, [{ lotNo: 'A', quantity: 2 }], [{ lotNo: 'B', quantity: 4 }, { lotNo: 'A', expiryDate: '2027-01-01', quantity: 3 }], 5);
    expect(rows).toEqual([{ lotNo: 'A', expiryDate: '2027-01-01', quantity: 2, available: 3 }, { lotNo: 'B', expiryDate: '', quantity: null, available: 4 }]);
    expect(lotInputs(rows)).toEqual([{ lotNo: 'A', quantity: 2, expiryDate: '2027-01-01' }]);
    expect(lotIssue(rows, 5)).toBe('');
    expect(lotIssue([{ ...rows[0], quantity: 4 }], 5)).toContain('chỉ còn 3');
  });

  it('báo lô thiếu tên, ghi hai lần, ghi quá số', () => {
    expect(lotIssue([{ lotNo: ' ', expiryDate: '', quantity: 1 }], 5)).toBe('Nhập số lô.');
    expect(lotIssue([{ lotNo: 'A', expiryDate: '', quantity: 1 }, { lotNo: 'a', expiryDate: '', quantity: 1 }], 5)).toContain('hai lần');
    expect(lotIssue([{ lotNo: 'A', expiryDate: '', quantity: 6 }], 5)).toContain('nhiều hơn');
  });

  it('hàng tồn sẵn = tồn chưa ghi lô trừ phiếu đang chờ', () => {
    const p = { lineId: 'l', voucherId: 'v', code: 'PN1', date: '2026-12-01', productId: 'p', warehouseId: 'w' };
    const pending = [{ ...p, type: 'NHAP' as const, quantity: 5, assigned: 2 }, { ...p, type: 'XUAT' as const, quantity: -4, assigned: 0 }];
    expect(openingRest([{ productId: 'p', warehouseId: 'w', quantity: 9 }], pending)).toEqual([{ productId: 'p', warehouseId: 'w', quantity: 10 }]);
    expect(openingRest([{ productId: 'p', warehouseId: 'w', quantity: 3 }], [pending[0]])).toEqual([]);
  });

  it('trạng thái hạn dùng', () => {
    expect(expiryState('2026-12-25', '2026-12-26')).toMatchObject({ label: 'Quá hạn 1 ngày', badge: 'badge-danger' });
    expect(expiryState('2026-12-26', '2026-12-26')?.label).toBe('Hết hạn hôm nay');
    expect(expiryState('2027-01-25', '2026-12-26')?.label).toBe('Còn 30 ngày');
    expect(expiryState('2027-01-26', '2026-12-26')).toBeNull();
    expect(expiryState(null, '2026-12-26')).toBeNull();
  });
});
