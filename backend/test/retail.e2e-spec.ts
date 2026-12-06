// Bán lẻ tại quầy: một lần bán = lập đơn cho khách lẻ, xuất kho, thu đủ tiền và ghi sổ trong cùng một transaction.
// Chạy trên database riêng nt_qa_retail (tạo lại mỗi lần) với năm 2019, xa dữ liệu demo. Đơn giá 100.000, VAT 10%.
import 'dotenv/config';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { createDatabase } from '../src/platform/platform-db.service.js';
import { withDatabase } from '../src/platform/secret-box.js';
import { errorTail, migrateDeploy, runScript } from '../src/platform/tenant-commands.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const MAIN_URL = process.env.DATABASE_URL!;
const QA_DB = 'nt_qa_retail';
const QA_URL = withDatabase(MAIN_URL, QA_DB);
const PASSWORD = 'QaMatKhau2026';
const WH = 'wh-ninhtrang';
const DAY = '2019-03-05';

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

interface Config { customer: { id: string; code: string }; warehouses: { id: string }[]; accounts: { id: string; type: string }[] }

describe('Bán lẻ tại quầy (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let savedUrl: string | undefined;
  const api = () => request(app.getHttpServer());
  async function as(email: string) {
    const token = (await api().post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)).body.accessToken;
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    return {
      get: (url: string) => auth(api().get(url)),
      post: (url: string, body: object = {}) => auth(api().post(url)).send(body),
      put: (url: string, body: object = {}) => auth(api().put(url)).send(body),
      patch: (url: string, body: object = {}) => auth(api().patch(url)).send(body),
    };
  }
  let manager: Awaited<ReturnType<typeof as>>;
  let sale: Awaited<ReturnType<typeof as>>;
  let goods = '';
  let finished = '';
  let cash = '';

  const stock = async (productId: string) =>
    Number((await prisma.stockLevel.findUnique({ where: { productId_warehouseId: { productId, warehouseId: WH } } }))?.quantity ?? 0);
  const trial = async (code: string) => {
    const rows = (await manager.get('/api/accounting/trial-balance?period=2019').expect(200)).body.rows as { code: string; debit: number; credit: number }[];
    return rows.find((r) => r.code === code);
  };
  const line = (productId: string, quantity: number) => ({ productId, unit: 'Cái', quantity, unitPrice: 100_000, vatRate: 10 });
  const sell = (body: object) => manager.post('/api/retail-sales', { warehouseId: WH, accountId: cash, date: DAY, ...body });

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
    prisma = app.get(PrismaService);
    manager = await as('quan.ly@ninhtrang.local');
    sale = await as('sale1@ninhtrang.local');

    await manager.post('/api/accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    goods = (await manager.post('/api/products', { name: 'E2E Hàng quầy', type: 'VAT_TU', baseUnit: 'Cái', retailPrice: 100_000 }).expect(201)).body.id;
    finished = (await manager.post('/api/products', { name: 'E2E Thành phẩm quầy', type: 'THANH_PHAM', baseUnit: 'Cái', retailPrice: 100_000 }).expect(201)).body.id;
    await manager.post('/api/warehouse-vouchers', {
      type: 'NHAP', date: '2019-02-01', warehouseId: WH, lines: [{ productId: goods, quantity: 10 }, { productId: finished, quantity: 5 }],
    }).expect(201);
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    process.env.DATABASE_URL = savedUrl;
  });

  it('chỉ chức vụ có quyền bán lẻ mở được màn quầy và bán được', async () => {
    await sale.get('/api/retail-sales/config').expect(403);
    await sale.post('/api/retail-sales', {}).expect(403);
  });

  it('config tạo một khách lẻ dùng chung, gọi lại không tạo thêm', async () => {
    const a = (await manager.get('/api/retail-sales/config').expect(200)).body as Config;
    const b = (await manager.get('/api/retail-sales/config').expect(200)).body as Config;
    expect(b.customer.id).toBe(a.customer.id);
    expect(await prisma.customer.count({ where: { isWalkIn: true } })).toBe(1);
    expect(a.warehouses.some((w) => w.id === WH)).toBe(true);
    cash = a.accounts.find((x) => x.type === 'TIEN_MAT')!.id;
    // Quầy cần số tài khoản và mã BIN để hiện VietQR khi thu chuyển khoản.
    expect(Object.keys(a.accounts[0])).toEqual(expect.arrayContaining(['bankBin', 'accountNumber', 'accountHolder', 'bankName']));
  });

  it('một lần bán: đơn hoàn thành, trừ kho, phiếu thu đủ tiền, khách lẻ không nợ, sổ cái đủ doanh thu', async () => {
    const r = (await sell({ amount: 330_000, lines: [line(goods, 3)] }).expect(201)).body;
    expect(r.order).toMatchObject({ status: 'HOAN_THANH', isRetail: true, source: 'Bán lẻ tại quầy', totalOrder: 330_000, receivedValue: 330_000 });
    expect(r.receipts).toHaveLength(1);
    expect(r.receipts[0]).toMatchObject({ amount: 330_000, accountId: cash });
    expect(await stock(goods)).toBe(7);
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    expect(r.order.customerId).toBe(walkIn.id);
    const owed = ((await manager.get('/api/receivables').expect(200)).body as { partnerId: string; balance: number }[]).find((x) => x.partnerId === walkIn.id);
    expect(owed?.balance ?? 0).toBe(0);
    expect(await trial('511')).toMatchObject({ credit: 300_000 });
    expect(await trial('3331')).toMatchObject({ credit: 30_000 });
  });

  it('bán thành phẩm có sẵn trong kho, không phải chờ lệnh sản xuất', async () => {
    const r = (await sell({ amount: 220_000, lines: [line(finished, 2)] }).expect(201)).body;
    expect(r.order.status).toBe('HOAN_THANH');
    expect(await stock(finished)).toBe(3);
    expect(await prisma.productionOrder.count({ where: { sourceOrderId: r.order.id } })).toBe(0);
  });

  it('tổng tiền lệch số máy chủ tính thì từ chối và không để lại đơn, phiếu, tồn kho', async () => {
    const orders = await prisma.salesOrder.count();
    const vouchers = await prisma.cashVoucher.count();
    await sell({ amount: 300_000, lines: [line(goods, 1)] }).expect(400);
    expect(await prisma.salesOrder.count()).toBe(orders);
    expect(await prisma.cashVoucher.count()).toBe(vouchers);
    expect(await stock(goods)).toBe(7);
  });

  it('lỗi khi đang giao (kỳ đã khoá sổ) cũng không để lại đơn nửa vời', async () => {
    await prisma.companyInfo.update({ where: { id: 1 }, data: { lockDate: new Date('2019-03-31T00:00:00Z') } });
    const orders = await prisma.salesOrder.count();
    const res = await sell({ amount: 110_000, lines: [line(goods, 1)] }).expect(400);
    expect(res.body.message).toContain('khoá sổ');
    expect(await prisma.salesOrder.count()).toBe(orders);
    expect(await stock(goods)).toBe(7);
    await prisma.companyInfo.update({ where: { id: 1 }, data: { lockDate: null } });
  });

  it('khách lẻ không đổi loại, không ngừng theo dõi được', async () => {
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    await manager.patch(`/api/customers/${walkIn.id}/active`, { isActive: false }).expect(400);
    await manager.put(`/api/customers/${walkIn.id}`, { name: 'Khách lẻ', type: 'SI', creditDays: 0, tagIds: [] }).expect(400);
    await manager.put(`/api/customers/${walkIn.id}`, { name: 'Khách lẻ tại quầy', type: 'LE', creditDays: 0, tagIds: [] }).expect(200);
  });
});
