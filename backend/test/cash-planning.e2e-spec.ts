// Dự báo dòng tiền và kế hoạch thu nợ. Chạy trên database riêng nt_qa_planning (tạo lại mỗi lần); ngày tính từ hôm nay. So phần tăng thêm so với
// dữ liệu demo, số tính tay ghi cạnh từng bước.
import 'dotenv/config';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { addDays } from '../src/common/settle.js';
import { vnDay } from '../src/common/text.js';
import { createDatabase } from '../src/platform/platform-db.service.js';
import { withDatabase } from '../src/platform/secret-box.js';
import { errorTail, migrateDeploy, runScript } from '../src/platform/tenant-commands.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const MAIN_URL = process.env.DATABASE_URL!;
const QA_DB = 'nt_qa_planning';
const QA_URL = withDatabase(MAIN_URL, QA_DB);
const PASSWORD = 'QaMatKhau2026';
const today = vnDay();
const day = (n: number) => addDays(today, n);

async function freshQaDatabase(): Promise<void> {
  const c = new pg.Client({ connectionString: MAIN_URL });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS "${QA_DB}" WITH (FORCE)`);
  await c.end();
  await createDatabase(MAIN_URL, QA_DB);
  const steps = [
    () => migrateDeploy(QA_URL),
    () => runScript('prisma/seed.ts', { DATABASE_URL: QA_URL, SEED_ADMIN_PASSWORD: PASSWORD }),
    () => runScript('prisma/seed-demo.ts', { DATABASE_URL: QA_URL, DEMO_USER_PASSWORD: PASSWORD, SEED_DEMO: 'true', NODE_ENV: 'test' }),
  ];
  for (const step of steps) {
    const r = await step();
    if (!r.ok) throw new Error(errorTail(r.output));
  }
}

interface Forecast {
  opening: number; closing: number; unscheduled: { total: number; customers: { code: string; amount: number }[] }; lowest: { date: string; balance: number };
  buckets: { from: string; to: string; receivable: number; payable: number; otherIn: number; otherOut: number; closing: number }[];
  items: { date: string; group: string; basis: string; ref: string; name: string; amount: number }[]; planned: { id: string }[];
}
interface Plan { id: string; code: string; isCancelled: boolean; lines: { customerId: string; amount: number; collected: number; assigneeName?: string }[] }

describe('Dự báo dòng tiền, kế hoạch thu nợ (e2e)', () => {
  let app: INestApplication;
  let savedUrl: string | undefined;
  const api = () => request(app.getHttpServer());
  async function as(email: string) {
    const token = (await api().post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)).body.accessToken;
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    return {
      get: (url: string) => auth(api().get(url)), post: (url: string, body: object = {}) => auth(api().post(url)).send(body),
      put: (url: string, body: object = {}) => auth(api().put(url)).send(body), del: (url: string) => auth(api().delete(url)),
    };
  }
  let manager: Awaited<ReturnType<typeof as>>;
  let sale: Awaited<ReturnType<typeof as>>;
  let accountId = '';
  let customerId = '';
  let customerCode = '';
  let before: Forecast;

  const forecast = async (to = day(60), step = 'week') => (await manager.get(`/api/cash-forecast?to=${to}&step=${step}`).expect(200)).body as Forecast;
  const total = (f: Forecast, key: 'receivable' | 'payable' | 'otherIn' | 'otherOut') => f.buckets.reduce((s, b) => s + b[key], 0);

  beforeAll(async () => {
    await freshQaDatabase();
    savedUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = QA_URL;
    delete process.env.PLATFORM_DATABASE_URL;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.setGlobalPrefix('api');
    await app.init();
    manager = await as('quan.ly@ninhtrang.local');
    sale = await as('sale1@ninhtrang.local');
    await app.get(PrismaService).cashCategory.create({ data: { code: 'E2E_HOAN', name: 'E2E Hoàn tiền khách', kind: 'CHI', partnerType: 'KHACH_HANG', isDefault: false, isActive: true, sortOrder: 40 } });
    accountId = (await manager.post('/api/cash-accounts', { name: 'E2E Quỹ dự báo', type: 'TIEN_MAT', openingBalance: 100_000_000 }).expect(201)).body.id;
    const c = (await manager.post('/api/customers', { name: 'E2E Khách nợ', type: 'LE', creditDays: 0, tagIds: [] }).expect(201)).body;
    customerId = c.id;
    customerCode = c.code;
    before = await forecast();
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    process.env.DATABASE_URL = savedUrl;
  });

  it('dữ liệu demo: số dư đầu bằng các quỹ, nợ khớp Công nợ phải thu, phải trả', async () => {
    const accounts = (await manager.get('/api/cash-accounts').expect(200)).body as { balance: number }[];
    expect(before.opening).toBe(accounts.reduce((s, a) => s + a.balance, 0));
    const sum = async (url: string, keep: (due: string) => boolean) =>
      ((await manager.get(url).expect(200)).body as { items: { dueDate: string; amount: number }[] }[]).flatMap((r) => r.items).filter((i) => keep(i.dueDate)).reduce((s, i) => s + i.amount, 0);
    // Phải thu quá hạn chưa hẹn ngày đứng riêng; phải trả quá hạn vẫn tính là phải trả ngay.
    expect(total(before, 'receivable') + before.unscheduled.total).toBe(await sum('/api/receivables', (d) => d <= day(60)));
    expect(total(before, 'payable')).toBe(await sum('/api/payables', (d) => d <= day(60)));
    expect(before.closing).toBe(before.opening + total(before, 'receivable') - total(before, 'payable'));
    expect(before.buckets[0].from).toBe(today);
    expect(before.buckets.at(-1)!.to).toBe(day(60));
  });

  it('nợ phải trả theo ngày đến hạn, khoản tự nhập một lần và hằng tháng', async () => {
    const supplierId = (await manager.post('/api/suppliers', { name: 'E2E NCC dự báo', creditDays: 10 }).expect(201)).body.id as string;
    await manager.post('/api/purchase-bills', { supplierId, date: today, lines: [{ accountCode: '642', description: 'Dịch vụ', amount: 5_000_000, vatRate: 10 }] }).expect(201);
    const rent = { kind: 'CHI', date: day(1), amount: 2_000_000, description: 'E2E Tiền thuê', monthly: true, untilDate: day(45) };
    await sale.post('/api/cash-forecast/items', rent).expect(403);
    await sale.get('/api/cash-forecast').expect(403);
    await manager.post('/api/cash-forecast/items', { ...rent, amount: 0 }).expect(400);
    await manager.post('/api/cash-forecast/items', { ...rent, untilDate: today }).expect(400);
    const id = (await manager.post('/api/cash-forecast/items', rent).expect(201)).body.id as string;
    await manager.post('/api/cash-forecast/items', { kind: 'THU', date: day(3), amount: 7_000_000, description: 'E2E Vay thêm' }).expect(201);
    // Thuê: ngày +1 và một tháng sau (28–31 ngày) đều trước ngày +45 → 2 lần = 4.000.000.
    let f = await forecast();
    expect([total(f, 'payable') - total(before, 'payable'), total(f, 'otherOut'), total(f, 'otherIn')]).toEqual([5_500_000, 4_000_000, 7_000_000]);
    expect(f.items.find((i) => i.name.includes('E2E NCC dự báo'))).toMatchObject({ date: day(10), amount: -5_500_000, basis: 'HAN' });
    expect(f.closing).toBe(before.closing - 5_500_000 - 4_000_000 + 7_000_000);
    await manager.put(`/api/cash-forecast/items/${id}`, { ...rent, monthly: false }).expect(200);
    f = await forecast(day(60), 'month');
    expect(total(f, 'otherOut')).toBe(2_000_000);
    await manager.del(`/api/cash-forecast/items/${id}`).expect(200);
    await manager.del(`/api/cash-forecast/items/${id}`).expect(404);
    expect((await forecast()).planned).toHaveLength(1);
    await manager.get(`/api/cash-forecast?to=${day(-1)}`).expect(400);
    await manager.get(`/api/cash-forecast?to=${day(400)}`).expect(400);
    await manager.get(`/api/cash-forecast?to=${day(5)}&step=year`).expect(400);
  });

  let plan: Plan;
  const mine = (f: Forecast) => f.items.filter((i) => i.name.startsWith(`${customerCode} `)).map((i) => [i.date, i.amount, i.basis]);

  it('kế hoạch thu nợ: gợi ý khách đến hạn, số đã thu theo phiếu thu, đưa nợ quá hạn vào dự báo', async () => {
    // Khách nợ quá hạn 8.000.000 (phiếu chi hoàn tiền ngày −20, hạn ngay ngày đó).
    await manager.post('/api/cash-vouchers', { kind: 'CHI', date: day(-20), category: 'E2E Hoàn tiền khách', partnerType: 'KHACH_HANG', partnerId: customerId, accountId, amount: 8_000_000, description: 'E2E' }).expect(201);
    let f = await forecast();
    expect(mine(f)).toEqual([]);
    expect(f.unscheduled.customers.find((c) => c.code === customerCode)?.amount).toBe(8_000_000);
    const suggested = ((await manager.get(`/api/collection-plans/suggest?to=${day(7)}`).expect(200)).body as { customerId: string; due: number }[]).find((c) => c.customerId === customerId);
    expect(suggested?.due).toBe(8_000_000);

    const assigneeId = ((await manager.get('/api/users/directory').expect(200)).body as { id: string; email: string }[]).find((u) => u.email === 'sale1@ninhtrang.local')!.id;
    const line = { customerId, amount: 6_000_000, planDate: day(4), assigneeId };
    const body = { fromDate: today, toDate: day(7), note: 'E2E', lines: [line] };
    await sale.post('/api/collection-plans', body).expect(403);
    await manager.post('/api/collection-plans', { ...body, lines: [] }).expect(400);
    await manager.post('/api/collection-plans', { ...body, lines: [line, line] }).expect(400);
    await manager.post('/api/collection-plans', { ...body, lines: [{ ...line, planDate: day(8) }] }).expect(400); // ngoài khoảng ngày
    await manager.post('/api/collection-plans', { ...body, lines: [{ ...line, assigneeId: 'khong-co' }] }).expect(400);
    plan = (await manager.post('/api/collection-plans', body).expect(201)).body;
    expect(plan.code).toMatch(/^KTN/);
    expect(plan.lines[0]).toMatchObject({ amount: 6_000_000, collected: 0 });
    expect(plan.lines[0].assigneeName).toBeTruthy();
    f = await forecast();
    expect(mine(f)).toEqual([[day(4), 6_000_000, 'KE_HOACH']]);
    expect(f.unscheduled.customers.find((c) => c.code === customerCode)?.amount).toBe(2_000_000);

    // Thu 3.000.000 hôm nay → đã thu 3.000.000; nợ còn 5.000.000, kế hoạch phủ hết.
    await manager.post('/api/cash-vouchers', { kind: 'THU', date: today, category: 'Thu tiền khách hàng', partnerType: 'KHACH_HANG', partnerId: customerId, accountId, amount: 3_000_000, description: 'E2E' }).expect(201);
    const row = async () => ((await manager.get('/api/collection-plans').expect(200)).body as Plan[]).find((p) => p.id === plan.id)!;
    expect((await row()).lines[0].collected).toBe(3_000_000);
    expect(mine(await forecast())).toEqual([[day(4), 3_000_000, 'KE_HOACH']]);
  });

  it('lời hẹn khi nhắc nợ thay cho kế hoạch; sửa và huỷ kế hoạch', async () => {
    // Kế hoạch lập sau khi khách đã trả hôm nay: khoản trả trước đó không tính là thu theo kế hoạch này.
    const later = (await manager.post('/api/collection-plans', { fromDate: today, toDate: day(7), lines: [{ customerId, amount: 5_000_000, planDate: day(6) }] }).expect(201)).body as Plan;
    expect(later.lines[0].collected).toBe(0);
    await manager.post(`/api/collection-plans/${later.id}/cancel`, {}).expect(200);
    await manager.post('/api/debt-reminders', { customerId, channel: 'GOI_DIEN', promisedDate: day(9), promisedAmount: 4_000_000 }).expect(201);
    expect(mine(await forecast())).toEqual([[day(9), 4_000_000, 'HEN']]);
    // Nhắc lần nữa mà khách không hẹn: hết lời hẹn cũ, trở lại theo kế hoạch.
    await manager.post('/api/debt-reminders', { customerId, channel: 'GOI_DIEN' }).expect(201);
    plan = (await manager.put(`/api/collection-plans/${plan.id}`, { fromDate: today, toDate: day(7), lines: [{ customerId, amount: 9_000_000, planDate: day(5) }] }).expect(200)).body;
    expect(plan.lines).toHaveLength(1);
    expect(plan.lines[0].collected).toBe(3_000_000); // sửa kế hoạch không làm mất số đã thu
    expect(mine(await forecast())).toEqual([[day(5), 5_000_000, 'KE_HOACH']]);
    expect((await manager.post(`/api/collection-plans/${plan.id}/cancel`, { reason: 'E2E' }).expect(200)).body.isCancelled).toBe(true);
    await manager.post(`/api/collection-plans/${plan.id}/cancel`, {}).expect(400);
    await manager.put(`/api/collection-plans/${plan.id}`, { fromDate: today, toDate: day(7), lines: [{ customerId, amount: 1, planDate: today }] }).expect(400);
    expect(mine(await forecast())).toEqual([]);
  });
});
