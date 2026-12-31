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

  const company = { companyName: 'Công ty E2E Quầy', name: 'Trần Thị B', taxCode: '0101 234 567', address: '1 Phố Huế, Hà Nội', email: 'ketoan@e2e.vn' };
  type Item = { orderId: string; deliveryId: string | null; customerName: string; taxCode: string; retail: boolean; buyer: { name: string; companyName: string } | null };
  const outstandingOf = async (orderId: string) =>
    ((await manager.get(`/api/einvoice/outstanding?from=${DAY}&to=${DAY}`).expect(200)).body.items as Item[]).find((i) => i.orderId === orderId);

  it('khách lấy hoá đơn lúc thanh toán: người mua ghi trên đơn, hoá đơn xuất ra mang đúng người mua đó', async () => {
    const r = (await sell({ amount: 110_000, lines: [line(goods, 1)], buyer: company }).expect(201)).body;
    expect(r.order.invoiceBuyer).toMatchObject({ companyName: 'Công ty E2E Quầy', taxCode: '0101234567' });
    const item = (await outstandingOf(r.order.id))!;
    expect(item).toMatchObject({ customerName: 'Công ty E2E Quầy', taxCode: '0101234567', retail: true, buyer: { companyName: 'Công ty E2E Quầy', name: 'Trần Thị B' } });
    const [exp] = (await manager.post('/api/einvoice/export-data', { items: [{ orderId: item.orderId, deliveryId: item.deliveryId }] }).expect(200)).body;
    expect(exp.invoice.buyer).toMatchObject({ companyName: 'Công ty E2E Quầy', name: 'Trần Thị B', taxCode: '0101234567', address: '1 Phố Huế, Hà Nội' });
  });

  it('người mua không đủ thông tin thì từ chối cả lần bán', async () => {
    const orders = await prisma.salesOrder.count();
    const res = await sell({ amount: 110_000, lines: [line(goods, 1)], buyer: { companyName: 'Công ty thiếu MST', address: 'Hà Nội' } }).expect(400);
    expect(res.body.message).toContain('mã số thuế');
    await sell({ amount: 110_000, lines: [line(goods, 1)], buyer: { email: 'a@b.vn' } }).expect(400);
    expect(await prisma.salesOrder.count()).toBe(orders);
  });

  it('khách quay lại xin hoá đơn: ghi người mua sau khi bán; đã ghi nhận hoá đơn thì không đổi được', async () => {
    const r = (await sell({ amount: 110_000, lines: [line(goods, 1)] }).expect(201)).body;
    expect(r.order.invoiceBuyer ?? null).toBeNull();
    expect(await outstandingOf(r.order.id)).toMatchObject({ retail: true, buyer: null });

    await manager.put(`/api/retail-sales/${r.order.id}/buyer`, { buyer: { name: 'Lê Văn C', idNumber: '0010 9100 0123' } }).expect(200);
    expect(await outstandingOf(r.order.id)).toMatchObject({ customerName: 'Lê Văn C', buyer: { name: 'Lê Văn C', idNumber: '001091000123' } });
    expect(await prisma.auditLog.count({ where: { action: 'order.invoice_buyer', entityId: r.order.id } })).toBe(1);
    await manager.put(`/api/retail-sales/${r.order.id}/buyer`, { buyer: null }).expect(200);
    expect((await prisma.salesOrder.findUniqueOrThrow({ where: { id: r.order.id } })).invoiceBuyer).toBeNull();
    await manager.put(`/api/retail-sales/${r.order.id}/buyer`, { buyer: { name: 'Lê Văn C' } }).expect(200);

    const item = (await outstandingOf(r.order.id))!;
    await manager.post('/api/einvoice/record', { orderId: r.order.id, deliveryId: item.deliveryId, templateCode: '1', series: 'C19TAA', number: '901', issueDate: DAY }).expect(200);
    const listed = (await manager.get(`/api/einvoice?from=${DAY}&to=${DAY}`).expect(200)).body.rows as { orderId: string; customerName: string }[];
    expect(listed.find((x) => x.orderId === r.order.id)?.customerName).toBe('Lê Văn C');
    const res = await manager.put(`/api/retail-sales/${r.order.id}/buyer`, { buyer: { name: 'Người khác' } }).expect(400);
    expect(res.body.message).toContain('gỡ ghi nhận');
  });

  type Daily = { items: { deliveryId: string; orderId: string; orderCode: string; amount: number }[]; total: number; batches: { id: string; status: string; number: string; orderCount: number }[] };
  const daily = async () => (await manager.get(`/api/einvoice/daily?date=${DAY}`).expect(200)).body as Daily;
  let batchId = '';
  let batchedOrder = '';

  it('gộp theo ngày: chỉ đơn bán lẻ khách không lấy hoá đơn lẻ, dòng cộng theo mặt hàng, thuế bằng tổng các đơn', async () => {
    const d = await daily();
    expect(d.items).toHaveLength(2);
    expect(d.total).toBe(550_000);
    const exp = (await manager.post('/api/einvoice/daily/export-data', { date: DAY, deliveryIds: d.items.map((i) => i.deliveryId) }).expect(200)).body;
    expect(exp.ref).toBe('GN20190305');
    expect(exp.invoice.buyer.name).toBe('Người mua không lấy hoá đơn');
    expect(exp.invoice.lines.map((l: { name: string; quantity: number }) => [l.name, l.quantity])).toEqual([['E2E Hàng quầy', 3], ['E2E Thành phẩm quầy', 2]]);
    expect(exp.invoice.groups).toEqual([{ vat: '10', taxable: 500_000, vatAmount: 50_000 }]);
    expect(exp.invoice.total).toBe(550_000);
  });

  it('ghi nhận hoá đơn gộp: số không trùng hoá đơn lẻ, ngày không trước ngày bán; xong thì các đơn rời danh sách cần lập và vào bảng kê', async () => {
    const d = await daily();
    const ids = d.items.map((i) => i.deliveryId);
    const rec = (over: object) => manager.post('/api/einvoice/daily/record', { date: DAY, deliveryIds: ids, templateCode: '1', series: 'C19TAA', number: '902', issueDate: DAY, ...over });
    expect((await rec({ number: '0901' }).expect(409)).body.message).toContain('đã ghi nhận cho');
    await rec({ issueDate: '2019-03-04' }).expect(400);
    const b = (await rec({}).expect(200)).body;
    expect(b).toMatchObject({ status: 'ISSUED', number: '902', orderCount: 2, total: 550_000 });
    batchId = b.id;
    batchedOrder = d.items[0].orderId;

    expect((await daily()).items).toHaveLength(0);
    const out = (await manager.get(`/api/einvoice/outstanding?from=${DAY}&to=${DAY}`).expect(200)).body.items as { deliveryId: string }[];
    expect(out.some((i) => ids.includes(i.deliveryId))).toBe(false);
    const vat = (await manager.get('/api/accounting/vat/outputs?from=2019-03-01&to=2019-03-31').expect(200)).body;
    const row = vat.rows.find((r: { number: string }) => r.number === '902');
    expect(row).toMatchObject({ buyerName: 'Người mua không lấy hoá đơn', taxable: 500_000, vat: 50_000, orderCode: 'Gộp 2 đơn bán lẻ' });
    const list = (await manager.get(`/api/einvoice?from=${DAY}&to=${DAY}`).expect(200)).body.rows as { id: string; batch: boolean }[];
    expect(list.find((r) => r.id === batchId)?.batch).toBe(true);
  });

  it('đơn đã gộp không xuất / ghi nhận hoá đơn lẻ, không ghi người mua; số của hoá đơn gộp không dùng lại cho hoá đơn lẻ', async () => {
    const order = await prisma.salesOrder.findUniqueOrThrow({ where: { id: batchedOrder }, include: { deliveries: true } });
    const res = await manager.post('/api/einvoice/record', { orderId: order.id, deliveryId: order.deliveries[0].id, templateCode: '1', series: 'C19TAA', number: '903', issueDate: DAY }).expect(400);
    expect(res.body.message).toContain('hoá đơn gộp');
    await manager.put(`/api/retail-sales/${order.id}/buyer`, { buyer: { name: 'Khách đòi sau' } }).expect(400);
    const other = (await sell({ amount: 110_000, lines: [line(goods, 1)], buyer: { name: 'Người mua lẻ' } }).expect(201)).body;
    const item = (await outstandingOf(other.order.id))!;
    const dup = await manager.post('/api/einvoice/record', { orderId: other.order.id, deliveryId: item.deliveryId, templateCode: '1', series: 'C19TAA', number: '902', issueDate: DAY }).expect(409);
    expect(dup.body.message).toContain('hoá đơn gộp ngày 05/03/2019');
  });

  it('gỡ ghi nhận hoá đơn gộp: các đơn trở lại danh sách chờ gộp, số đó ghi nhận lại được', async () => {
    await manager.post(`/api/einvoice/daily/${batchId}/void`, { reason: 'Nhập nhầm số' }).expect(200);
    await manager.post(`/api/einvoice/daily/${batchId}/void`, { reason: 'Lần hai' }).expect(400);
    const d = await daily();
    expect(d.items).toHaveLength(2);
    expect(d.batches.find((b) => b.id === batchId)?.status).toBe('VOID');
    await manager.post('/api/einvoice/daily/record', { date: DAY, deliveryIds: d.items.map((i) => i.deliveryId), templateCode: '1', series: 'C19TAA', number: '902', issueDate: DAY }).expect(200);
    expect(await prisma.auditLog.count({ where: { action: { in: ['einvoice.batch_record', 'einvoice.batch_void'] } } })).toBe(3);
  });

  it('đơn thường không đổi người mua qua đường bán lẻ', async () => {
    const order = await prisma.salesOrder.findFirstOrThrow({ where: { isRetail: false } });
    await manager.put(`/api/retail-sales/${order.id}/buyer`, { buyer: { name: 'X' } }).expect(400);
  });

  // ---------- Mã vạch, trả hai cách, ca bán ----------
  const TODAY = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

  it('mã vạch: lưu, không trùng giữa hai mặt hàng, không gửi thì giữ, null thì bỏ', async () => {
    const body = { name: 'E2E Có mã vạch', type: 'VAT_TU', baseUnit: 'Cái', retailPrice: 100_000 };
    const p = (await manager.post('/api/products', { ...body, barcode: '8934567890123' }).expect(201)).body;
    expect(p.barcode).toBe('8934567890123');
    const dup = await manager.post('/api/products', { ...body, name: 'E2E Trùng mã vạch', barcode: '8934567890123' }).expect(409);
    expect(dup.body.message).toContain(p.code);
    await manager.post('/api/products', { ...body, barcode: 'có dấu cách' }).expect(400);
    expect((await manager.put(`/api/products/${p.id}`, body).expect(200)).body.barcode).toBe('8934567890123');
    expect((await manager.put(`/api/products/${p.id}`, { ...body, barcode: null }).expect(200)).body.barcode).toBeNull();
    await manager.post('/api/products', { ...body, name: 'E2E Dùng lại mã vạch', barcode: '8934567890123' }).expect(201);
  });

  let bank = '';
  it('khách trả hai cách: hai phiếu thu vào hai quỹ, cộng lại bằng đơn, không còn nợ, sổ cái đủ hai bên', async () => {
    bank = ((await manager.get('/api/retail-sales/config').expect(200)).body as Config).accounts.find((x) => x.type === 'NGAN_HANG')!.id;
    const orders = await prisma.salesOrder.count();
    const pay = (second: object) => sell({ date: TODAY, amount: 330_000, lines: [line(goods, 3)], second });
    await pay({ accountId: cash, amount: 100_000 }).expect(400);
    await pay({ accountId: bank, amount: 330_000 }).expect(400);
    await pay({ accountId: bank, amount: 0 }).expect(400);
    await pay({ accountId: 'khong-co', amount: 100_000 }).expect(400);
    expect(await prisma.salesOrder.count()).toBe(orders);

    const r = (await pay({ accountId: bank, amount: 230_000 }).expect(201)).body;
    expect(r.receipts.map((x: { accountId: string; amount: number }) => [x.accountId, x.amount])).toEqual([[cash, 100_000], [bank, 230_000]]);
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    const owed = ((await manager.get('/api/receivables').expect(200)).body as { partnerId: string; balance: number }[]).find((x) => x.partnerId === walkIn.id);
    expect(owed?.balance ?? 0).toBe(0);
    const lines = await prisma.journalLine.findMany({ where: { entry: { refId: { in: r.receipts.map((x: { id: string }) => x.id) } }, debit: { gt: 0 } } });
    expect(lines.map((l) => l.debit.toNumber()).sort((a, b) => a - b)).toEqual([100_000, 230_000]);
  });

  const open = (body: object = {}) => manager.post('/api/retail-shifts', { accountId: cash, openingAmount: 200_000, ...body });
  const close = (id: string, amount: number, note?: string) => manager.post(`/api/retail-shifts/${id}/close`, { denominations: [{ value: 10_000, count: amount / 10_000 }], note });

  it('ca bán: tiền phải có gồm tiền đầu ca, tiền mặt bán hàng, thu chi khác trong ca; lệch thì phải ghi lý do', async () => {
    await sale.get('/api/retail-shifts').expect(403);
    await open({ accountId: bank }).expect(400);
    // Phiếu có từ trước khi mở ca: huỷ trong ca thì tiền rời ngăn kéo.
    const before = (await manager.post('/api/cash-vouchers', { kind: 'THU', date: TODAY, category: 'Thu khác', partnerType: 'KHAC', accountId: cash, amount: 40_000, description: 'Trước ca' }).expect(201)).body;
    const s = (await open().expect(201)).body;
    expect(s.code).toMatch(/^CA\d{7}$/);
    await open().expect(409);
    expect((await manager.get('/api/retail-sales/config').expect(200)).body.openShifts).toMatchObject([{ id: s.id, accountId: cash }]);

    // Không gửi ca: đơn vẫn vào ca đang mở của quỹ tiền mặt. Trả hai cách: chỉ phần tiền mặt vào ngăn kéo. Chuyển khoản hết: theo ca màn quầy gửi.
    const a = (await sell({ date: TODAY, amount: 110_000, lines: [line(goods, 1)] }).expect(201)).body;
    await sell({ date: TODAY, amount: 220_000, lines: [line(goods, 2)], shiftId: s.id, second: { accountId: bank, amount: 150_000 } }).expect(201);
    await sell({ date: TODAY, amount: 110_000, lines: [line(goods, 1)], shiftId: s.id, accountId: bank }).expect(201);
    expect((await prisma.salesOrder.findUniqueOrThrow({ where: { id: a.order.id } })).retailShiftId).toBe(s.id);
    await manager.post('/api/cash-vouchers', { kind: 'CHI', date: TODAY, category: 'Chi khác', partnerType: 'KHAC', accountId: cash, amount: 30_000, description: 'Mua nước' }).expect(201);
    await manager.post('/api/cash-vouchers', { kind: 'THU', date: '2019-03-20', category: 'Thu khác', partnerType: 'KHAC', accountId: cash, amount: 990_000, description: 'Ghi bù ngày cũ' }).expect(201);
    await manager.post(`/api/cash-vouchers/${before.id}/cancel`, { reason: 'Thu nhầm' }).expect((r) => expect(r.status).toBeLessThan(300));

    const live = (await manager.get(`/api/retail-shifts/${s.id}`).expect(200)).body;
    expect(live.cash).toEqual({ sales: 180_000, otherIn: 0, otherOut: 70_000, expected: 310_000 });
    expect(live.orders).toBe(3);
    expect(Object.fromEntries(live.payments.map((p: { accountId: string; amount: number }) => [p.accountId, p.amount]))).toEqual({ [cash]: 180_000, [bank]: 260_000 });

    expect((await close(s.id, 300_000).expect(400)).body.message).toContain('thiếu');
    const done = (await close(s.id, 300_000, 'Thối nhầm khách').expect(200)).body;
    expect(done).toMatchObject({ expectedAmount: 310_000, countedAmount: 300_000, difference: -10_000, note: 'Thối nhầm khách', cash: { expected: 310_000 } });
    await close(s.id, 310_000).expect(400);

    // Ca đã kết không nhận thêm đơn; không gửi ca thì vẫn bán được, đơn không thuộc ca nào.
    const orders = await prisma.salesOrder.count();
    expect((await sell({ date: TODAY, amount: 110_000, lines: [line(goods, 1)], shiftId: s.id }).expect(400)).body.message).toContain('đã kết');
    expect(await prisma.salesOrder.count()).toBe(orders);
    const free = (await sell({ date: TODAY, amount: 110_000, lines: [line(goods, 1)] }).expect(201)).body;
    expect((await prisma.salesOrder.findUniqueOrThrow({ where: { id: free.order.id } })).retailShiftId).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: { in: ['retail_shift.open', 'retail_shift.close'] } } })).toBe(2);
  });

  it('đồng thời: hai người cùng mở ca một quỹ thì một ca; bán và kết ca cùng lúc thì ca kết không sót tiền', async () => {
    const opened = await Promise.all([open(), open()]);
    expect(opened.map((r) => r.status).sort()).toEqual([201, 409]);
    const id = opened.find((r) => r.status === 201)!.body.id as string;
    const [sold, closed] = await Promise.all([
      sell({ date: TODAY, amount: 110_000, lines: [line(goods, 1)], shiftId: id }), close(id, 200_000, 'Kiểm thử chạy cùng lúc'),
    ]);
    expect(closed.status).toBe(200);
    expect([201, 400]).toContain(sold.status);
    const inShift = await prisma.salesOrder.count({ where: { retailShiftId: id } });
    expect(inShift).toBe(sold.status === 201 ? 1 : 0);
    expect(closed.body.expectedAmount).toBe(200_000 + inShift * 110_000);
  });

  const statuses = (rs: request.Response[]) => rs.map((r) => r.status).sort();

  it('đồng thời: hai quầy cùng bán món chỉ còn một cái khi công ty không cho xuất quá tồn, đúng một lần bán thành công', async () => {
    const last = (await manager.post('/api/products', { name: 'E2E Món cuối', type: 'VAT_TU', baseUnit: 'Cái', retailPrice: 100_000 }).expect(201)).body.id;
    await manager.post('/api/warehouse-vouchers', { type: 'NHAP', date: '2019-02-01', warehouseId: WH, lines: [{ productId: last, quantity: 1 }] }).expect(201);
    await prisma.companyInfo.update({ where: { id: 1 }, data: { allowNegativeStock: false } });
    const overdraw = { roleId: 'role-manager', permissionCode: 'stock.overdraw' };
    await prisma.rolePermission.deleteMany({ where: overdraw });
    try {
      const counter = await as('quan.ly@ninhtrang.local');
      const orders = await prisma.salesOrder.count();
      const body = { warehouseId: WH, accountId: cash, date: '2019-03-06', amount: 110_000, lines: [line(last, 1)] };
      const rs = await Promise.all([counter.post('/api/retail-sales', body), counter.post('/api/retail-sales', body)]);
      expect(statuses(rs)).toEqual([201, 400]);
      expect(rs.find((r) => r.status === 400)!.body.message).toContain('không đủ tồn');
      expect(await stock(last)).toBe(0);
      expect(await prisma.salesOrder.count()).toBe(orders + 1);
    } finally {
      await prisma.rolePermission.create({ data: overdraw });
      await prisma.companyInfo.update({ where: { id: 1 }, data: { allowNegativeStock: true } });
    }
  });

  const DAY3 = '2019-03-07';
  const pendingOn = async (date: string) =>
    ((await manager.get(`/api/einvoice/daily?date=${date}`).expect(200)).body as Daily).items.map((i) => i.deliveryId);
  const recordBatch = (deliveryIds: string[], number: string) =>
    manager.post('/api/einvoice/daily/record', { date: DAY3, deliveryIds, templateCode: '1', series: 'C19TAA', number, issueDate: DAY3 });

  it('đồng thời: hai người cùng ghi nhận hoá đơn gộp cho cùng các đơn, chỉ một hoá đơn gộp được ghi', async () => {
    for (let i = 0; i < 2; i++) await sell({ date: DAY3, amount: 110_000, lines: [line(goods, 1)] }).expect(201);
    const ids = await pendingOn(DAY3);
    expect(ids).toHaveLength(2);
    const rs = await Promise.all([recordBatch(ids, '960'), recordBatch(ids, '961')]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.find((r) => r.status !== 200)!.status).toBeGreaterThanOrEqual(400);
    expect(await prisma.eInvoiceBatchItem.count({ where: { deliveryId: { in: ids }, isLive: true } })).toBe(2);
    expect(await prisma.eInvoiceBatch.count({ where: { date: new Date(`${DAY3}T00:00:00Z`), status: 'ISSUED' } })).toBe(1);
  });

  it('đồng thời: hoá đơn gộp và hoá đơn lẻ cùng lấy một số, chỉ một bên giữ được số đó', async () => {
    await sell({ date: DAY3, amount: 110_000, lines: [line(goods, 1)] }).expect(201);
    const single = (await sell({ date: DAY3, amount: 110_000, lines: [line(goods, 1)], buyer: { name: 'Người mua đua số' } }).expect(201)).body;
    const ids = await pendingOn(DAY3);
    expect(ids).toHaveLength(1);
    const delivery = (await prisma.salesOrderDelivery.findFirstOrThrow({ where: { orderId: single.order.id } })).id;
    const rs = await Promise.all([
      recordBatch(ids, '970'),
      manager.post('/api/einvoice/record', { orderId: single.order.id, deliveryId: delivery, templateCode: '1', series: 'C19TAA', number: '970', issueDate: DAY3 }),
    ]);
    expect(statuses(rs)).toEqual([200, 409]);
    const holders = await prisma.eInvoiceBatch.count({ where: { number: '970', status: 'ISSUED' } })
      + await prisma.eInvoice.count({ where: { number: '970', status: 'ISSUED' } });
    expect(holders).toBe(1);
  });

  it('hoá đơn gộp chỉ ghi phần khách thực mua: trừ hàng trả và giảm giá, bỏ đơn đã trả hết', async () => {
    const DAY4 = '2019-03-08';
    const make = async (quantity: number) => (await sell({ date: DAY4, amount: quantity * 110_000, lines: [line(goods, quantity)] }).expect(201)).body.order as { id: string; code: string; lines: { id: string }[] };
    const back = (o: { id: string; lines: { id: string }[] }, quantity: number) =>
      manager.post(`/api/sales-orders/${o.id}/returns`, { date: DAY4, warehouseId: WH, reason: 'Khách trả', lines: [{ orderLineId: o.lines[0].id, quantity }] }).expect(201);
    const plain = await make(1), partly = await make(3), gone = await make(2);
    await back(gone, 2);
    await manager.post(`/api/sales-orders/${partly.id}/allowances`, { date: DAY4, reason: 'Hàng xước', lines: [{ orderLineId: partly.lines[0].id, taxable: 30_000 }] }).expect(201);
    await back(partly, 1); // (330.000 − 33.000) / 3 = 99.000

    const d = (await manager.get(`/api/einvoice/daily?date=${DAY4}`).expect(200)).body as { items: { orderCode: string; deliveryId: string; amount: number; reduced: number }[]; total: number };
    expect(d.items.map((i) => [i.orderCode, i.amount, i.reduced])).toEqual([[plain.code, 110_000, 0], [partly.code, 198_000, 132_000]]);
    expect(d.total).toBe(308_000);
    // Danh sách cần lập và dữ liệu xuất ra cùng một cách tính: bỏ đơn đã trả hết, đơn trả một phần chỉ còn phần khách giữ.
    const need = (await manager.get(`/api/einvoice/outstanding?from=${DAY4}&to=${DAY4}`).expect(200)).body.items as { orderId: string; deliveryId: string; orderCode: string; amount: number }[];
    expect(need.map((i) => [i.orderCode, i.amount])).toEqual([[plain.code, 110_000], [partly.code, 198_000]]);
    const single = (await manager.post('/api/einvoice/export-data', { items: need.map((i) => ({ orderId: i.orderId, deliveryId: i.deliveryId })) }).expect(200)).body as { invoice: { total: number } }[];
    expect(single.map((x) => x.invoice.total)).toEqual([110_000, 198_000]);
    const deliveryIds = d.items.map((i) => i.deliveryId);
    const { invoice } = (await manager.post('/api/einvoice/daily/export-data', { date: DAY4, deliveryIds }).expect(200)).body;
    expect(invoice.total).toBe(308_000);
    expect(invoice.groups).toEqual([{ vat: '10', taxable: 280_000, vatAmount: 28_000 }]);
    const b = (await manager.post('/api/einvoice/daily/record', { date: DAY4, deliveryIds, templateCode: '1', series: 'C19TAA', number: '980', issueDate: DAY4 }).expect(200)).body;
    expect(b).toMatchObject({ orderCount: 2, total: 308_000 });
  });
});
