import { closeIssue, datesIssue, daysBetween, warrantyEnd } from './support.rules.js';

const today = '2027-01-10';
const t = { status: 'DANG_XU_LY' as const, receivedDate: '2027-01-05', dueDate: null, goodsInDate: null, goodsOutDate: null };

describe('yêu cầu hỗ trợ, bảo hành', () => {
  it('hạn bảo hành: cùng ngày của tháng cuối, tháng thiếu ngày lấy ngày cuối tháng, 0 tháng thì không có', () => {
    expect(warrantyEnd('2026-01-15', 12)).toBe('2027-01-15');
    expect(warrantyEnd('2026-08-31', 6)).toBe('2027-02-28');
    expect(warrantyEnd('2026-12-31', 2)).toBe('2027-02-28');
    expect(warrantyEnd('2027-12-31', 2)).toBe('2028-02-29');
    expect(warrantyEnd('2026-01-15', 0)).toBeNull();
  });

  it('ngày tháng phải theo thứ tự', () => {
    expect(datesIssue(t, today)).toBeNull();
    expect(datesIssue({ ...t, receivedDate: '2027-01-11' }, today)).toContain('sau hôm nay');
    expect(datesIssue({ ...t, dueDate: '2027-01-04' }, today)).toContain('Hạn xử lý');
    expect(datesIssue({ ...t, goodsOutDate: '2027-01-06' }, today)).toContain('ngày nhận hàng');
    expect(datesIssue({ ...t, goodsInDate: '2027-01-08', goodsOutDate: '2027-01-06' }, today)).toContain('trước ngày nhận');
  });

  it('không đóng khi còn giữ hàng của khách, trừ khi đổi hoặc nhận lại hàng', () => {
    const held = { ...t, goodsInDate: '2027-01-05' };
    expect(closeIssue(held, 'DA_SUA', today, today)).toContain('Đang giữ hàng');
    expect(closeIssue(held, 'DOI_HANG', today, today)).toBeNull();
    expect(closeIssue({ ...held, goodsOutDate: '2027-01-09' }, 'DA_SUA', today, today)).toBeNull();
    expect(closeIssue({ ...t, status: 'HUY' }, 'DA_SUA', today, today)).toContain('đã huỷ');
    expect(closeIssue(t, 'DA_SUA', '2027-01-04', today)).toContain('trước ngày tiếp nhận');
    expect(daysBetween('2027-01-05', today)).toBe(5);
  });
});
