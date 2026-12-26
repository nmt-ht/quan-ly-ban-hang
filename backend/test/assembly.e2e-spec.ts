// Lắp ráp, tháo dỡ hàng không qua lệnh sản xuất: giá vốn, tồn kho, bút toán 155 ↔ 156, huỷ, tính lại giá xuất kho. Database riêng nt_qa_assembly, tháng 3/2019.
import { QaApp, openQaApp } from './qa-app.js';

interface View { id: string; code: string; value: number; issueCode: string; receiptCode: string; issueId: string; isCancelled: boolean; lines: { productCode: string; percent: number | null; unitCost: number | null }[] }

describe('Lắp ráp, tháo dỡ (e2e)', () => {
  let qa: QaApp;
  let wh = '', wh2 = '', supplierId = '', a = '', b = '', kit = '', tp = '', built: View, taken: View;
  const post = (url: string, body: object = {}) => qa.manager.post(`/api/${url}`, body);
  const net = (code: string) => qa.net(code, '2019-01-01', '2019-12-31');
  const cost = async (id: string) => (await qa.prisma.product.findUniqueOrThrow({ where: { id } })).avgCost.toNumber();
  const stock = async (productId: string, warehouseId: string) => (await qa.prisma.stockLevel.findFirst({ where: { productId, warehouseId } }))?.quantity.toNumber() ?? 0;
  const body = (x: object = {}) => ({ kind: 'LAP_RAP', date: '2019-03-05', productId: kit, quantity: 2, fromWarehouseId: wh, toWarehouseId: wh2, lines: [{ productId: a, quantity: 2 }, { productId: b, quantity: 4 }], ...x });

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_assembly');
    await post('accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    [wh, wh2] = (await qa.prisma.warehouse.findMany({ orderBy: { id: 'asc' }, take: 2 })).map((w) => w.id);
    supplierId = (await post('suppliers', { name: 'E2E NCC', creditDays: 0 }).expect(201)).body.id;
    const product = async (name: string, type: string) => (await post('products', { name, type, baseUnit: 'Cái', retailPrice: 900_000 }).expect(201)).body.id as string;
    [a, b, kit, tp] = [await product('E2E Khung', 'VAT_TU'), await product('E2E Bánh', 'VAT_TU'), await product('E2E Bộ', 'VAT_TU'), await product('E2E Thành phẩm', 'THANH_PHAM')];
    const po = (await post('purchase-orders', { supplierId, date: '2019-03-01', lines: [{ productId: a, quantity: 10, unitPrice: 100_000, vatRate: 0, warehouseId: wh }, { productId: b, quantity: 20, unitPrice: 25_000, vatRate: 0, warehouseId: wh }] }).expect(201)).body.id;
    await post(`purchase-orders/${po}/send`).expect(200);
    await post(`purchase-orders/${po}/receive`, { date: '2019-03-01', items: [{ lineIndex: 0, quantity: 10, warehouseId: wh }, { lineIndex: 1, quantity: 20, warehouseId: wh }] }).expect(200);
  }, 240_000);
  afterAll(() => qa?.close());

  it('từ chối: không có quyền, thiếu bộ phận, trùng hàng, số lượng sai, ngày sau hôm nay', async () => {
    await qa.sale.post('/api/assemblies', body()).expect(403);
    await post('assemblies', body({ lines: [] })).expect(400);
    await post('assemblies', body({ quantity: 0 })).expect(400);
    await post('assemblies', body({ lines: [{ productId: kit, quantity: 1 }] })).expect(400);
    await post('assemblies', body({ date: '2099-01-01' })).expect(400);
    await post('assemblies', body({ lines: [{ productId: 'khong-co', quantity: 1 }] })).expect(400);
    expect(await qa.prisma.assembly.count()).toBe(0);
  });

  it('lắp ráp: giá hàng lắp xong bằng tổng giá bộ phận, cùng TK 156 nên không có bút toán', async () => {
    built = (await post('assemblies', body()).expect(201)).body;
    expect(built).toMatchObject({ value: 300_000, isCancelled: false });
    expect(built.code).toMatch(/^LR/);
    expect([await cost(kit), await stock(kit, wh2), await stock(a, wh), await stock(b, wh)]).toEqual([150_000, 2, 8, 16]);
    expect(await qa.prisma.journalEntry.count({ where: { refType: 'Assembly' } })).toBe(0);
    expect(await net('156')).toBe(1_500_000);
  });

  it('lắp ra thành phẩm: chuyển giá trị từ 156 sang 155', async () => {
    const x = (await post('assemblies', body({ productId: tp, quantity: 1, date: '2019-03-06' })).expect(201)).body as View;
    expect([await net('155'), await net('156')]).toEqual([300_000, 1_200_000]);
    // Tháo ra: 60% khung, 40% bánh.
    taken = (await post('assemblies', body({ kind: 'THAO_DO', productId: tp, quantity: 1, date: '2019-03-07', fromWarehouseId: wh2, toWarehouseId: wh, lines: [{ productId: a, quantity: 2, percent: 60 }, { productId: b, quantity: 4, percent: 40 }] })).expect(201)).body;
    expect(taken.lines.map((l) => [l.percent, l.unitCost])).toEqual([[60, 90_000], [40, 30_000]]);
    expect([await net('155'), await net('156')]).toEqual([0, 1_500_000]);
    expect(x.value).toBe(300_000);
    await post('assemblies', body({ kind: 'THAO_DO', quantity: 1, fromWarehouseId: wh2, lines: [{ productId: a, quantity: 1, percent: 60 }, { productId: b, quantity: 2, percent: 30 }] })).expect(400); // chưa đủ 100%
  });

  it('phiếu kho của lắp ráp và bút toán của nó không huỷ, đảo riêng được', async () => {
    await post(`warehouse-vouchers/${built.issueId}/cancel`, { reason: 'x' }).expect(400);
    const entry = await qa.prisma.journalEntry.findFirstOrThrow({ where: { refType: 'Assembly', isReversal: false } });
    expect((await post(`accounting/journal/${entry.id}/reverse`, {}).expect(400)).body.message).toContain('Lắp ráp');
    const page = (await qa.manager.get(`/api/warehouse-vouchers/page?q=${taken.receiptCode}`).expect(200)).body;
    expect(JSON.stringify(page)).toContain(`(${taken.code})`);
  });

  it('tính lại giá xuất kho: giá hàng lắp ráp và bộ phận tháo ra đi theo giá mới của bộ phận', async () => {
    // Mua thêm khung giá gấp đôi trong tháng: bình quân cả tháng khác bình quân từng lần đã ghi.
    const po = (await post('purchase-orders', { supplierId, date: '2019-03-10', lines: [{ productId: a, quantity: 10, unitPrice: 200_000, vatRate: 0, warehouseId: wh }] }).expect(201)).body.id;
    await post(`purchase-orders/${po}/send`).expect(200);
    await post(`purchase-orders/${po}/receive`, { date: '2019-03-10', items: [{ lineIndex: 0, quantity: 10, warehouseId: wh }] }).expect(200);
    await post('accounting/costing/method', { method: 'CUOI_KY' }).expect(200);
    await post('accounting/costing/run', { month: '2019-03' }).expect((res) => { if (res.status >= 300) throw new Error(JSON.stringify(res.body)); });
    expect(await cost(kit)).toBeGreaterThan(190_000);
    const levels = await qa.prisma.stockLevel.findMany({ include: { product: true } });
    const worth = levels.filter((l) => [a, b, kit, tp].includes(l.productId)).reduce((s, l) => s + l.quantity.toNumber() * l.product.avgCost.toNumber(), 0);
    expect(Math.abs(worth - (await net('155')) - (await net('156')))).toBeLessThan(100);
    expect(Math.abs((await net('155')) + (await net('156')) - 3_500_000)).toBeLessThan(5);
  });

  it('huỷ: tồn kho và sổ cái trở lại, không huỷ hai lần', async () => {
    const before = await stock(a, wh);
    await qa.sale.post(`/api/assemblies/${built.id}/cancel`).expect(403);
    expect((await post(`assemblies/${built.id}/cancel`, { reason: 'E2E' }).expect(200)).body.isCancelled).toBe(true);
    expect([await stock(kit, wh2), await stock(a, wh)]).toEqual([0, before + 2]);
    await post(`assemblies/${built.id}/cancel`).expect(400);
    const rows = (await qa.manager.get('/api/assemblies?from=2019-03-01&to=2019-03-31').expect(200)).body as View[];
    expect(rows).toHaveLength(3);
    const hidden = (await (await qa.as('thu.kho@ninhtrang.local')).get('/api/assemblies').expect(200)).body as { value?: number | null }[];
    expect(hidden.every((x) => x.value == null)).toBe(true);
  });
});
