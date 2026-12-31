import type { Purchase, TicketDraft } from '../../core/models/ticket.models';
import { addDays, isHolding, isLate, ticketIssues, uniquePurchases, warrantyText } from './ticket.rules';

const draft: TicketDraft = { kind: 'BAO_HANH', urgent: false, title: 'Kẹt giấy', customerId: 'k', receivedDate: '2027-01-05' };

describe('yêu cầu hỗ trợ, bảo hành', () => {
  it('còn bảo hành tính tới hết ngày cuối', () => {
    expect(warrantyText('2027-01-05', '2027-01-05')).toEqual({ text: 'Còn bảo hành đến 05/01/2027', expired: false });
    expect(warrantyText('2027-01-04', '2027-01-05').expired).toBe(true);
    expect(warrantyText(undefined, '2027-01-05').text).toBe('Không có bảo hành');
  });

  it('quá hạn và đang giữ hàng chỉ tính cho yêu cầu đang mở', () => {
    expect(isLate({ status: 'MOI', dueDate: '2027-01-04' }, '2027-01-05')).toBe(true);
    expect(isLate({ status: 'DA_XONG', dueDate: '2027-01-04' }, '2027-01-05')).toBe(false);
    expect(isLate({ status: 'MOI' }, '2027-01-05')).toBe(false);
    expect(isHolding({ status: 'DANG_XU_LY', goodsInDate: '2027-01-04' })).toBe(true);
    expect(isHolding({ status: 'DA_XONG', goodsInDate: '2027-01-04' })).toBe(false);
  });

  it('kiểm tra form', () => {
    expect(ticketIssues(draft, '2027-01-10')).toEqual([]);
    expect(ticketIssues({ ...draft, title: ' ', customerId: '' }, '2027-01-10')).toHaveLength(2);
    expect(ticketIssues({ ...draft, dueDate: '2027-01-04' }, '2027-01-10')[0]).toContain('Hạn xử lý');
    expect(ticketIssues({ ...draft, goodsOutDate: '2027-01-06' }, '2027-01-10')[0]).toContain('nhận hàng');
    expect(addDays('2027-02-27', 3)).toBe('2027-03-02');
  });

  it('một mặt hàng giao nhiều đợt chỉ hiện đợt mới nhất', () => {
    const p = (deliveredDate: string, productId = 'a') => ({ orderId: 'o', productId, deliveredDate }) as Purchase;
    expect(uniquePurchases([p('2027-01-03'), p('2027-01-02', 'b'), p('2027-01-01')]).map((x) => x.deliveredDate)).toEqual(['2027-01-03', '2027-01-02']);
  });
});
