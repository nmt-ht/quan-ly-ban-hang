import { describe, expect, it } from 'vitest';
import { capacityDraft, capacityPayload, slackText } from './production-schedule.rules';

describe('lịch sản xuất', () => {
  it('so ngày xong với ngày cần', () => {
    expect([slackText('2027-01-05', '2027-01-03'), slackText('2027-01-03', '2027-01-03'), slackText('2027-01-01', '2027-01-03'), slackText('2027-01-01', undefined), slackText(undefined, '2027-01-03')])
      .toEqual(['Trễ 2 ngày', 'Vừa kịp', 'Sớm 2 ngày', 'Không hẹn ngày', 'Trễ hơn hai năm']);
  });

  it('tổ chưa khai hiện sẵn dòng trống; chưa điền số người thì không lưu', () => {
    const d = capacityDraft({ teams: [{ name: 'Tổ cắt', workers: 3, hours: 8 }], missing: ['Tổ ráp'], workdays: [1], holidays: [{ date: '2027-02-05', name: 'Tết' }] });
    expect(d.teams.map((t) => t.name)).toEqual(['Tổ cắt', 'Tổ ráp']);
    expect(capacityPayload({ ...d, holidays: [...d.holidays, { date: '', name: 'x' }] })).toEqual({ teams: [{ name: 'Tổ cắt', workers: 3, hours: 8 }], workdays: [1], holidays: [{ date: '2027-02-05', name: 'Tết' }] });
  });
});
