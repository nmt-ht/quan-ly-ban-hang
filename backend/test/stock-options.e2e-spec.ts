// Lựa chọn riêng từng mặt hàng và cách tính giá: tài khoản kho 152, giá nhập trước xuất trước, lô, hạn dùng, serial, tên gọi khác.
// Database riêng nt_qa_stockopt, năm 2019 (lô, serial: hôm nay).
import { QaApp, openQaApp } from './qa-app.js';

interface VoucherLots { lines: { lineId: string; incoming: boolean; quantity: number; lots: { lotNo: string; expiryDate: string | null; quantity: number }[]; available: { lotNo: string; quantity: number }[] }[] }

describe('Tài khoản kho, nhập trước xuất trước, lô và serial (e2e)', () => {
  let qa: QaApp;
  let wh = '', wh2 = '', supplierId = '';
  const post = (url: string, body: object = {}) => qa.manager.post(`/api/${url}`, body);
  const get = (url: string) => qa.manager.get(`/api/${url}`);
  const net = (code: string) => qa.net(code, '2019-01-01', '2100-01-01');
  const product = async (name: string, x: object = {}) => (await post('products', { name, type: 'VAT_TU', baseUnit: 'Cái', retailPrice: 900_000, ...x }).expect(201)).body as { id: string; code: string };
  const body = async (id: string) => (await get(`products/${id}`).expect(200)).body as Record<string, unknown>;
  const buy = async (productId: string, quantity: number, unitPrice: number, date: string) => {
    const po = (await post('purchase-orders', { supplierId, date, lines: [{ productId, quantity, unitPrice, vatRate: 0, warehouseId: wh }] }).expect(201)).body.id as string;
    await post(`purchase-orders/${po}/send`).expect(200);
    await post(`purchase-orders/${po}/receive`, { date, items: [{ lineIndex: 0, quantity, warehouseId: wh }] }).expect(200);
    return qa.prisma.warehouseVoucher.findFirstOrThrow({ where: { purchaseOrderId: po }, include: { lines: true } });
  };
  const move = (type: string, productId: string, quantity: number, x: object = {}, date = '2019-01-01') => post('warehouse-vouchers', { type, date, warehouseId: wh, reason: 'E2E', lines: [{ productId, quantity, ...x }] });
  const lotsOf = async (voucherId: string) => (await get(`stock-lots/voucher/${voucherId}`).expect(200)).body as VoucherLots;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
  const inDays = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_stockopt');
    await post('accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    [wh, wh2] = (await qa.prisma.warehouse.findMany({ orderBy: { id: 'asc' }, take: 2 })).map((w) => w.id);
    supplierId = (await post('suppliers', { name: 'E2E NCC', creditDays: 0 }).expect(201)).body.id;
  }, 240_000);
  afterAll(() => qa?.close());

  describe('tài khoản kho', () => {
    it('hàng chọn 152: mua vào 152, xuất làm thành phẩm ghi Có 152, sổ kho khớp sổ cái', async () => {
      const raw = await product('E2E Nguyên liệu', { stockAccount: '152' });
      const tp = await product('E2E TP từ 152', { type: 'THANH_PHAM', baseUnit: 'Cái' });
      await buy(raw.id, 10, 100_000, '2019-02-01');
      expect([await net('152'), await net('156')]).toEqual([1_000_000, 0]);
      await post('assemblies', { kind: 'LAP_RAP', date: '2019-02-02', productId: tp.id, quantity: 1, fromWarehouseId: wh, toWarehouseId: wh, lines: [{ productId: raw.id, quantity: 3 }] }).expect(201);
      expect([await net('152'), await net('155')]).toEqual([700_000, 300_000]);
      const book = (await get('accounting/stock-book?from=2019-01-01&to=2019-12-31').expect(200)).body as { ledger: { account: string; matched: boolean }[] };
      expect(book.ledger.map((l) => [l.account, l.matched])).toEqual([['152', true], ['155', true], ['156', true]]);
    });

    it('đổi tài khoản: giá trị tồn chuyển theo; người không quản lý tài khoản thì không đổi được; sửa tên không làm mất lựa chọn', async () => {
      const p = await product('E2E Đổi TK');
      await buy(p.id, 4, 50_000, '2019-02-03');
      const before = [await net('152'), await net('156')];
      const thuKho = await qa.as('ke.toan@ninhtrang.local');
      const full = await body(p.id);
      await post('products', { name: 'x', type: 'VAT_TU', baseUnit: 'Cái', stockAccount: '999' }).expect(400);
      expect([200, 403]).toContain((await thuKho.put(`/api/products/${p.id}`, { ...full, stockAccount: '156' })).status);
      await qa.manager.put(`/api/products/${p.id}`, { ...full, stockAccount: '152' }).expect(200);
      expect([await net('152'), await net('156')]).toEqual([before[0] + 200_000, before[1] - 200_000]);
      const entry = await qa.prisma.journalEntry.findFirstOrThrow({ where: { source: 'STOCK_ACCOUNT' } });
      await post(`accounting/journal/${entry.id}/reverse`).expect(400);
      const { stockAccount: _s, aliases: _a, trackMode: _t, ...old } = full;
      const kept = (await qa.manager.put(`/api/products/${p.id}`, { ...old, name: 'E2E Đổi TK 2' }).expect(200)).body;
      expect(kept).toMatchObject({ stockAccount: '152', trackMode: 'KHONG', aliases: [] });
      await qa.manager.put(`/api/products/${p.id}`, { ...full, stockAccount: null }).expect(200);
      expect([await net('152'), await net('156')]).toEqual(before);
    });

    it('tên gọi khác: bỏ dòng trống và tên trùng', async () => {
      const p = await product('E2E Hiflex', { aliases: ['Bạt  quảng cáo', '', 'bạt quảng cáo', 'Hiflex 3m2'] });
      expect((await body(p.id)).aliases).toEqual(['bạt quảng cáo', 'Hiflex 3m2']);
    });

    it('nhập Excel: thêm và sửa được tên gọi khác, tài khoản kho, theo dõi lô; tài khoản sai thì dòng đó báo lỗi', async () => {
      const row = { name: 'E2E Nhập Excel', type: 'VAT_TU', baseUnit: 'Cái', aliases: ['tên một'], stockAccount: '153', trackMode: 'LO' };
      expect((await post('products/import', { rows: [{ row: 2, data: row }] })).body).toMatchObject({ created: 1, failed: 0 });
      const p = await qa.prisma.product.findFirstOrThrow({ where: { name: row.name } });
      expect(p).toMatchObject({ aliases: ['tên một'], stockAccount: '153', trackMode: 'LO' });
      expect(p.trackedFrom).not.toBeNull();
      expect((await post('products/import', { rows: [{ row: 2, id: p.id, data: { ...row, aliases: ['tên hai'], stockAccount: null } }] })).body).toMatchObject({ updated: 1, failed: 0 });
      expect(await qa.prisma.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ aliases: ['tên hai'], stockAccount: null, trackMode: 'LO' });
      expect((await post('products/import', { rows: [{ row: 2, id: p.id, data: { ...row, stockAccount: '999' } }] })).body).toMatchObject({ updated: 0, failed: 1 });
    });
  });

  describe('nhập trước xuất trước', () => {
    let p = '';
    const sell = async (quantity: number, date: string) => {
      const customerId = (await post('customers', { name: `E2E Khách ${date}`, type: 'LE', creditDays: 0, tagIds: [] }).expect(201)).body.id;
      const o = (await post('sales-orders', { customerId, tagIds: [], orderDate: date, discountAmount: 0, lines: [{ productId: p, unit: 'Cái', quantity, unitPrice: 500_000, vatRate: 0, warehouseId: wh }] }).expect(201)).body as { id: string };
      await post(`sales-orders/${o.id}/deliver`, { date, items: [{ lineIndex: 0, quantity, warehouseId: wh }] }).expect((r) => { if (r.status >= 300) throw new Error(JSON.stringify(r.body)); });
      return o.id;
    };
    const cost = async (salesOrderId: string) => (await qa.prisma.warehouseVoucherLine.findFirstOrThrow({ where: { voucher: { salesOrderId, type: 'XUAT' } } })).unitCost!.toNumber();

    it('tính theo tháng, tháng sau đi tiếp từ hàng còn tồn, sổ kho khớp sổ cái, huỷ về giá tạm tính', async () => {
      p = (await product('E2E FIFO')).id;
      await buy(p, 10, 100_000, '2019-03-01');
      await buy(p, 10, 200_000, '2019-03-05');
      const a = await sell(12, '2019-03-10');
      expect(await cost(a)).toBe(150_000);
      await buy(p, 10, 300_000, '2019-04-01');
      const b = await sell(10, '2019-04-02');
      await post('accounting/costing/method', { method: 'NHAP_TRUOC' }).expect(200);
      const run = (month: string) => post('accounting/costing/run', { month });
      await run('2019-02').expect(200);
      expect((await run('2019-04').expect(400)).body.message).toContain('Tính giá tháng 03/2019 trước');
      await run('2019-03').expect(200);
      expect(await cost(a)).toBeCloseTo((10 * 100_000 + 2 * 200_000) / 12, 3);
      await run('2019-04').expect(200);
      expect(await cost(b)).toBeCloseTo((8 * 200_000 + 2 * 300_000) / 10, 3);
      const r = (await get('accounting/costing/result?month=2019-04').expect(200)).body as { method: string; rows: { productId: string; average: number; closingValue: number }[] };
      expect(r.method).toBe('NHAP_TRUOC');
      expect(r.rows.find((x) => x.productId === p)).toMatchObject({ average: 220_000, closingValue: 2_400_000 });
      const book = (await get('accounting/stock-book?from=2019-01-01&to=2019-12-31').expect(200)).body as { ledger: { account: string; difference: number; matched: boolean }[] };
      expect(book.ledger.filter((l) => !l.matched)).toEqual([]);
      const over = (await get('accounting/costing?year=2019').expect(200)).body as { months: { month: string; run: { id: string } | null }[] };
      await post(`accounting/costing/${over.months.find((m) => m.month === '2019-04')!.run!.id}/undo`).expect(200);
      expect(await cost(b)).not.toBeCloseTo(220_000, 0);
    });
  });

  describe('lô, hạn dùng, serial', () => {
    let lo = '', serial = '';
    it('hàng nhập ghi lô, hàng xuất tự lấy lô hết hạn trước, chuyển kho mang lô theo', async () => {
      lo = (await product('E2E Mực in', { trackMode: 'LO' })).id;
      const v = await buy(lo, 10, 10_000, today);
      expect((await get('stock-lots/pending').expect(200)).body).toMatchObject([{ voucherId: v.id, quantity: 10, assigned: 0 }]);
      const line = v.lines[0].id;
      const put = (lots: object[]) => qa.manager.put(`/api/stock-lots/lines/${line}`, { lots });
      await qa.sale.put(`/api/stock-lots/lines/${line}`, { lots: [] }).expect(403);
      await put([{ lotNo: 'A', quantity: 11 }]).expect(400);
      await put([{ lotNo: 'A', quantity: 6, expiryDate: inDays(200) }, { lotNo: 'B', quantity: 3, expiryDate: inDays(20) }, { lotNo: 'CU', quantity: 1, expiryDate: inDays(-1) }]).expect(200);
      expect((await get('stock-lots/pending').expect(200)).body).toEqual([]);
      const out = (await move('XUAT', lo, 5, {}, today).expect(201)).body.id as string;
      const got = await lotsOf(out);
      expect(got.lines[0].lots.map((l) => [l.lotNo, l.quantity])).toEqual([['B', 3], ['A', 2]]);
      const c = (await post('warehouse-vouchers', { type: 'CHUYEN', date: today, warehouseId: wh, targetWarehouseId: wh2, lines: [{ productId: lo, quantity: 2, lots: [{ lotNo: 'a', quantity: 2 }] }] }).expect(201)).body.id as string;
      const list = async () => ((await get(`stock-lots?productId=${lo}`).expect(200)).body as { rows: { lotNo: string; warehouseId: string; quantity: number }[]; unassigned: { productId: string; quantity: number }[] });
      const now = await list();
      expect(now.rows.map((r) => [r.lotNo, r.warehouseId, r.quantity]).sort()).toEqual([['A', wh, 2], ['A', wh2, 2], ['CU', wh, 1]].sort());
      expect(now.unassigned.filter((u) => u.productId === lo)).toEqual([]);
      // Sửa phiếu nhập bớt lô A xuống dưới số đã xuất: không cho. Lấy lô không có: không cho.
      await put([{ lotNo: 'A', quantity: 3 }, { lotNo: 'B', quantity: 3 }]).expect(400);
      await qa.manager.put(`/api/stock-lots/lines/${got.lines[0].lineId}`, { lots: [{ lotNo: 'Z', quantity: 1 }] }).expect(400);
      expect((await lotsOf(v.id)).lines[0].lots).toHaveLength(3);
      // Huỷ phiếu chuyển: lô trở về kho cũ.
      await post(`warehouse-vouchers/${c}/cancel`, { reason: 'E2E' }).expect(200);
      expect((await list()).rows.map((r) => [r.lotNo, r.quantity]).sort()).toEqual([['A', 4], ['CU', 1]]);
      const alerts = (await get('alerts').expect(200)).body as { key: string; title: string }[];
      expect(alerts.find((a) => a.key === 'lot-expired')?.title).toContain('1 lô');
    });

    it('serial: mỗi chiếc một số, không trùng, xuất phải ghi tay, tra được đã bán cho ai, khách trả về', async () => {
      serial = (await product('E2E Máy in', { trackMode: 'SERIAL' })).id;
      const s = (...xs: string[]) => xs.map((lotNo) => ({ lotNo, quantity: 1 }));
      const vin = (await move('NHAP', serial, 3, { lots: s('S1', 'S2', 'S3') }, today).expect(201)).body.id as string;
      expect((await lotsOf(vin)).lines[0].lots).toHaveLength(3);
      expect((await move('NHAP', serial, 1, { lots: s('s1') }, today).expect(400)).body.message).toContain('đang có trong kho');
      const customerId = (await post('customers', { name: 'E2E Khách serial', type: 'LE', creditDays: 0, tagIds: [] }).expect(201)).body.id;
      const o = (await post('sales-orders', { customerId, tagIds: [], orderDate: today, discountAmount: 0, lines: [{ productId: serial, unit: 'Cái', quantity: 2, unitPrice: 5_000_000, vatRate: 0, warehouseId: wh }] }).expect(201)).body as { id: string; code: string; lines: { id: string }[] };
      await post(`sales-orders/${o.id}/deliver`, { date: today, items: [{ lineIndex: 0, quantity: 2, warehouseId: wh }] }).expect((r) => { if (r.status >= 300) throw new Error(JSON.stringify(r.body)); });
      const waiting = (await get('stock-lots/pending').expect(200)).body as { lineId: string; quantity: number }[];
      expect(waiting).toMatchObject([{ quantity: -2, assigned: 0 }]);
      await qa.manager.put(`/api/stock-lots/lines/${waiting[0].lineId}`, { lots: s('S1', 'S3') }).expect(200);
      const found = (await get('stock-lots?q=s3&all=1').expect(200)).body.rows as { lotId: string; quantity: number }[];
      expect(found).toMatchObject([{ quantity: 0 }]);
      const h = (await get(`stock-lots/${found[0].lotId}/history`).expect(200)).body as { moves: { quantity: number; partners: string[] }[] };
      expect(h.moves.map((m) => m.quantity)).toEqual([1, -1]);
      expect(h.moves[1].partners).toEqual([`E2E Khách serial (${o.code})`]);
      const back = (await post(`sales-orders/${o.id}/returns`, { date: today, warehouseId: wh, reason: 'E2E', lines: [{ orderLineId: o.lines[0].id, quantity: 2 }] }).expect(201)).body;
      expect(back).toBeTruthy();
      expect((await get('stock-lots?q=s3').expect(200)).body.rows).toMatchObject([{ quantity: 1, warehouseId: wh }]);
      await qa.manager.patch(`/api/stock-lots/${found[0].lotId}`, { lotNo: 'S1' }).expect(400);
      await qa.manager.patch(`/api/stock-lots/${found[0].lotId}`, { note: 'Bảo hành 12 tháng' }).expect(200);
    });

    it('hàng tồn sẵn trước khi theo dõi: ghi lô không quá số tồn, bỏ ghi được', async () => {
      const p = await product('E2E Tồn sẵn');
      await move('NHAP', p.id, 5, { unitPrice: 1000 }, today).expect(201);
      const opening = (x: object) => post('stock-lots/opening', { productId: p.id, warehouseId: wh, ...x });
      await opening({ lots: [{ lotNo: 'L1', quantity: 5 }] }).expect(400); // chưa bật theo dõi
      await qa.manager.put(`/api/products/${p.id}`, { ...(await body(p.id)), trackMode: 'LO' }).expect(200);
      expect(((await get('stock-lots/pending').expect(200)).body as { productId: string }[]).filter((x) => x.productId === p.id)).toEqual([]);
      await opening({ lots: [{ lotNo: 'L1', quantity: 6 }] }).expect(400);
      await opening({ lots: [{ lotNo: 'L1', quantity: 5 }] }).expect(200);
      await opening({ lots: [{ lotNo: 'L2', quantity: 1 }] }).expect(400);
      const moveId = (await qa.prisma.stockLotMove.findFirstOrThrow({ where: { voucherLineId: null } })).id;
      await qa.manager.put(`/api/products/${p.id}`, { ...(await body(p.id)), trackMode: 'SERIAL' }).expect(400);
      await qa.manager.del(`/api/stock-lots/opening/${moveId}`).expect(200);
      expect(((await get(`stock-lots?productId=${p.id}`).expect(200)).body as { unassigned: { productId: string; quantity: number }[] }).unassigned.filter((u) => u.productId === p.id)).toMatchObject([{ quantity: 5 }]);
    });
  });
});
