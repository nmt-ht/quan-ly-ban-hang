// Nhắc nợ tự động: chọn khách, gửi qua nhà cung cấp (máy chủ giả trên máy này), không gửi trùng, lượt hằng ngày. Dùng database riêng nt_qa_autoremind.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AutoRemindersService } from '../src/modules/reminders/auto-reminders.js';
import { openQaApp } from './qa-app.js';

const SETTINGS = {
  enabled: false, channel: 'SMS', sendHour: 9, skipSunday: true, daysBefore: 0, everyDays: 7, minAmount: 0, excluded: [] as string[],
  apiKey: 'khoa-thu', brandname: 'NINHTRANG', sandbox: false,
};

describe('Nhắc nợ tự động (e2e)', () => {
  let qa: Awaited<ReturnType<typeof openQaApp>>;
  /** Thiết lập (khoá nhà cung cấp) là quyền company.update của giám đốc; quản lý chỉ xem danh sách và bấm gửi. */
  let boss: Awaited<ReturnType<typeof qa.as>>;
  let provider: Server;
  let received: { path: string; body: Record<string, unknown> }[] = [];
  let answer = { CodeResult: '100', SMSID: 'sms-1' } as Record<string, unknown>;

  beforeAll(async () => {
    provider = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c)).on('end', () => {
        received.push({ path: req.url!, body: JSON.parse(raw) });
        res.setHeader('Content-Type', 'application/json').end(JSON.stringify(answer));
      });
    });
    await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
    process.env.ESMS_URL = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
    qa = await openQaApp('nt_qa_autoremind');
    // Mọi khách có số di động, mọi khoản nợ đã quá hạn; dữ liệu mẫu có sẵn lần nhắc thì bỏ đi.
    boss = await qa.as('admin@ninhtrang.local');
    await qa.prisma.debtReminder.deleteMany();
    let i = 0;
    for (const c of await qa.prisma.customer.findMany({ orderBy: { code: 'asc' } })) await qa.prisma.customer.update({ where: { id: c.id }, data: { phone: `09012${String(i++).padStart(5, '0')}`, isActive: true, creditDays: 0 } });
  }, 180_000);

  afterAll(async () => {
    delete process.env.ESMS_URL;
    await qa?.close();
    provider?.close();
  });

  const preview = async () => (await qa.manager.get('/api/auto-reminders/preview').expect(200)).body as { missing: string | null; rows: { customerId: string; customerCode: string; overdue: number; to: string; skip: string | null; content: string }[] };

  it('chưa đủ thiết lập thì không bật, không gửi được, và nói rõ thiếu gì', async () => {
    const r = await boss.put('/api/auto-reminders/settings', { ...SETTINGS, enabled: true }).expect(400);
    expect(r.body.message).toContain('Secret Key');
    await boss.put('/api/auto-reminders/settings', SETTINGS).expect(200);
    await qa.manager.post('/api/auto-reminders/run').expect(400);
    expect(received).toHaveLength(0);
  });

  it('Secret Key chỉ ghi, không trả ra màn hình; người bán không vào được', async () => {
    const r = await boss.put('/api/auto-reminders/settings', { ...SETTINGS, secretKey: 'bi-mat-cua-toi' }).expect(200);
    expect(r.body).toMatchObject({ hasSecret: true, missing: null });
    expect(JSON.stringify(r.body)).not.toContain('bi-mat');
    expect((await qa.prisma.reminderSettings.findUniqueOrThrow({ where: { id: 1 } })).secretSealed).not.toContain('bi-mat');
    await qa.sale.get('/api/auto-reminders/settings').expect(403);
    await qa.sale.post('/api/auto-reminders/run').expect(403);
  });

  it('nhà cung cấp báo lỗi thì ghi lỗi, không tính là đã nhắc; sửa xong gửi lại được ngay, lần sau không gửi trùng', async () => {
    const before = (await preview()).rows.filter((r) => !r.skip);
    expect(before.length).toBeGreaterThan(1);
    const out = before[0];
    await qa.manager.post('/api/auto-reminders/exclude', { customerId: out.customerId, excluded: true }).expect(200);

    answer = { CodeResult: '104', ErrorMessage: 'Brand name code is not exist' };
    expect((await qa.manager.post('/api/auto-reminders/run').expect(200)).body).toEqual({ sent: 0, failed: before.length - 1, left: 0 });
    expect(await qa.prisma.debtReminder.count()).toBe(0);

    answer = { CodeResult: '100', SMSID: 'sms-1' };
    received = [];
    // Hai người bấm cùng lúc: mỗi khách vẫn chỉ nhận một tin.
    const both = await Promise.all([qa.manager.post('/api/auto-reminders/run'), qa.manager.post('/api/auto-reminders/run')]);
    expect(both.reduce((s, r) => s + r.body.sent, 0)).toBe(before.length - 1);
    expect(received).toHaveLength(before.length - 1);
    expect(received.map((r) => r.body.Phone)).not.toContain(out.to);
    expect(received[0]).toMatchObject({ path: '/SendMultipleMessage_V4_post_json/', body: { ApiKey: 'khoa-thu', SecretKey: 'bi-mat-cua-toi', Brandname: 'NINHTRANG', SmsType: '2', Sandbox: '0' } });
    expect(received[0].body.Content).toMatch(/^[\x20-\x7e]+$/);
    expect(await qa.prisma.debtReminder.count({ where: { note: 'Nhắc tự động' } })).toBe(before.length - 1);

    const after = (await preview()).rows;
    expect(after.find((r) => r.customerId === out.customerId)?.skip).toBe('EXCLUDED');
    expect(after.filter((r) => r.customerId !== out.customerId && before.some((b) => b.customerId === r.customerId)).every((r) => r.skip === 'RECENT')).toBe(true);
    expect((await qa.manager.get('/api/debt-reminders').expect(200)).body).toHaveLength(before.length - 1);
  });

  it('lượt hằng ngày: đúng giờ mới chạy, mỗi ngày một lần, bỏ Chủ nhật', async () => {
    await qa.prisma.debtReminder.deleteMany();
    await qa.prisma.reminderMessage.updateMany({ data: { claimKey: null } });
    const auto = qa.app.get(AutoRemindersService);
    const monday9 = new Date('2027-01-04T02:05:00Z');
    expect(await auto.daily(monday9)).toBe(false); // đang tắt
    await boss.put('/api/auto-reminders/settings', { ...SETTINGS, enabled: true }).expect(200);
    expect(await auto.daily(new Date('2027-01-03T02:05:00Z'))).toBe(false); // Chủ nhật
    expect(await auto.daily(new Date('2027-01-04T01:00:00Z'))).toBe(false); // 8 giờ
    received = [];
    expect(await Promise.all([auto.daily(monday9), auto.daily(monday9)])).toEqual(expect.arrayContaining([true, false]));
    expect(received.length).toBeGreaterThan(0);
    const log = (await qa.manager.get('/api/auto-reminders/log').expect(200)).body as { sentByName: string; status: string }[];
    expect(log[0]).toMatchObject({ sentByName: 'Tự động', status: 'SENT' });
  });

  it('Zalo gửi theo mẫu đã khai; tin thử tới số của mình không ghi là đã nhắc ai', async () => {
    await boss.put('/api/auto-reminders/settings', { ...SETTINGS, channel: 'ZALO', oaId: 'OA1', templateId: 'T1', zaloParams: [{ key: 'customer', field: 'ten_khach' }, { key: 'debt', field: 'so_du' }] }).expect(200);
    const n = await qa.prisma.debtReminder.count();
    received = [];
    await boss.post('/api/auto-reminders/test', { phone: '028 1234' }).expect(400);
    await boss.post('/api/auto-reminders/test', { phone: '+84 901 234 567' }).expect(200);
    expect(received[0]).toMatchObject({ path: '/SendZaloMessage_V5_post/', body: { Phone: '0901234567', OAID: 'OA1', TempID: 'T1', TempData: [{ key: 'customer', value: 'Khách hàng mẫu' }, { key: 'debt' }] } });
    expect(await qa.prisma.debtReminder.count()).toBe(n);
  });
});
