// Kiểm kê kho ghi sổ (1381 / 3381 → 632 / 711) và giá xuất kho bình quân cuối kỳ: tính, tính lại, huỷ, có trả hàng, chi phí mua hàng và sản
// xuất. Chạy trên database riêng nt_qa_month (tạo lại mỗi lần) với năm 2019, xa dữ liệu demo. Số liệu tính tay, ghi cạnh từng bước.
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
const QA_DB = 'nt_qa_month';
const QA_URL = withDatabase(MAIN_URL, QA_DB);
const PASSWORD = 'QaMatKhau2026';
const WH = 'wh-ninhtrang';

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

interface Month { month: string; status: string; blocker: string | null; run: { id: string; cogsDelta: number; canUndo: boolean } | null }
interface CostRow { productId: string; average: number | null; reason: string | null; outBefore: number; outValue: number; closingQuantity: number; closingValue: number }

describe('Cuối tháng: kiểm kê ghi sổ và giá xuất kho bình quân cuối kỳ (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let savedUrl: string | undefined;
  const api = () => request(app.getHttpServer());
  async function as(email: string) {
    const token = (await api().post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)).body.accessToken;
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    return { get: (url: string) => auth(api().get(url)), post: (url: string, body: object = {}) => auth(api().post(url)).send(body), put: (url: string, body: object = {}) => auth(api().put(url)).send(body) };
  }
  let manager: Awaited<ReturnType<typeof as>>;
  let sale: Awaited<ReturnType<typeof as>>;
  let supplierId = '';
  let customerId = '';

  const product = async (name: string, type = 'VAT_TU') => (await manager.post('/api/products', { name, type, baseUnit: 'Cái', retailPrice: 300_000 }).expect(201)).body.id as string;
  /** Đơn nhập đã nhận đủ trong một ngày; trả về id đơn. */
  const receive = async (productId: string, date: string, quantity: number, unitPrice: number) => {
    const id = (await manager.post('/api/purchase-orders', { supplierId, date, lines: [{ productId, quantity, unitPrice, vatRate: 0, warehouseId: WH }] }).expect(201)).body.id as string;
    await manager.post(`/api/purchase-orders/${id}/send`).expect(200);
    await manager.post(`/api/purchase-orders/${id}/receive`, { date, items: [{ lineIndex: 0, quantity, warehouseId: WH }] }).expect(200);
    return id;
  };
  const order = async (productId: string, orderDate: string, quantity: number) =>
    (await manager.post('/api/sales-orders', { customerId, tagIds: [], orderDate, discountAmount: 0, lines: [{ productId, unit: 'Cái', quantity, unitPrice: 300_000, vatRate: 0, warehouseId: WH }] }).expect(201)).body as { id: string; lines: { id: string }[] };
  const deliver = (id: string, date: string, quantity: number) => manager.post(`/api/sales-orders/${id}/deliver`, { date, items: [{ lineIndex: 0, quantity, warehouseId: WH }] }).expect(200);
  const giveBack = (o: { id: string; lines: { id: string }[] }, date: string, quantity: number) =>
    manager.post(`/api/sales-orders/${o.id}/returns`, { date, warehouseId: WH, reason: 'Đổi ý', lines: [{ orderLineId: o.lines[0].id, quantity }] }).expect(201);
  const freight = (purchaseOrderId: string, date: string, amount: number) =>
    manager.post('/api/purchase-bills', { supplierId, date, purchaseOrderId, lines: [{ accountCode: 'GIA_NHAP', description: 'Cước', amount, vatRate: 0 }] }).expect(201);
  const count = async (productId: string, date: string, quantity: number) => (await manager.post('/api/warehouse-vouchers', { type: 'KIEM_KE', date, warehouseId: WH, lines: [{ productId, quantity }] }).expect(201)).body as { id: string };

  const avg = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id } })).avgCost.toNumber();
  /** Phát sinh Nợ − Có của một TK trên sổ cái, đến hết `to`. */
  const net = async (code: string, from = '2019-01-01', to = '2019-12-31') => {
    const s = await prisma.journalLine.aggregate({ where: { accountCode: code, entry: { date: { gte: new Date(from), lte: new Date(to) } } }, _sum: { debit: true, credit: true } });
    return (s._sum.debit?.toNumber() ?? 0) - (s._sum.credit?.toNumber() ?? 0);
  };
  const costs = async (productId: string) => (await prisma.warehouseVoucherLine.findMany({ where: { productId, voucher: { isCancelled: false } }, orderBy: [{ voucher: { date: 'asc' } }, { voucher: { createdAt: 'asc' } }] })).map((l) => l.unitCost!.toNumber());
  const months = async () => (await manager.get('/api/accounting/costing?year=2019').expect(200)).body.months as Month[];
  const month = async (m: string) => (await months()).find((x) => x.month === m)!;
  const run = (m: string) => manager.post('/api/accounting/costing/run', { month: m });
  /** Sổ chi tiết vật tư khớp số dư TK 155, 156 trên sổ cái. */
  const matched = async (to: string) => {
    const l = (await manager.get(`/api/accounting/stock-book?from=2019-01-01&to=${to}`).expect(200)).body.ledger as { account: string; matched: boolean; difference: number }[];
    expect(l.map((x) => [x.account, x.matched]), JSON.stringify(l)).toEqual([['155', true], ['156', true]]);
  };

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
    supplierId = (await manager.post('/api/suppliers', { name: 'E2E NCC cuối tháng', taxCode: '0312345678', creditDays: 0 }).expect(201)).body.id;
    customerId = (await manager.post('/api/customers', { name: 'E2E Khách cuối tháng', type: 'LE', creditDays: 0, tagIds: [] }).expect(201)).body.id;
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    process.env.DATABASE_URL = savedUrl;
  });

  // ---------- Kiểm kê kho ghi sổ ----------
  let shortId = '';
  it('kiểm kê thiếu treo 1381, thừa treo 3381; hàng khớp thì không ghi sổ', async () => {
    const d = await product('E2E Hàng kiểm kê');
    await receive(d, '2019-02-01', 10, 20_000);
    const even = await count(d, '2019-02-05', 10);
    expect((await manager.get(`/api/warehouse-vouchers/${even.id}/difference`).expect(200)).body).toMatchObject({ shortage: 0, surplus: 0 });
    shortId = (await count(d, '2019-02-10', 8)).id; // thiếu 2 × 20.000
    expect(await net('1381')).toBe(40_000);
    expect((await manager.get(`/api/warehouse-vouchers/${shortId}/difference`).expect(200)).body).toMatchObject({ shortage: 40_000, surplus: 0, resolvedDate: null });
    const over = await count(d, '2019-02-11', 11); // thừa 3 × 20.000
    expect(await net('3381')).toBe(-60_000);
    await matched('2019-02-28');
    const book = (await manager.get(`/api/accounting/stock-book/${d}?from=2019-02-01&to=2019-02-28`).expect(200)).body.rows as { counterAccount: string }[];
    expect(book.map((r) => r.counterAccount)).toEqual(['331', '1381', '3381']);
    // Huỷ phiếu thừa: 3381 về 0, tồn và giá trị kho khớp lại.
    await manager.post(`/api/warehouse-vouchers/${over.id}/cancel`, {}).expect(200);
    expect(await net('3381')).toBe(0);
    await matched('2019-02-28');
  });

  it('xử lý chênh lệch: thiếu vào 632; huỷ xử lý, xử lý lại, và huỷ phiếu thì mọi TK về 0', async () => {
    const url = `/api/warehouse-vouchers/${shortId}/difference`;
    await sale.post(`${url}/resolve`, { date: '2019-02-15' }).expect(403);
    await manager.post(`${url}/resolve`, { date: '2019-02-01' }).expect(400); // trước ngày kiểm kê
    expect((await manager.post(`${url}/resolve`, { date: '2019-02-15' }).expect(200)).body).toMatchObject({ resolvedDate: '2019-02-15' });
    expect([await net('1381'), await net('632')]).toEqual([0, 40_000]);
    await manager.post(`${url}/resolve`, { date: '2019-02-15' }).expect(400); // đã xử lý
    // Bút toán kiểm kê không đảo lẻ từ sổ nhật ký.
    const entry = await prisma.journalEntry.findFirstOrThrow({ where: { source: 'STOCKTAKE', refId: shortId } });
    await manager.post(`/api/accounting/journal/${entry.id}/reverse`).expect(400);
    await manager.post(`${url}/unresolve`).expect(200);
    expect([await net('1381'), await net('632')]).toEqual([40_000, 0]);
    await manager.post(`${url}/resolve`, { date: '2019-02-20' }).expect(200);
    await manager.post(`/api/warehouse-vouchers/${shortId}/cancel`, {}).expect(200);
    expect([await net('1381'), await net('632')]).toEqual([0, 0]);
    await matched('2019-02-28');
  });

  // ---------- Giá xuất kho bình quân cuối kỳ ----------
  let a = '', b = '', tp = '';
  let second: { id: string; lines: { id: string }[] };
  const before = { march: 0, april: 0 };
  let costsBefore: number[] = [];

  it('lập chứng từ tháng 3 và tháng 4 theo giá bình quân tức thời', async () => {
    a = await product('E2E Hàng A');
    const first = await receive(a, '2019-03-01', 10, 100_000);
    const o1 = await order(a, '2019-03-05', 4);
    await deliver(o1.id, '2019-03-05', 4); // 4 × 100.000
    await receive(a, '2019-03-10', 10, 130_000); // (6 × 100.000 + 10 × 130.000) / 16 = 118.750
    second = await order(a, '2019-03-15', 5);
    await deliver(second.id, '2019-03-15', 5); // 5 × 118.750
    await count(a, '2019-03-20', 10); // thiếu 1 × 118.750
    await freight(first, '2019-03-21', 230_000); // vào kho hết: (10 × 118.750 + 230.000) / 10 = 141.750
    await giveBack(o1, '2019-03-25', 1); // nhập lại 100.000
    expect(await costs(a)).toEqual([100_000, 100_000, 130_000, 118_750, 118_750, 100_000]);
    before.march = await net('632', '2019-03-01', '2019-03-31');
    expect(before.march).toBe(400_000 + 593_750 - 100_000);

    b = await product('E2E Vật tư B');
    tp = await product('E2E Thành phẩm', 'THANH_PHAM');
    await manager.put('/api/bom-lines', { replacements: [{ finishedProductId: tp, lines: [{ componentId: b, quantityPerUnit: 3 }] }] }).expect(200);
    await receive(b, '2019-04-01', 10, 50_000);
    await prisma.product.update({ where: { id: b }, data: { defaultWarehouseId: WH } });
    const made = await order(tp, '2019-04-02', 2);
    const lsx = (await manager.post(`/api/sales-orders/${made.id}/production-orders`).expect(201)).body.created[0];
    await manager.post(`/api/production-orders/${lsx.id}/start`, { date: '2019-04-02' }).expect(200); // 6 × 50.000
    await manager.post('/api/accounting/production-costs', { orderId: lsx.id, kind: 'NHAN_CONG', amount: 120_000, date: '2019-04-03', creditAccount: '334' }).expect(201);
    const lot2 = await receive(b, '2019-04-05', 10, 70_000); // (4 × 50.000 + 10 × 70.000) / 14 = 64.285,7143
    await manager.post(`/api/production-orders/${lsx.id}/complete`, { producedQuantity: 2, date: '2019-04-06' }).expect(200); // (300.000 + 120.000) / 2 = 210.000
    const wh = (await prisma.stockLevel.findFirstOrThrow({ where: { productId: tp, quantity: { gt: 0 } } })).warehouseId;
    await manager.post(`/api/sales-orders/${made.id}/deliver`, { date: '2019-04-08', items: [{ lineIndex: 0, quantity: 1, warehouseId: wh }] }).expect(200); // 210.000
    const o3 = await order(b, '2019-04-09', 8);
    await deliver(o3.id, '2019-04-09', 8); // 8 × 64.285,7143 = 514.286
    await freight(lot2, '2019-04-10', 100_000); // còn 6 / 10: 60.000 vào kho, 40.000 vào 632
    await giveBack(second, '2019-04-20', 2); // hàng bán tháng 3: nhập lại 2 × 118.750
    before.april = await net('632', '2019-04-01', '2019-04-30');
    expect(before.april).toBe(210_000 + 514_286 + 40_000 - 237_500);
    costsBefore = [...(await costs(a)), ...(await costs(b)), ...(await costs(tp))];
    await matched('2019-04-30');
  });

  it('chưa chọn bình quân cuối kỳ thì không tính được; chức vụ không có quyền bị từ chối', async () => {
    expect((await manager.get('/api/accounting/costing?year=2019').expect(200)).body.method).toBe('TUC_THOI');
    await run('2019-03').expect(400);
    await sale.post('/api/accounting/costing/run', { month: '2019-03' }).expect(403);
    await manager.post('/api/accounting/costing/method', { method: 'LINH_TINH' }).expect(400);
    await manager.post('/api/accounting/costing/method', { method: 'CUOI_KY' }).expect(200);
    await run('2019-13').expect(400);
    expect([(await month('2019-01')).status, (await month('2019-03')).status]).toEqual(['TRONG', 'CHUA_TINH']);
    expect((await manager.get('/api/accounting/closing?year=2019').expect(200)).body.costingPending).toEqual(['2019-02', '2019-03', '2019-04']);
  });

  it('tính tháng 3: mọi phiếu xuất cùng giá 126.500, một bút toán điều chỉnh, xem trước đúng bằng kết quả', async () => {
    const preview = (await manager.get('/api/accounting/costing/preview?month=2019-03').expect(200)).body;
    expect(await costs(a)).toEqual(costsBefore.slice(0, 7)); // xem trước không ghi gì
    const r = (await run('2019-03').expect(200)).body;
    // (1.000.000 + 1.300.000 + 230.000) / 20 = 126.500
    expect(await costs(a)).toEqual([100_000, 126_500, 130_000, 126_500, 126_500, 126_500, 118_750]);
    // bán 9: +144.750; khách trả 1: −26.500; kiểm kê thiếu 1: +7.750
    expect(r).toMatchObject({ month: '2019-03', products: 1, skipped: 0, cogsDelta: 126_000 });
    expect(await net('632', '2019-03-01', '2019-03-31')).toBe(before.march + 126_000);
    const saved = (await manager.get('/api/accounting/costing/result?month=2019-03').expect(200)).body;
    expect(saved).toEqual(preview);
    expect((saved.rows as CostRow[])[0]).toMatchObject({ productId: a, average: 126_500, outValue: 10 * 126_500, closingQuantity: 11, closingValue: 11 * 126_500 });
    expect(saved.entry).toEqual([{ accountCode: '156', debit: 0, credit: 126_000 }, { accountCode: '632', debit: 126_000, credit: 0 }]);
    await matched('2019-03-31');
    await matched('2019-04-30');
    const entry = await prisma.journalEntry.findFirstOrThrow({ where: { source: 'COSTING' } });
    expect(entry.date.toISOString().slice(0, 10)).toBe('2019-03-31');
    await manager.post(`/api/accounting/journal/${entry.id}/reverse`).expect(400);
    expect((await prisma.auditLog.findFirst({ where: { action: 'accounting.costing_run' } }))?.summary).toContain('03/2019');
  });

  it('tính tháng 4: giá vật tư đi vào giá thành phẩm, chi phí mua hàng nằm hết trong giá, hàng trả của tháng 3 theo giá mới của tháng 3', async () => {
    const r = (await run('2019-04').expect(200)).body;
    // B: (500.000 + 700.000 + 100.000) / 20 = 65.000; thành phẩm (6 × 65.000 + 120.000) / 2 = 255.000
    expect(await costs(b)).toEqual([50_000, 65_000, 70_000, 65_000]);
    expect(await costs(tp)).toEqual([255_000, 255_000]);
    expect((await costs(a)).at(-1)).toBe(126_500);
    // thành phẩm +45.000; B bán 8: 520.000 − 514.286; chi phí mua hàng về kho −40.000; khách trả 2: −15.500
    expect(r.cogsDelta).toBe(45_000 + 5_714 - 40_000 - 15_500);
    expect(await net('154')).toBe(0);
    expect(await net('155')).toBe(255_000);
    expect([await avg(a), await avg(b), await avg(tp)]).toEqual([126_500, 65_000, 255_000]);
    await matched('2019-04-30');
    expect((await months()).filter((m) => m.run).map((m) => [m.month, m.status, m.run!.canUndo])).toEqual([['2019-03', 'DA_TINH', false], ['2019-04', 'DA_TINH', true]]);
  });

  it('nhập bổ sung vào tháng 3: cả hai tháng cần tính lại; tính lại thay lần cũ, không cộng dồn', async () => {
    await receive(a, '2019-03-28', 10, 100_000);
    expect([(await month('2019-03')).status, (await month('2019-04')).status]).toEqual(['CAN_TINH_LAI', 'CAN_TINH_LAI']);
    await run('2019-03').expect(200);
    expect([(await month('2019-03')).status, (await month('2019-04')).status]).toEqual(['DA_TINH', 'CAN_TINH_LAI']);
    const average = 117_666.6667; // 3.530.000 / 30
    expect((await costs(a))[1]).toBe(average);
    await run('2019-04').expect(200);
    expect((await costs(a)).at(-1)).toBe(average);
    expect((await month('2019-04')).status).toBe('DA_TINH');
    await matched('2019-03-31');
    await matched('2019-04-30');
    expect(await prisma.costingRun.count({ where: { reversedAt: null } })).toBe(2);
    // bán 9 theo giá mới, khách trả 1, thiếu 1: 9 × giá mới + phần chênh của kiểm kê so với giá đã ghi
    expect(await net('632', '2019-03-01', '2019-03-31')).toBeCloseTo(8 * average + (average - 118_750), -1);
  });

  it('đã kết chuyển hoặc khoá sổ thì không tính lại được', async () => {
    const closing = (await manager.post('/api/accounting/closing', { date: '2019-04-30' }).expect(200)).body;
    expect((await run('2019-04').expect(400)).body.message).toContain('kết chuyển');
    await manager.post(`/api/accounting/closing/${closing.id}/reverse`).expect(200);
    await prisma.companyInfo.update({ where: { id: 1 }, data: { lockDate: new Date('2019-03-31') } });
    expect((await run('2019-03').expect(400)).body.message).toContain('khoá sổ');
    expect((await month('2019-04')).blocker).toBeNull();
    await prisma.companyInfo.update({ where: { id: 1 }, data: { lockDate: null } });
  });

  it('huỷ tính giá: tháng gần nhất trước; phiếu kho và sổ cái về như trước khi tính', async () => {
    const march = (await month('2019-03')).run!.id, april = (await month('2019-04')).run!.id;
    expect((await manager.post(`/api/accounting/costing/${march}/undo`).expect(400)).body.message).toContain('04/2019');
    await manager.post(`/api/accounting/costing/${april}/undo`).expect(200);
    await manager.post(`/api/accounting/costing/${april}/undo`).expect(400); // đã huỷ
    await manager.post(`/api/accounting/costing/${march}/undo`).expect(200);
    const now = await costs(a);
    now.splice(6, 1); // phiếu nhập bổ sung 28/03
    expect([...now, ...(await costs(b)), ...(await costs(tp))]).toEqual(costsBefore);
    expect(await prisma.warehouseVoucherLine.count({ where: { provisionalCost: { not: null } } })).toBe(0);
    expect(await prisma.purchaseCostAllocation.count({ where: { costedValue: { not: null } } })).toBe(0);
    expect([await net('632', '2019-03-01', '2019-03-31'), await net('632', '2019-04-01', '2019-04-30')]).toEqual([before.march, before.april]);
    expect(await net('154')).toBe(0);
    await matched('2019-04-30');
    expect((await month('2019-03')).status).toBe('CHUA_TINH');
  });
});
