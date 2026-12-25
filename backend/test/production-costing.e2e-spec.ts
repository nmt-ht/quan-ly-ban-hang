// Giá thành nâng cao: phân bổ lương xưởng và chi phí sản xuất chung cho các lệnh, bảng tính giá thành theo kỳ. Database riêng nt_qa_prodcost, tháng 3/2019.
import { QaApp, openQaApp } from './qa-app.js';

interface Overview { pool: { labor: number; overhead: number }; orders: { id: string; code: string; material: number; piecework: number; directLabor: number }[]; runs: { isCancelled: boolean; orders: string[] }[] }
interface SheetRow { code: string; opening: number; material: number; labor: number; overhead: number; finished: number; closing: number; unitCost: number }

describe('Giá thành nâng cao (e2e)', () => {
  let qa: QaApp;
  const M = '2019-03';
  const post = (url: string, body: object = {}) => qa.manager.post(`/api/${url}`, body);
  const get = async <T>(url: string) => (await qa.manager.get(`/api/${url}`).expect(200)).body as T;
  const net = (code: string) => qa.net(code, '2019-01-01', '2019-12-31');
  const overview = () => get<Overview>(`accounting/cost-allocations?month=${M}`);
  const sheet = (m = M) => get<{ rows: SheetRow[]; balance: { ledger: number; wip: number; unallocated: number; difference: number } }>(`accounting/cost-allocations/sheet?month=${m}`);
  const lsx: string[] = [], tp: string[] = [];
  const allocate = (body: object) => post('accounting/cost-allocations', { month: M, labor: 1_000_000, overhead: 600_000, criterion: 'VAT_TU', orderIds: lsx, ...body });

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_prodcost');
    await post('accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    const wh = (await qa.prisma.warehouse.findFirstOrThrow({ orderBy: { id: 'asc' } })).id;
    const supplierId = (await post('suppliers', { name: 'E2E NCC', taxCode: '0312345678', creditDays: 0 }).expect(201)).body.id;
    const customerId = (await post('customers', { name: 'E2E Khách', type: 'LE', creditDays: 0, tagIds: [] }).expect(201)).body.id;
    const product = async (name: string, type: string) => (await post('products', { name, type, baseUnit: 'Cái', retailPrice: 900_000 }).expect(201)).body.id as string;
    const part = await product('E2E Vải', 'VAT_TU');
    await qa.prisma.product.update({ where: { id: part }, data: { defaultWarehouseId: wh } });
    const po = (await post('purchase-orders', { supplierId, date: '2019-03-01', lines: [{ productId: part, quantity: 20, unitPrice: 50_000, vatRate: 0, warehouseId: wh }] }).expect(201)).body.id;
    await post(`purchase-orders/${po}/send`).expect(200);
    await post(`purchase-orders/${po}/receive`, { date: '2019-03-01', items: [{ lineIndex: 0, quantity: 20, warehouseId: wh }] }).expect(200);
    // Lệnh 1: 2 sản phẩm × 3 vải = 300.000. Lệnh 2: 3 sản phẩm × 1 vải = 150.000.
    for (const [name, per, quantity] of [['Áo', 3, 2], ['Mũ', 1, 3]] as const) {
      const id = await product(`E2E ${name}`, 'THANH_PHAM');
      tp.push(id);
      await qa.manager.put('/api/bom-lines', { replacements: [{ finishedProductId: id, lines: [{ componentId: part, quantityPerUnit: per }] }] }).expect(200);
      const order = (await post('sales-orders', { customerId, tagIds: [], orderDate: '2019-03-02', discountAmount: 0, lines: [{ productId: id, unit: 'Cái', quantity, unitPrice: 900_000, vatRate: 0, warehouseId: wh }] }).expect(201)).body.id;
      const x = (await post(`sales-orders/${order}/production-orders`).expect(201)).body.created[0].id as string;
      await post(`production-orders/${x}/start`, { date: '2019-03-02' }).expect(200);
      lsx.push(x);
    }
    // Lương xưởng: 900.000 lương tháng và 100.000 lương khoán gắn lệnh 1. Khấu hao máy 600.000 / tháng vào 154.
    const worker = async (body: object) => (await post('accounting/employees', { center: 'SAN_XUAT', taxMode: 'KHAU_TRU', ...body }).expect(201)).body.id as string;
    await worker({ name: 'Thợ tháng', baseSalary: 900_000 });
    const piece = await worker({ name: 'Thợ khoán', baseSalary: 0, payType: 'KHOAN' });
    await post('accounting/piecework', { employeeId: piece, date: '2019-03-05', description: 'May áo', quantity: 100, unitPrice: 1_000, productionOrderId: lsx[0] }).expect(201);
    await post('accounting/payroll/run', { period: M }).expect(201);
    await post('accounting/assets', { name: 'Máy may', cost: 12_000_000, usageStartDate: '2019-03-01', usefulLifeMonths: 20, expenseAccount: '154' }).expect(201);
    await post('accounting/assets/depreciate', { period: M }).expect(200);
    await post(`production-orders/${lsx[0]}/complete`, { producedQuantity: 2, date: '2019-03-20' }).expect(200);
  }, 240_000);
  afterAll(() => qa?.close());

  it('gom đúng chi phí chung chưa thuộc lệnh nào, bảng giá thành khớp số dư 154', async () => {
    const o = await overview();
    expect(o.pool).toEqual({ labor: 1_000_000, overhead: 600_000 });
    expect(o.orders).toHaveLength(2);
    expect(o.orders[0]).toMatchObject({ material: 300_000, piecework: 100_000, directLabor: 100_000 });
    expect((await sheet()).balance).toEqual({ ledger: 1_750_000, wip: 150_000, unallocated: 1_600_000, difference: 0 });
  });

  it('từ chối: không có quyền, vượt số còn lại, thiếu lệnh, lương ít hơn phần khoán', async () => {
    await qa.sale.post('/api/accounting/cost-allocations', { month: M, labor: 1, overhead: 0, criterion: 'VAT_TU', orderIds: lsx }).expect(403);
    await allocate({ labor: 1_000_001 }).expect(400);
    await allocate({ overhead: 600_001 }).expect(400);
    await allocate({ orderIds: [] }).expect(400);
    await allocate({ orderIds: [lsx[0], 'khong-co'] }).expect(400);
    await allocate({ labor: 50_000 }).expect(400);
    await allocate({ labor: 0, criterion: 'NHAN_CONG', orderIds: [lsx[1]] }).expect(400); // lệnh 2 chưa có nhân công trực tiếp
    await allocate({ month: '2019-13' }).expect(400);
  });

  it('giá tức thời: phần của lệnh đã nghiệm thu vào giá vốn, lệnh đang làm giữ ở dở dang', async () => {
    const cogs = await net('632');
    // Theo vật tư 2 : 1. Lệnh 1: 100.000 khoán + 600.000 + 400.000. Lệnh 2: 300.000 + 200.000.
    expect((await allocate({}).expect(201)).body).toMatchObject({ orders: 2, toCogs: 1_100_000, needsCosting: false });
    expect((await net('632')) - cogs).toBe(1_100_000);
    await allocate({}).expect(400); // mỗi tháng một lần
    const s = await sheet();
    expect(s.rows[0]).toMatchObject({ material: 300_000, labor: 700_000, overhead: 400_000, finished: 1_400_000, closing: 0, unitCost: 700_000 });
    expect(s.rows[1]).toMatchObject({ material: 150_000, labor: 300_000, overhead: 200_000, finished: 0, closing: 650_000 });
    expect(s.balance).toEqual({ ledger: 650_000, wip: 650_000, unallocated: 0, difference: 0 });
    const entry = await qa.prisma.journalEntry.findFirstOrThrow({ where: { refType: 'CostAllocation' } });
    await post(`accounting/journal/${entry.id}/reverse`).expect(400);
    const run = await qa.prisma.costAllocation.findFirstOrThrow({ where: { reversedAt: null } });
    await post(`accounting/cost-allocations/${run.id}/undo`).expect(200);
    await post(`accounting/cost-allocations/${run.id}/undo`).expect(400);
    expect(await net('632')).toBe(cogs);
    expect((await overview()).pool).toEqual({ labor: 1_000_000, overhead: 600_000 });
  });

  it('giá bình quân cuối kỳ: phân bổ theo hệ số rồi tính giá xuất kho thì vào giá thành phẩm', async () => {
    await post('accounting/costing/method', { method: 'CUOI_KY' }).expect(200);
    await post('accounting/costing/run', { month: M }).expect(200);
    const status = async () => (await get<{ months: { month: string; status: string }[] }>('accounting/costing?year=2019')).months.find((x) => x.month === M)!.status;
    expect(await status()).toBe('DA_TINH');
    // 2 áo × 1,5 = 3 mũ × 1: chia đôi. Lệnh 1: 100.000 + 450.000 + 300.000; lệnh 2: 750.000.
    const r = (await allocate({ criterion: 'HE_SO', coefficients: [{ productId: tp[0], value: 1.5 }] }).expect(201)).body;
    expect(r).toMatchObject({ toCogs: 0, needsCosting: true });
    expect(await status()).toBe('CAN_TINH_LAI');
    expect((await sheet()).balance.difference).toBe(850_000); // chờ tính lại giá xuất kho
    await post('accounting/costing/run', { month: M }).expect(200);
    expect((await qa.prisma.product.findUniqueOrThrow({ where: { id: tp[0] } })).avgCost.toNumber()).toBe(575_000); // (300.000 + 850.000) / 2
    expect([await net('155'), await net('154')]).toEqual([1_150_000, 900_000]);
    expect((await sheet()).balance).toMatchObject({ wip: 900_000, difference: 0 });
  });

  it('dở dang chuyển sang tháng sau, nghiệm thu thì hết', async () => {
    await post(`production-orders/${lsx[1]}/complete`, { producedQuantity: 3, date: '2019-04-10' }).expect(200);
    const s = await sheet('2019-04');
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]).toMatchObject({ opening: 900_000, material: 0, finished: 900_000, closing: 0, unitCost: 300_000 });
    expect(s.balance).toEqual({ ledger: 0, wip: 0, unallocated: 0, difference: 0 });
    expect((await sheet()).rows[1]).toMatchObject({ closing: 900_000, finished: 0 }); // tháng 3 vẫn như cũ
  });
});
