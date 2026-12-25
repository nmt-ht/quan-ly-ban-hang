import { describe, expect, it } from 'vitest';
import type { DebtRow } from '../../common/debt-rows.js';
import { candidates, fill, mobileOf, plainText, type AutoRule, type LastReminder, type ReminderContact } from './auto-reminder.rules.js';

const today = '2026-05-20';
const row = (partnerId: string, o: Partial<DebtRow> = {}) => ({ partnerId, balance: 1_000_000, overdue: 1_000_000, entries: [], ...o }) as unknown as DebtRow;
const who = (id: string, o: Partial<ReminderContact> = {}): [string, ReminderContact] => [id, { id, code: id, name: id, phone: '0901234567', email: 'a@b.vn', isActive: true, ...o }];
const rule: AutoRule = { channel: 'SMS', daysBefore: 0, everyDays: 7, minAmount: 0, excluded: [] };
const run = (rows: DebtRow[], contacts: [string, ReminderContact][], last: [string, LastReminder][] = [], r: Partial<AutoRule> = {}) =>
  candidates(rows, new Map(contacts), new Map(last), { ...rule, ...r }, today).map((c) => [c.customer.id, c.skip]);

describe('candidates', () => {
  it('nhắc khách quá hạn; sắp đến hạn chỉ khi có đặt số ngày trước hạn', () => {
    const soon = row('B', { overdue: 0, nextDue: '2026-05-22' });
    expect(run([row('A'), soon], [who('A'), who('B')])).toEqual([['A', null]]);
    expect(run([row('A'), soon], [who('A'), who('B')], [], { daysBefore: 2 })).toEqual([['A', null], ['B', null]]);
    expect(run([soon], [who('B')], [], { daysBefore: 1 })).toEqual([]);
  });

  it('chờ đủ số ngày rồi mới nhắc lại, và chờ hết ngày khách hẹn trả', () => {
    expect(run([row('A')], [who('A')], [['A', { day: '2026-05-14', promisedDate: null }]])).toEqual([['A', 'RECENT']]);
    expect(run([row('A')], [who('A')], [['A', { day: '2026-05-13', promisedDate: null }]])).toEqual([['A', null]]);
    expect(run([row('A')], [who('A')], [['A', { day: '2026-05-01', promisedDate: today }]])).toEqual([['A', 'PROMISED']]);
    expect(run([row('A')], [who('A')], [['A', { day: '2026-05-01', promisedDate: '2026-05-19' }]])).toEqual([['A', null]]);
  });

  it('bỏ qua khách trong danh sách không nhắc, thiếu số, nợ nhỏ, đã ngừng hoặc đang trả trước', () => {
    expect(run([row('A')], [who('A')], [], { excluded: ['A'] })).toEqual([['A', 'EXCLUDED']]);
    expect(run([row('A')], [who('A', { phone: '02838223344' })])).toEqual([['A', 'NO_CONTACT']]);
    expect(run([row('A')], [who('A', { phone: null })], [], { channel: 'EMAIL' })).toEqual([['A', null]]);
    expect(run([row('A')], [who('A')], [], { minAmount: 1_000_001 })).toEqual([]);
    expect(run([row('A'), row('B', { balance: -5 })], [who('A', { isActive: false }), who('B')])).toEqual([]);
  });
});

it('số di động', () => {
  expect(mobileOf('+84 901 234 567')).toBe('0901234567');
  expect(mobileOf('0901.234.567')).toBe('0901234567');
  expect(mobileOf('1900 1234')).toBeNull();
});

it('điền mẫu và bỏ dấu', () => {
  expect(fill('{ten_khach} nợ {so_du} · {dien_thoai}', { ten_khach: 'An', so_du: '5 ₫' })).toBe('An nợ 5 ₫');
  expect(plainText('Đã nợ 1.000 ₫')).toBe('Da no 1.000 d');
});
