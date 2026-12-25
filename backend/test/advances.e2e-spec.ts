// Tạm ứng nhân viên (TK 141), thanh lý tài sản cố định và ghi giảm công cụ dụng cụ. Chạy trên database riêng nt_qa_advances (tạo lại mỗi lần)
// với năm 2019, xa dữ liệu demo. Số liệu tính tay, ghi cạnh từng bước.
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
const QA_DB = 'nt_qa_advances';
const QA_URL = withDatabase(MAIN_URL, QA_DB);
const PASSWORD = 'QaMatKhau2026';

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

interface Advance { id: string; code: string; remaining: number; voucherCode: string; isCancelled: boolean; settlements: { id: string; spent: number; refund: number; topUp: number; voucherCode?: string }[] }

describe('Tạm ứng, thanh lý tài sản, ghi giảm công cụ (e2e)', () => {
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
  let accountId = '';
  let employeeId = '';

  /** Phát sinh Nợ − Có của một TK trên sổ cái năm 2019. */
  const net = async (code: string) => {
    const s = await prisma.journalLine.aggregate({ where: { accountCode: code, entry: { date: { gte: new Date('2019-01-01'), lte: new Date('2019-12-31') } } }, _sum: { debit: true, credit: true } });
    return (s._sum.debit?.toNumber() ?? 0) - (s._sum.credit?.toNumber() ?? 0);
  };
  const nets = async (...codes: string[]) => Object.fromEntries(await Promise.all(codes.map(async (c) => [c, await net(c)])));
  const fund = async () => ((await manager.get('/api/cash-accounts').expect(200)).body as { id: string; balance: number }[]).find((a) => a.id === accountId)!.balance;
  const vat = async () => (await manager.get('/api/accounting/vat/summary?from=2019-01-01&to=2019-12-31').expect(200)).body.reconciliation as { outputDifference: number; inputDifference: number };
  const flow = async () => (await manager.get('/api/accounting/cash-flow?from=2019-01-01&to=2019-12-31').expect(200)).body as { items: { code: string; amount: number }[]; check: { difference: number } };
  const item = (f: { items: { code: string; amount: number }[] }, code: string) => f.items.find((i) => i.code === code)?.amount ?? 0;
  const voucherId = async (code: string) => (await prisma.cashVoucher.findUniqueOrThrow({ where: { code } })).id;
  const reverse = async (refType: string, source: string) => {
    const e = await prisma.journalEntry.findFirstOrThrow({ where: { refType, source: source as never, isReversal: false }, orderBy: { createdAt: 'desc' } });
    return manager.post(`/api/accounting/journal/${e.id}/reverse`, {});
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
    const fund = (await manager.post('/api/cash-accounts', { name: 'E2E Quỹ tạm ứng', type: 'TIEN_MAT', openingBalance: 100_000_000 }).expect(201)).body.id as string;
    accountId = fund;
    employeeId = (await manager.post('/api/accounting/employees', { name: 'Nguyễn Văn Tạm', center: 'QUAN_LY', baseSalary: 9_000_000 }).expect(201)).body.id;
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    process.env.DATABASE_URL = savedUrl;
  });

  // ---------- Tạm ứng ----------
  let tu: Advance;
  const settle = (body: object) => manager.post(`/api/advances/${tu.id}/settlements`, body);
  const invoice = { invoiceSeries: 'C19TAA', invoiceNo: '101', invoiceDate: '2019-03-08', sellerName: 'Khách sạn Biển', sellerTaxCode: '0400111222' };

  it('chi tạm ứng: Nợ 141 / Có tiền, kể cả khi loại thu chi trùng tên do khách tạo ghi TK khác', async () => {
    await prisma.cashCategory.delete({ where: { code: 'CHI_TAM_UNG' } });
    await prisma.cashCategory.create({ data: { code: 'TU_RIENG', name: 'Tạm ứng nhân viên', kind: 'CHI', partnerType: 'KHAC', isDefault: false, isActive: true, sortOrder: 30, defaultAccountCode: '642' } });
    const body = { employeeId, date: '2019-03-01', accountId, amount: 5_000_000, purpose: 'Công tác Đà Nẵng', dueDate: '2019-03-31' };
    await sale.post('/api/advances', body).expect(403);
    await manager.post('/api/advances', { ...body, dueDate: '2019-02-01' }).expect(400);
    await manager.post('/api/advances', { ...body, employeeId: 'khong-co' }).expect(400);
    tu = (await manager.post('/api/advances', body).expect(201)).body;
    expect(tu.code).toMatch(/^TU/);
    expect(tu.remaining).toBe(5_000_000);
    expect(await nets('141', '111', '642')).toEqual({ 141: 5_000_000, 111: -5_000_000, 642: 0 });
    expect(await fund()).toBe(95_000_000);
    // Danh sách nhân viên cho người lập tạm ứng không kèm lương.
    expect(Object.keys((await manager.get('/api/advances/employees').expect(200)).body[0]).sort()).toEqual(['code', 'id', 'name']);
  });

  it('quyết toán ba lần: một phần, có hoàn lại, chi vượt thì chi thêm', async () => {
    // Lần 1: 642 1.000.000 + thuế 10% = 1.100.000; 641 500.000 → còn 3.400.000
    const first = { date: '2019-03-10', lines: [{ accountCode: '642', description: 'Khách sạn', amount: 1_000_000, vatRate: 10, ...invoice }, { accountCode: '641', description: 'Taxi', amount: 500_000 }] };
    await settle({ ...first, lines: [{ accountCode: '642', amount: 1_000_000, vatRate: 10 }] }).expect(400); // có thuế mà thiếu hoá đơn
    await settle({ ...first, lines: [{ accountCode: '156', amount: 1_000_000 }] }).expect(400); // hàng hoá đi qua phiếu nhập
    await settle({ ...first, date: '2019-02-20' }).expect(400); // trước ngày tạm ứng
    await settle({ ...first, refund: 3_400_001, accountId }).expect(400); // hoàn quá phần thừa
    tu = (await settle(first).expect(201)).body;
    expect(tu.remaining).toBe(3_400_000);
    await settle({ ...first, date: '2019-03-11' }).expect(400); // hoá đơn 101 đã ghi

    // Lần 2: chi 2.000.000, hoàn 400.000 → còn 1.000.000
    const second = { date: '2019-03-20', refund: 400_000, lines: [{ accountCode: '642', amount: 2_000_000 }] };
    await settle(second).expect(400); // chưa chọn quỹ nhận tiền
    tu = (await settle({ ...second, accountId }).expect(201)).body;
    expect(tu.remaining).toBe(1_000_000);
    expect(await fund()).toBe(95_400_000);

    // Lần 3: chi 1.300.000 → công ty chi thêm 300.000, còn 0
    tu = (await settle({ date: '2019-03-25', accountId, lines: [{ accountCode: '642', amount: 1_300_000 }] }).expect(201)).body;
    expect(tu.settlements.map((s) => [s.spent, s.refund, s.topUp])).toEqual([[1_600_000, 0, 0], [2_000_000, 400_000, 0], [1_300_000, 0, 300_000]]);
    expect(tu.remaining).toBe(0);
    expect(await nets('141', '642', '641', '133', '111')).toEqual({ 141: 0, 642: 4_300_000, 641: 500_000, 133: 100_000, 111: -4_900_000 });
    expect(await fund()).toBe(95_100_000);
  });

  it('hoá đơn trên quyết toán vào bảng kê mua vào và khớp TK 133', async () => {
    const rows = (await manager.get('/api/accounting/vat/inputs?from=2019-03-01&to=2019-03-31').expect(200)).body.rows as { number: string; supplierName: string; taxable: number; vat: number; refs: string }[];
    expect(rows.map((r) => [r.number, r.supplierName, r.taxable, r.vat, r.refs])).toEqual([['101', 'Khách sạn Biển', 1_000_000, 100_000, tu.code]]);
    expect((await vat()).inputDifference).toBe(0);
    expect((await flow()).check.difference).toBe(0);
  });

  it('một hoá đơn chỉ ghi một lần: giữa quyết toán tạm ứng, hoá đơn mua hàng và nhận hàng', async () => {
    const supplierId = (await manager.post('/api/suppliers', { name: 'Khách sạn Biển', taxCode: '0400111222', creditDays: 0 }).expect(201)).body.id as string;
    const bill = (invoiceNo: string) => ({ supplierId, date: '2019-03-12', invoiceSeries: 'c19taa', invoiceNo, invoiceDate: '2019-03-08', lines: [{ accountCode: '642', description: 'Khách sạn', amount: 1_000_000, vatRate: 10 }] });
    const refused = await manager.post('/api/purchase-bills', bill('101')).expect(409); // đã ở quyết toán tạm ứng
    expect(refused.body.message).toContain(tu.code);
    const billId = (await manager.post('/api/purchase-bills', bill('102')).expect(201)).body.id as string;
    const other = (await manager.post('/api/advances', { employeeId, date: '2019-03-12', accountId, amount: 2_000_000, purpose: 'E2E hoá đơn' }).expect(201)).body as Advance;
    const line = { date: '2019-03-13', lines: [{ accountCode: '642', amount: 1_000_000, vatRate: 10, ...invoice, invoiceNo: '102' }] };
    await manager.post(`/api/advances/${other.id}/settlements`, line).expect(400);
    await manager.post(`/api/advances/${other.id}/settlements`, { ...line, lines: [{ ...line.lines[0], sellerTaxCode: undefined }] }).expect(400); // quên mã số thuế: so theo tên người bán
    // Nhận hàng của đơn nhập cũng không nhận lại hoá đơn đã quyết toán.
    const productId = (await prisma.product.findFirstOrThrow({ where: { isActive: true, type: 'VAT_TU' } })).id;
    const order = (await manager.post('/api/purchase-orders', { supplierId, date: '2019-03-12', lines: [{ productId, quantity: 1, unitPrice: 1_000 }] }).expect(201)).body as { id: string };
    await manager.post(`/api/purchase-orders/${order.id}/send`).expect(200);
    await manager.post(`/api/purchase-orders/${order.id}/receive`, { date: '2019-03-12', items: [{ lineIndex: 0, quantity: 1, warehouseId: 'wh-vattu' }], invoiceSeries: 'C19TAA', invoiceNo: '101' }).expect(409);
    // Dọn: huỷ hoá đơn mua và tạm ứng phụ.
    await manager.post(`/api/advances/${other.id}/cancel`, {}).expect(200);
    await manager.post(`/api/purchase-bills/${billId}/cancel`, {}).expect(200);
  });

  it('phiếu và bút toán của tạm ứng không huỷ, không lập ở màn hình khác', async () => {
    await manager.post('/api/cash-vouchers', { date: '2019-03-05', kind: 'CHI', category: 'Tạm ứng nhân viên', partnerType: 'KHAC', accountId, amount: 1_000 }).expect(400);
    await manager.post(`/api/cash-vouchers/${await voucherId(tu.voucherCode)}/cancel`, {}).expect(400);
    await manager.post(`/api/cash-vouchers/${await voucherId(tu.settlements[1].voucherCode!)}/cancel`, {}).expect(400);
    expect((await reverse('AdvanceSettlement', 'ADVANCE')).status).toBe(400);
    await manager.post(`/api/advances/${tu.id}/cancel`, {}).expect(400); // còn lần quyết toán
  });

  it('huỷ từng lần quyết toán rồi huỷ tạm ứng: quỹ và mọi TK về như cũ', async () => {
    const cancel = (i: number) => manager.post(`/api/advances/settlements/${tu.settlements[i].id}/cancel`, { reason: 'E2E' });
    const back = (await cancel(2).expect(200)).body as Advance;
    expect(back.remaining).toBe(1_000_000);
    expect(await net('141')).toBe(1_000_000);
    expect(await fund()).toBe(95_400_000);
    await cancel(2).expect(400);
    await cancel(1).expect(200);
    await cancel(0).expect(200);
    expect(await nets('141', '642', '641', '133')).toEqual({ 141: 5_000_000, 642: 0, 641: 0, 133: 0 });
    const done = (await manager.post(`/api/advances/${tu.id}/cancel`, { reason: 'E2E' }).expect(200)).body as Advance;
    expect([done.isCancelled, done.remaining]).toEqual([true, 0]);
    expect(await nets('141', '111')).toEqual({ 141: 0, 111: 0 });
    expect(await fund()).toBe(100_000_000);
    expect((await vat()).inputDifference).toBe(0);
  });

  // ---------- Tài sản cố định ----------
  it('thanh lý tài sản: ghi giảm nguyên giá, thu tiền, thuế đầu ra; huỷ thì mọi TK về như cũ', async () => {
    // Nguyên giá 120.000.000, 60 tháng = 2.000.000 / tháng, đã hao mòn trước 24.000.000. Trích tháng 3 → 26.000.000, còn 94.000.000.
    const base = { name: 'Xe tải', cost: 120_000_000, usageStartDate: '2018-01-10', usefulLifeMonths: 60 };
    await manager.post('/api/accounting/assets', { ...base, openingAccumulated: 120_000_001 }).expect(400);
    await manager.post('/api/accounting/assets', { ...base, openingAccumulated: 24_000_000 }).expect(201);
    await manager.post('/api/accounting/assets', { name: 'Máy mới', cost: 60_000_000, usageStartDate: '2019-06-01', usefulLifeMonths: 60 }).expect(201);
    const assets = async () => (await manager.get('/api/accounting/assets').expect(200)).body as { id: string; name: string; status: string; accumulated: number; remaining: number; lastPeriod?: string }[];
    const truck = async () => (await assets()).find((a) => a.name === 'Xe tải')!;
    // Máy mới dùng từ tháng 6: tháng 3 không trích.
    expect((await manager.post('/api/accounting/assets/depreciate', { period: '2019-03' })).body).toMatchObject({ count: 1, total: 2_000_000 });
    // Khấu hao huỷ được cả tháng rồi trích lại; bút toán không đảo riêng lẻ (đảo riêng thì số đã hao mòn không giảm theo).
    expect((await reverse('Depreciation', 'MANUAL')).status).toBe(400);
    const undoMonth = (period: string) => manager.post('/api/accounting/assets/depreciate/undo', { period });
    for (let i = 0; i < 2; i++) {
      expect((await undoMonth('2019-03').expect(200)).body).toMatchObject({ count: 1, total: 2_000_000 });
      expect([await net('214'), (await truck()).accumulated]).toEqual([0, 24_000_000]);
      expect((await manager.post('/api/accounting/assets/depreciate', { period: '2019-03' })).body.total).toBe(2_000_000);
      expect(await net('214')).toBe(-2_000_000);
    }
    await undoMonth('2019-02').expect(400);
    await manager.post('/api/accounting/assets/depreciate', { period: '2099-01' }).expect(400); // tháng chưa tới
    const a = await truck();
    expect(a).toMatchObject({ accumulated: 26_000_000, remaining: 94_000_000, lastPeriod: '2019-03' });

    const url = `/api/accounting/assets/${a.id}/dispose`;
    const body = { date: '2019-03-31', reason: 'Bán lại', proceeds: 50_000_000, vatRate: 10, accountId, buyerName: 'Công ty Mua Xe', invoiceSeries: 'C19TBB', invoiceNo: '7' };
    await sale.post(url, body).expect(403);
    await manager.post(url, { ...body, date: '2019-02-28' }).expect(400); // đã khấu hao tháng 3
    await manager.post(url, { ...body, accountId: undefined }).expect(400);
    const r = (await manager.post(url, body).expect(200)).body as { remaining: number; vat: number; voucherCode: string };
    expect(r).toMatchObject({ remaining: 94_000_000, vat: 5_000_000 });
    // 214: trích 2.000.000 bên Có, ghi giảm 26.000.000 bên Nợ. 711: thu 55.000.000, tách thuế 5.000.000.
    expect(await nets('211', '214', '811', '711', '3331', '111')).toEqual({ 211: -120_000_000, 214: 24_000_000, 811: 94_000_000, 711: -50_000_000, 3331: -5_000_000, 111: 55_000_000 });
    expect(await truck()).toMatchObject({ status: 'DA_THANH_LY', remaining: 0 });
    await manager.post(url, body).expect(400);
    await undoMonth('2019-03').expect(400); // đã thanh lý theo số hao mòn này

    const f = await flow();
    expect([item(f, '22'), f.check.difference]).toEqual([55_000_000, 0]); // tiền thanh lý thuộc hoạt động đầu tư
    const out = (await manager.get('/api/accounting/vat/outputs?from=2019-03-01&to=2019-03-31').expect(200)).body.rows as { number: string; vat: number }[];
    expect(out.map((x) => [x.number, x.vat])).toEqual([['7', 5_000_000]]);
    expect((await vat()).outputDifference).toBe(0);
    expect((await manager.post('/api/accounting/assets/depreciate', { period: '2019-04' })).body.total).toBe(0);
    await manager.post(`/api/cash-vouchers/${await voucherId(r.voucherCode)}/cancel`, {}).expect(400);
    expect((await reverse('AssetDisposal', 'ASSET')).status).toBe(400);

    await manager.post(`${url}/undo`, { reason: 'E2E' }).expect(200);
    expect(await nets('211', '214', '811', '711', '3331', '111')).toEqual({ 211: 0, 214: -2_000_000, 811: 0, 711: 0, 3331: 0, 111: 0 });
    expect(await truck()).toMatchObject({ status: 'DANG_DUNG', remaining: 94_000_000 });
    expect(item(await flow(), '22')).toBe(0);
    expect((await vat()).outputDifference).toBe(0);
    await manager.post(`${url}/undo`, {}).expect(400);

    // Thanh lý lại, không thu tiền: chỉ ghi giảm.
    await manager.post(url, { date: '2019-04-02', reason: 'Hỏng' }).expect(200);
    expect(await nets('211', '811', '711')).toEqual({ 211: -120_000_000, 811: 94_000_000, 711: 0 });
  });

  it('điều chuyển: khấu hao tháng nào vào TK của bộ phận tháng đó; huỷ thì trở lại', async () => {
    const id = (await manager.post('/api/accounting/assets', { name: 'Máy cắt', cost: 36_000_000, usageStartDate: '2019-01-01', usefulLifeMonths: 36, department: 'Văn phòng' }).expect(201)).body.id as string;
    const body = { assetId: id, date: '2019-06-15', toDepartment: 'Cửa hàng', toAccount: '641', reason: 'E2E' };
    await sale.post('/api/accounting/asset-transfers', body).expect(403);
    await manager.post('/api/accounting/asset-transfers', { ...body, toDepartment: 'Văn phòng', toAccount: '642' }).expect(400); // không đổi gì
    await manager.post('/api/accounting/asset-transfers', { ...body, toAccount: '64' }).expect(400);
    await manager.post('/api/accounting/asset-transfers', { ...body, date: '2018-12-31' }).expect(400);
    const t = (await manager.post('/api/accounting/asset-transfers', body).expect(201)).body as { id: string; code: string };
    expect(t.code).toMatch(/^DTS/);
    const one = async () => ((await manager.get('/api/accounting/assets').expect(200)).body as { id: string; department: string; expenseAccount: string; accumulated: number }[]).find((a) => a.id === id)!;
    expect(await one()).toMatchObject({ department: 'Cửa hàng', expenseAccount: '641' });
    // Khấu hao 1.000.000 / tháng: tháng 5 (trước điều chuyển) vào 642, tháng 6 vào 641.
    const delta = async (period: string) => {
      const [a, b] = [await net('641'), await net('642')];
      await manager.post('/api/accounting/assets/depreciate', { period }).expect(200);
      return [(await net('641')) - a, (await net('642')) - b];
    };
    expect(await delta('2019-05')).toEqual([0, 1_000_000]);
    expect((await delta('2019-06'))[0]).toBe(1_000_000); // Máy mới bắt đầu tháng 6 vẫn vào 642
    await manager.post(`/api/accounting/asset-transfers/${t.id}/cancel`, {}).expect(400); // tháng 6 đã trích theo 641
    await manager.post('/api/accounting/asset-transfers', { ...body, date: '2019-06-20', toDepartment: 'Xưởng', toAccount: '642' }).expect(400);
    // Chỉ đổi bộ phận, giữ TK: không vướng khấu hao.
    const next = (await manager.post('/api/accounting/asset-transfers', { ...body, date: '2019-06-20', toDepartment: 'Kho', toAccount: undefined }).expect(201)).body as { id: string };
    await manager.post(`/api/accounting/asset-transfers/${t.id}/cancel`, {}).expect(400); // còn phiếu sau
    await manager.post('/api/accounting/assets/depreciate/undo', { period: '2019-06' }).expect(200);
    await manager.post(`/api/accounting/asset-transfers/${next.id}/cancel`, {}).expect(200);
    await manager.post(`/api/accounting/asset-transfers/${t.id}/cancel`, { reason: 'E2E' }).expect(200);
    await manager.post(`/api/accounting/asset-transfers/${t.id}/cancel`, {}).expect(400);
    expect(await one()).toMatchObject({ department: 'Văn phòng', expenseAccount: '642', accumulated: 1_000_000 });
    await manager.post('/api/accounting/asset-transfers', body).expect(201);
  });

  it('kiểm kê tài sản: số sổ sách tại ngày kiểm kê, đủ tình trạng từng tài sản', async () => {
    const book = async (date: string) => (await manager.get(`/api/accounting/asset-counts/book?date=${date}`).expect(200)).body as { assetId: string; name: string; department?: string; accumulated: number }[];
    const cutter = async (date: string) => (await book(date)).find((b) => b.name === 'Máy cắt');
    // Khấu hao tháng 5 hạch toán ngày 31/5; điều chuyển sang Cửa hàng ngày 15/6. Xe tải đã thanh lý ngày 02/04.
    expect(await cutter('2018-12-31')).toBeUndefined();
    expect(await cutter('2019-05-30')).toMatchObject({ department: 'Văn phòng', accumulated: 0 });
    expect(await cutter('2019-05-31')).toMatchObject({ department: 'Văn phòng', accumulated: 1_000_000 });
    expect(await cutter('2019-06-15')).toMatchObject({ department: 'Cửa hàng', accumulated: 1_000_000 });
    expect((await book('2019-04-01')).some((b) => b.name === 'Xe tải')).toBe(true);
    const rows = await book('2019-06-15');
    expect(rows.some((b) => b.name === 'Xe tải')).toBe(false);
    const lines = rows.map((b) => ({ assetId: b.assetId, condition: b.name === 'Máy cắt' ? 'HONG' : 'TOT' }));
    const body = { date: '2019-06-15', members: 'E2E', lines, extras: [{ name: 'Quạt trần' }] };
    await sale.post('/api/accounting/asset-counts', body).expect(403);
    await manager.post('/api/accounting/asset-counts', { ...body, lines: lines.slice(1) }).expect(400);
    await manager.post('/api/accounting/asset-counts', { ...body, lines: [...lines, lines[0]] }).expect(400);
    await manager.post('/api/accounting/asset-counts', { ...body, lines: lines.map((l) => ({ ...l, condition: 'KHAC' })) }).expect(400);
    const c = (await manager.post('/api/accounting/asset-counts', body).expect(201)).body as { id: string; code: string; lines: { name: string; condition: string; assetId?: string; accumulated: number }[] };
    expect(c.code).toMatch(/^KTS/);
    expect(c.lines).toHaveLength(lines.length + 1);
    expect(c.lines.find((l) => l.name === 'Máy cắt')).toMatchObject({ condition: 'HONG', accumulated: 1_000_000 });
    await manager.post(`/api/accounting/asset-counts/${c.id}/cancel`, {}).expect(200);
    await manager.post(`/api/accounting/asset-counts/${c.id}/cancel`, {}).expect(400);
  });

  // ---------- Công cụ dụng cụ ----------
  it('ghi giảm công cụ: phần chưa phân bổ vào chi phí một lần; huỷ thì phân bổ tiếp', async () => {
    const id = (await manager.post('/api/accounting/prepaid', { name: 'Máy khoan', cost: 12_000_000, startDate: '2019-02-01', allocationMonths: 12, expenseAccount: '642', fundingAccount: '153' }).expect(201)).body.id as string;
    const before = await net('642');
    const allocate = async (period: string) => (await manager.post('/api/accounting/prepaid/allocate', { period })).body.total as number;
    expect(await allocate('2019-02')).toBe(1_000_000);
    const undoAllocate = (period: string) => manager.post('/api/accounting/prepaid/allocate/undo', { period });
    expect((await reverse('PrepaidAllocation', 'MANUAL')).status).toBe(400);
    await undoAllocate('2019-02').expect(200);
    expect([await net('242'), (await net('642')) - before]).toEqual([12_000_000, 0]);
    await undoAllocate('2019-02').expect(400);
    expect(await allocate('2019-02')).toBe(1_000_000);
    const url = `/api/accounting/prepaid/${id}/write-off`;
    await sale.post(url, { date: '2019-03-15', reason: 'Hỏng' }).expect(403);
    await manager.post(url, { date: '2019-01-15', reason: 'Hỏng' }).expect(400);
    await manager.post(url, { date: '2019-03-15', reason: 'Hỏng', accountCode: '999' }).expect(400);
    expect((await manager.post(url, { date: '2019-03-15', reason: 'Hỏng' }).expect(200)).body.amount).toBe(11_000_000);
    expect([await net('242'), (await net('642')) - before]).toEqual([0, 12_000_000]);
    expect(await allocate('2019-03')).toBe(0);
    await undoAllocate('2019-02').expect(400); // đã ghi giảm theo số phân bổ này
    await manager.post(url, { date: '2019-03-15', reason: 'Hỏng' }).expect(400);
    const row = ((await manager.get('/api/accounting/prepaid').expect(200)).body as { id: string; status: string; remaining: number }[]).find((i) => i.id === id)!;
    expect(row).toMatchObject({ status: 'DA_GIAM', remaining: 0 });

    await manager.post(`${url}/undo`).expect(200);
    expect(await net('242')).toBe(11_000_000);
    expect(await allocate('2019-03')).toBe(1_000_000);
    await manager.post(`${url}/undo`).expect(400);
    await manager.post(url, { date: '2019-03-20', reason: 'Mất', accountCode: '811' }).expect(200);
    expect(await net('242')).toBe(0);
  });
});
