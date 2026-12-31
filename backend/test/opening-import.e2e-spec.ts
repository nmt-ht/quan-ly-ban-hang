// Đợt 11 — nhập Excel tồn kho đầu kỳ và giá cho bảng giá. Database riêng nt_qa_opening; số tính tay ghi ở từng bài.
import { openQaApp, QaApp } from './qa-app.js';

const WH = 'wh-ninhtrang', DAY = '2018-12-31';

describe('Nhập tồn kho đầu kỳ, giá bảng giá từ Excel (e2e)', () => {
  let qa: QaApp;
  let a: { id: string; code: string }, b: { id: string; code: string }, whName = '', otherWh: { id: string; name: string };
  const URL = '/api/warehouse-vouchers/opening/import';
  const row = (n: number, cells: object) => ({ row: n, cells });
  const onHand = async (productId: string, warehouseId: string) => (await qa.prisma.stockLevel.findUnique({ where: { productId_warehouseId: { productId, warehouseId } } }))?.quantity.toNumber() ?? 0;
  const vouchers = () => qa.prisma.warehouseVoucher.findMany({ where: { reason: 'Tồn kho đầu kỳ', isCancelled: false }, include: { lines: true }, orderBy: { code: 'asc' } });

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_opening');
    await qa.manager.post('/api/accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    a = (await qa.manager.post('/api/products', { name: 'E2E Nẹp', type: 'VAT_TU', baseUnit: 'Cây', retailPrice: 9000, unitConversions: [{ unitName: 'Bó', ratioToBaseUnit: 10, price: 0 }] }).expect(201)).body;
    b = (await qa.manager.post('/api/products', { name: 'E2E Khung', type: 'THANH_PHAM', baseUnit: 'Cái', retailPrice: 200_000 }).expect(201)).body;
    whName = (await qa.prisma.warehouse.findUniqueOrThrow({ where: { id: WH } })).name;
    otherWh = await qa.prisma.warehouse.findFirstOrThrow({ where: { id: { not: WH }, isActive: true } });
  }, 240_000);
  afterAll(async () => { await qa?.close(); });

  const rows = () => [
    row(2, { code: a.code, warehouse: whName, quantity: '3', unit: 'Bó', unitCost: '50.000' }), // 30 cây × 5.000 = 150.000
    row(3, { code: b.code, warehouse: whName, quantity: 3, value: 1_000_000 }),
    row(4, { code: a.code, warehouse: otherWh.name.toUpperCase(), quantity: 10, unitCost: 9000 }), // 90.000
    row(5, { code: a.code, warehouse: whName, quantity: 1, unitCost: 1 }), // trùng dòng 2
    row(6, { code: b.code, warehouse: 'Kho không có', quantity: 1, unitCost: 1 }),
    row(7, { code: 'SP9999999', warehouse: whName, quantity: 1, unitCost: 1 }),
    row(8, { code: b.code, warehouse: otherWh.name, quantity: '' }), // chưa có tồn
  ];

  it('xem trước: từng dòng, giá trị theo tài khoản, không ghi gì', async () => {
    const r = (await qa.manager.post(URL, { dryRun: true, date: DAY, rows: rows() }).expect(200)).body;
    expect(r).toMatchObject({ dryRun: true, created: 3, unchanged: 1, failed: 3 });
    expect(r.rows[0].detail).toContain('30 Cây');
    expect(r.rows[3].errors.join()).toContain('dòng 2');
    expect(r.rows[4].errors.join()).toContain('Kho không có');
    expect(r.summary).toContain('TK 155: 1.000.000');
    expect(r.summary).toContain('TK 156: 240.000');
    expect(await vouchers()).toHaveLength(0);
    expect(await onHand(a.id, WH)).toBe(0);
  });

  it('nhập: mỗi kho một phiếu, tồn và giá vốn bình quân đúng, không sinh bút toán', async () => {
    const entries = await qa.prisma.journalEntry.count();
    const r = (await qa.manager.post(URL, { date: DAY, rows: rows() }).expect(200)).body;
    expect(r).toMatchObject({ created: 3, failed: 3 });
    const vs = await vouchers();
    expect(vs.map((v) => v.lines.length).sort((x, y) => x - y)).toEqual([1, 2]);
    expect(vs.every((v) => v.date.toISOString().startsWith(DAY))).toBe(true);
    expect(await onHand(a.id, WH)).toBe(30);
    expect(await onHand(a.id, otherWh.id)).toBe(10);
    // (150.000 + 90.000) / 40 = 6.000
    expect((await qa.prisma.product.findUniqueOrThrow({ where: { id: a.id } })).avgCost.toNumber()).toBe(6000);
    expect(await qa.prisma.journalEntry.count()).toBe(entries);
    // Sổ chi tiết vật tư năm 2019: vào cột đầu kỳ.
    const book = (await qa.manager.get('/api/accounting/stock-book?from=2019-01-01&to=2019-01-31').expect(200)).body;
    expect(book.rows.find((x: { productId: string }) => x.productId === a.id)).toMatchObject({ openingQuantity: 40, openingValue: 240_000, inValue: 0 });
    expect(book.rows.find((x: { productId: string }) => x.productId === b.id)).toMatchObject({ openingQuantity: 3, openingValue: 1_000_000 });
  });

  it('nhập lại cùng file không nhân đôi tồn; huỷ phiếu rồi thì nhập lại được', async () => {
    const again = (await qa.manager.post(URL, { date: DAY, rows: rows() }).expect(200)).body;
    expect(again).toMatchObject({ created: 0 });
    expect(again.rows[0].errors.join()).toContain('đã nhập tồn đầu kỳ ở phiếu PNK');
    expect(await onHand(a.id, WH)).toBe(30);
    const v = (await vouchers()).find((x) => x.warehouseId === WH)!;
    await qa.manager.post(`/api/warehouse-vouchers/${v.id}/cancel`, { reason: 'Nhập sai' }).expect(200);
    expect(await onHand(a.id, WH)).toBe(0);
    expect((await qa.manager.post(URL, { date: DAY, rows: [rows()[0]] }).expect(200)).body).toMatchObject({ created: 1, failed: 0 });
    expect(await onHand(a.id, WH)).toBe(30);
  });

  it('hai người nhập cùng lúc: chỉ một người vào', async () => {
    const p = (await qa.manager.post('/api/products', { name: 'E2E Song song', type: 'VAT_TU', baseUnit: 'Cái', retailPrice: 1 }).expect(201)).body;
    const body = { date: DAY, rows: [row(2, { code: p.code, warehouse: whName, quantity: 5, unitCost: 100 })] };
    const res = await Promise.all([qa.manager.post(URL, body), qa.manager.post(URL, body)]);
    expect(res.map((r) => r.body.created).sort((x, y) => x - y)).toEqual([0, 1]);
    expect(await onHand(p.id, WH)).toBe(5);
    // Đang có tồn từ phiếu khác: vẫn nhập được nhưng bản xem trước nói rõ.
    await qa.manager.post('/api/warehouse-vouchers', { type: 'NHAP', date: DAY, warehouseId: otherWh.id, lines: [{ productId: p.id, quantity: 4, unitPrice: 100 }] }).expect(201);
    const dry = (await qa.manager.post(URL, { dryRun: true, date: DAY, rows: [row(2, { code: p.code, warehouse: otherWh.name, quantity: 1, unitCost: 100 })] }).expect(200)).body;
    expect(dry.rows[0].detail).toContain('tồn đang có: 4 Cái');
  });

  it('chặn: thiếu quyền, ngày sau hôm nay, kỳ đã khoá sổ', async () => {
    const body = { dryRun: true, date: DAY, rows: [rows()[0]] };
    await qa.sale.post(URL, body).expect(403);
    await (await qa.as('thu.kho@ninhtrang.local')).post(URL, body).expect(403); // có stock.import, không xem giá nhập
    await qa.manager.post(URL, { ...body, date: '2999-01-01' }).expect(400);
    await qa.manager.post(URL, { dryRun: true, rows: body.rows }).expect(400);
    await qa.prisma.companyInfo.update({ where: { id: 1 }, data: { lockDate: new Date(DAY) } });
    const r = await qa.manager.post(URL, body).expect(400);
    expect(JSON.stringify(r.body)).toContain('khoá sổ');
    await qa.prisma.companyInfo.update({ where: { id: 1 }, data: { lockDate: null } });
  });

  it('bảng giá: thêm, đổi, không đổi, lỗi; mặt hàng ngoài file giữ nguyên', async () => {
    const list = (await qa.manager.post('/api/price-lists', { name: 'E2E Đại lý', items: [{ productId: a.id, price: 8000 }, { productId: b.id, price: 180_000 }] }).expect(201)).body;
    const url = `/api/price-lists/${list.id}/import`;
    const body = {
      rows: [
        row(2, { code: a.code, price: '7.500' }), // đổi
        row(3, { code: a.code, unit: 'bó', price: 70_000 }), // thêm giá theo bó
        row(4, { code: b.code, price: null }), // để trống: giữ nguyên
        row(5, { code: a.code, unit: 'Cây', price: 1 }), // trùng dòng 2
        row(6, { code: b.code, unit: 'Thùng', price: 1 }),
        row(7, { code: b.code, price: -1 }),
      ],
    };
    const actions = ['update', 'create', 'unchanged', 'error', 'error', 'error'];
    const dry = (await qa.manager.post(url, { ...body, dryRun: true }).expect(200)).body;
    expect(dry.rows.map((r: { action: string }) => r.action)).toEqual(actions);
    expect(dry.rows[0].detail).toMatch(/8\.000 ₫ → 7\.500 ₫/);
    const read = async () => (await qa.manager.get('/api/price-lists').expect(200)).body.find((l: { id: string }) => l.id === list.id).items;
    expect(await read()).toHaveLength(2);
    expect((await qa.manager.post(url, body).expect(200)).body.rows.map((r: { action: string }) => r.action)).toEqual(actions);
    const items = await read();
    expect(items).toHaveLength(3);
    expect(items).toEqual(expect.arrayContaining([
      { productId: a.id, unitName: '', price: 7500 }, { productId: a.id, unitName: 'Bó', price: 70_000 }, { productId: b.id, unitName: '', price: 180_000 },
    ]));
    expect((await qa.prisma.auditLog.findFirstOrThrow({ where: { action: 'price_list.import' } })).summary).toContain('E2E Đại lý');
    await qa.sale.post(url, body).expect(403);
    await qa.manager.post('/api/price-lists/khong-co/import', body).expect(404);
  });
});
