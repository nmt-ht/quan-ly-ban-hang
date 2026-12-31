// Nhu cầu vật tư cho sản xuất: chia tồn và hàng về cho từng lệnh, số phải mua, ngày hẹn giao của đơn mua, lịch chờ vật tư.
import { isoDay } from '../src/modules/reports/report.rules.js';
import { openQaApp, type QaApp } from './qa-app.js';

const today = isoDay();
const plus = (n: number) => new Date(Date.parse(today) + n * 86_400_000).toISOString().slice(0, 10);

describe('Nhu cầu vật tư (e2e)', () => {
  let qa: QaApp;
  let shop: Awaited<ReturnType<QaApp['as']>>;
  let table = '', wood = '', paint = '', a = '', b = '', supplierId = '', poId = '';
  const get = async (u: string) => (await qa.manager.get(`/api/${u}`).expect(200)).body;
  const post = async (u: string, body: object = {}) => (await qa.manager.post(`/api/${u}`, body).expect((r) => { if (r.status >= 300) throw new Error(`${u}: ${r.status} ${JSON.stringify(r.body)}`); })).body;
  const row = async (id: string, q = '') => (await get(`material-needs${q}`)).rows.find((r: any) => r.productId === id);
  const sale = async (quantity: number, neededByDate: string) => (await post('sales-orders', {
    customerId: 'kh-01', tagIds: [], orderDate: today, neededByDate, discountAmount: 0, salesRep: 'quan.ly@ninhtrang.local', lines: [{ productId: table, unit: 'Cái', quantity, unitPrice: 500_000 }],
  })).id as string;
  const lsx = async (orderId: string) => (await post(`sales-orders/${orderId}/production-orders`)).created[0].id as string;
  const inSchedule = async (id: string) => (await get('production-schedule')).orders.find((x: any) => x.id === id);

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_material');
    shop = await qa.as('xuong@ninhtrang.local');
    await qa.prisma.productionOrder.updateMany({ data: { status: 'HUY' } });
    await qa.prisma.salesOrder.updateMany({ data: { closedDate: new Date() } });
    const wh = (await qa.prisma.warehouse.findFirstOrThrow({ where: { isActive: true } })).id;
    const make = async (name: string, type: string, baseUnit: string) => (await post('products', { name, type, baseUnit, retailPrice: 100_000, defaultWarehouseId: wh })).id as string;
    [table, wood, paint] = [await make('E2E Bàn', 'THANH_PHAM', 'Cái'), await make('E2E Gỗ', 'VAT_TU', 'Tấm'), await make('E2E Sơn', 'VAT_TU', 'Lít')];
    await qa.prisma.bomLine.createMany({ data: [{ finishedProductId: table, componentId: wood, quantityPerUnit: 2 }, { finishedProductId: table, componentId: paint, quantityPerUnit: 0.5 }] });
    await qa.prisma.stockLevel.createMany({ data: [{ productId: wood, warehouseId: wh, quantity: 25 }, { productId: paint, warehouseId: wh, quantity: 100 }] });
    supplierId = (await post('suppliers', { name: 'E2E Gỗ Phú', creditDays: 0, leadDays: 3 })).id;
    await qa.prisma.supplierProduct.create({ data: { supplierId, productId: wood, purchasePrice: 50_000 } });
    await qa.manager.put(`/api/production-routings/${table}`, { steps: [{ name: 'Làm', team: 'Tổ mộc', minutes: 48 }] }).expect(200);
    await qa.manager.put('/api/production-capacity', { teams: [{ name: 'Tổ mộc', workers: 1, hours: 8 }], workdays: [1, 2, 3, 4, 5, 6, 7], holidays: [] }).expect(200);
    a = await lsx(await sale(10, plus(10)));
    b = await lsx(await sale(10, plus(11)));
  }, 240_000);
  afterAll(() => qa?.close());

  it('lệnh giao trước lấy tồn trước; phần thiếu có số nên mua, NCC và ngày phải đặt', async () => {
    const r = await row(wood);
    expect([r.need, r.stock, r.incoming, r.short, r.suggest, r.supplier.id]).toEqual([40, 25, 0, 15, 15, supplierId]);
    expect(r.uses.map((u: any) => [u.orderId, u.quantity, u.short])).toEqual([[a, 20, 0], [b, 20, 15]]);
    // Tổ mộc làm lệnh đầu hôm nay, lệnh hai ngày mai; NCC giao 3 ngày nên đáng ra phải đặt từ hai ngày trước.
    expect([r.needBy, r.orderBy]).toEqual([plus(1), plus(-2)]);
    expect((await row(paint)).short).toBe(0);
    const x = await inSchedule(b);
    expect([x.material.status, x.material.missing[0].short, (await inSchedule(a)).material.status]).toEqual(['THIEU', 15, 'DU']);
  });

  it('đơn mua nháp và đơn chưa hẹn ngày: hết thiếu nhưng chưa biết khi nào về', async () => {
    const body = { supplierId, date: today, lines: [{ productId: wood, quantity: 20, unitPrice: 50_000 }] };
    await qa.manager.post('/api/purchase-orders', { ...body, expectedDate: plus(-1) }).expect(400);
    await qa.manager.post('/api/purchase-orders', { ...body, expectedDate: '2027-02-31' }).expect(400);
    poId = (await post('purchase-orders', { ...body, expectedDate: plus(4) })).id;
    const r = await row(wood);
    expect([r.incoming, r.short, r.suggest, r.orders[0].draft]).toEqual([20, 0, 0, true]);
    expect((await inSchedule(b)).material.status).toBe('CHUA_HEN');
  });

  it('gửi NCC thì ngày hẹn có hiệu lực: lịch chờ tới ngày hàng về; dời hẹn thì lịch dời theo', async () => {
    await post(`purchase-orders/${poId}/send`);
    expect(await inSchedule(b)).toMatchObject({ finish: plus(4), material: { status: 'CHO_HANG', ready: plus(4) } });
    await shop.put(`/api/purchase-orders/${poId}/expected-date`, { date: plus(6) }).expect(403);
    await qa.manager.put(`/api/purchase-orders/${poId}/expected-date`, { date: plus(-3) }).expect(400);
    expect((await qa.manager.put(`/api/purchase-orders/${poId}/expected-date`, { date: plus(6) }).expect(200)).body.expectedDate).toBe(plus(6));
    expect((await inSchedule(b)).finish).toBe(plus(6));
    // Đã quá hẹn mà hàng chưa về thì không dựa vào ngày đó nữa.
    await qa.prisma.purchaseOrder.update({ where: { id: poId }, data: { date: new Date(plus(-9)), expectedDate: new Date(plus(-1)) } });
    expect((await inSchedule(b)).material.status).toBe('CHUA_HEN');
  });

  it('đơn bán chưa lập lệnh chỉ tính khi chọn', async () => {
    const orderId = await sale(5, plus(20));
    expect((await row(wood)).need).toBe(40);
    const r = await row(wood, '?orders=1');
    expect([r.need, r.short, r.uses.at(-1).kind, r.uses.at(-1).orderId]).toEqual([50, 5, 'DON_BAN', orderId]);
    await lsx(orderId);
    expect((await row(wood, '?orders=1')).need).toBe(50);
  });

  it('bắt đầu sản xuất thì vật tư đã xuất, lệnh rời danh sách', async () => {
    await post(`production-orders/${a}/start`, { date: today });
    const r = await row(wood);
    expect([r.stock, r.uses.some((u: any) => u.orderId === a)]).toEqual([5, false]);
    expect(await inSchedule(a)).not.toHaveProperty('material.status');
  });

  it('đơn mua đã huỷ thì không hẹn ngày được', async () => {
    await post(`purchase-orders/${poId}/cancel`);
    await qa.manager.put(`/api/purchase-orders/${poId}/expected-date`, { date: plus(6) }).expect(400);
  });
});
