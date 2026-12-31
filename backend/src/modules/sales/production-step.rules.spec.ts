import { overflowAt, stepFlow } from './production-step.rules.js';

const s = (done: number, scrap = 0, days = 0) => ({ done, scrap, days });

describe('công đoạn sản xuất', () => {
  it('công đoạn sau chỉ có việc khi công đoạn trước đã đạt', () => {
    expect(stepFlow(10, [s(6), s(4), s(0)], null).map((f) => f.waiting)).toEqual([4, 2, 4]);
  });

  it('hàng hỏng ở giữa được làm bù từ công đoạn đầu', () => {
    expect(stepFlow(10, [s(10), s(8, 2), s(8)], null).map((f) => f.waiting)).toEqual([2, 0, 0]);
    expect(overflowAt(stepFlow(10, [s(12), s(10, 2)], null), true)).toBe(-1);
  });

  it('ghi quá số nhận được: chỉ đúng công đoạn sai', () => {
    expect(overflowAt(stepFlow(10, [s(11), s(0)], null), true)).toBe(0);
    expect(overflowAt(stepFlow(10, [s(5), s(5, 1)], null), true)).toBe(1);
  });

  it('xoá dòng hỏng sau khi làm bù: công đoạn đầu dư ra nhưng không chặn', () => {
    const flow = stepFlow(10, [s(11), s(4)], null);
    expect([overflowAt(flow, true), overflowAt(flow, false)]).toEqual([0, -1]);
  });

  it('hạn cộng dồn theo số ngày, qua tháng; chưa bắt đầu hoặc chưa khai ngày thì trống', () => {
    expect(stepFlow(1, [s(0, 0, 0), s(0, 0, 2), s(0, 0, 3)], '2026-12-29').map((f) => f.dueDate)).toEqual([null, '2026-12-31', '2027-01-03']);
    expect(stepFlow(1, [s(0, 0, 2)], null)[0].dueDate).toBeNull();
  });
});
