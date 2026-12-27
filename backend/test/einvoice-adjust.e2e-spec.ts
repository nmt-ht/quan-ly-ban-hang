// Đợt 9 — ghi nhận hoá đơn điều chỉnh (trả hàng, giảm giá) và hoá đơn thay thế lập trên cổng của nhà cung cấp.
// Database riêng nt_qa_adj, năm 2019. Số tính tay: 10 cái × 100.000 ₫, thuế 10% → hoá đơn 1.100.000.
import { openQaApp, QaApp } from './qa-app.js';

const WH = 'wh-ninhtrang';
const SERIES = 'C19TAA';

interface Pending { source: string; sourceId: string; code: string; amount: number; orderCode: string; originals: { id: string; batch: boolean; label: string }[] }
interface VatRow { orderCode: string; number: string; kind: string; taxable: number; vat: number; total: number }
interface Order { id: string; code: string; lines: { id: string }[]; deliveries: { id: string }[] }

describe('Hoá đơn điều chỉnh và thay thế (e2e)', () => {
  let qa: QaApp;
  let productId = '', customerId = '';
  let next = 100;
  const no = () => String(next++);

  const order = async (date: string, quantity = 10): Promise<Order> => {
    const o = (await qa.manager.post('/api/sales-orders', {
      customerId, tagIds: [], orderDate: date, discountAmount: 0, lines: [{ productId, unit: 'Cái', quantity, unitPrice: 100_000, vatRate: 10, warehouseId: WH }],
    }).expect(201)).body;
    await qa.manager.post(`/api/sales-orders/${o.id}/deliver`, { date, items: [{ lineIndex: 0, quantity, warehouseId: WH }] }).expect(200);
    return (await qa.manager.get(`/api/sales-orders/${o.id}`).expect(200)).body;
  };
  const invoice = async (o: Order, issueDate: string) =>
    (await qa.manager.post('/api/einvoice/record', { orderId: o.id, deliveryId: o.deliveries[0].id, templateCode: '1', series: SERIES, number: no(), issueDate }).expect(200)).body as { id: string; number: string };
  const giveBack = async (o: Order, quantity: number, date: string): Promise<{ id: string; code: string }> => {
    await qa.manager.post(`/api/sales-orders/${o.id}/returns`, { date, warehouseId: WH, reason: 'Hàng lỗi', lines: [{ orderLineId: o.lines[0].id, quantity }] }).expect(201);
    return qa.prisma.salesReturn.findFirstOrThrow({ where: { orderId: o.id }, orderBy: { createdAt: 'desc' }, select: { id: true, code: true } });
  };
  const lower = async (o: Order, taxable: number, date: string): Promise<{ id: string; code: string }> =>
    (await qa.manager.post(`/api/sales-orders/${o.id}/allowances`, { date, reason: 'Hàng xước', lines: [{ orderLineId: o.lines[0].id, taxable }] }).expect(201)).body;
  const pending = async (o: Order, from = '2019-01-01', to = '2019-12-31') =>
    ((await qa.manager.get(`/api/einvoice/adjustments?from=${from}&to=${to}&search=${o.code}`).expect(200)).body.items as Pending[]);
  const adjust = (source: 'RETURN' | 'ALLOWANCE', sourceId: string, issueDate: string, over: object = {}) =>
    qa.manager.post('/api/einvoice/adjustments/record', { source, sourceId, templateCode: '1', series: SERIES, number: no(), issueDate, ...over });
  const replace = (originalId: string, issueDate: string, over: object = {}) =>
    qa.manager.post('/api/einvoice/adjustments/replace', { originalId, templateCode: '1', series: SERIES, number: no(), issueDate, reason: 'Sai tên người mua', ...over });
  const vat = async (from: string, to: string, o?: Order) =>
    ((await qa.manager.get(`/api/accounting/vat/outputs?from=${from}&to=${to}`).expect(200)).body.rows as VatRow[]).filter((r) => !o || r.orderCode === o.code);
  const sum = (rows: VatRow[], k: 'taxable' | 'vat' | 'total') => rows.reduce((s, r) => s + r[k], 0);

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_adj');
    await qa.manager.post('/api/accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    productId = (await qa.manager.post('/api/products', { name: 'E2E Hàng điều chỉnh', type: 'VAT_TU', baseUnit: 'Cái', retailPrice: 100_000, defaultWarehouseId: WH }).expect(201)).body.id;
    customerId = (await qa.manager.post('/api/customers', {
      name: 'Anh Bình', companyName: 'E2E Công ty Điều Chỉnh', companyTaxCode: '0101234567', type: 'SI', creditDays: 0, tagIds: [], addresses: [{ address: '5 Lê Lợi, Huế', isDefault: true }],
    }).expect(201)).body.id;
    await qa.manager.post('/api/warehouse-vouchers', { type: 'NHAP', date: '2019-01-05', warehouseId: WH, lines: [{ productId, quantity: 500, unitPrice: 50_000 }] }).expect(201);
  }, 240_000);
  afterAll(async () => { await qa?.close(); });

  it('trả hàng và giảm giá sau hoá đơn: ghi số âm, bảng kê bán ra khớp thuế phải nộp trên sổ cái', async () => {
    const o = await order('2019-03-01');
    const early = await giveBack(o, 1, '2019-03-02'); // 100.000 + 10.000
    expect(await pending(o)).toEqual([]); // chưa có hoá đơn thì chưa cần điều chỉnh
    await adjust('RETURN', early.id, '2019-03-02').expect(400);
    const first = await invoice(o, '2019-03-05');
    const cut = await lower(o, 50_000, '2019-03-12'); // 50.000 + 5.000

    const list = await pending(o);
    expect(list.map((p) => [p.source, p.code, p.amount])).toEqual([['RETURN', early.code, 110_000], ['ALLOWANCE', cut.code, 55_000]]);
    expect(list[0].originals).toEqual([expect.objectContaining({ id: first.id, batch: false, label: `1${SERIES} số ${first.number}` })]);

    const file = (await qa.manager.post('/api/einvoice/adjustments/export-data', { items: list.map((p) => ({ source: p.source, sourceId: p.sourceId })) }).expect(200)).body;
    expect(file[0]).toMatchObject({ ref: early.code, originalNo: `1${SERIES} số ${first.number} ngày 05/03/2019`, invoice: { taxable: -100_000, vatAmount: -10_000, total: -110_000, buyer: { taxCode: '0101234567' } } });
    expect(file[0].invoice.lines).toEqual([expect.objectContaining({ quantity: -1, unitPrice: 100_000, amount: -100_000, vat: '10' })]);
    expect(file[1].invoice.lines).toEqual([expect.objectContaining({ quantity: null, unitPrice: null, amount: -50_000 })]);

    // Trước ngày hoá đơn gốc; trước ngày phiếu; trùng số hoá đơn gốc; sai ký hiệu năm.
    await adjust('RETURN', early.id, '2019-03-04').expect(400);
    await adjust('ALLOWANCE', cut.id, '2019-03-11').expect(400);
    await adjust('RETURN', early.id, '2019-03-12', { number: first.number }).expect(409);
    await adjust('RETURN', early.id, '2019-03-12', { series: 'C20TAA' }).expect(400);
    await qa.sale.post('/api/einvoice/adjustments/record', { source: 'RETURN', sourceId: early.id, templateCode: '1', series: SERIES, number: '9', issueDate: '2019-03-12' }).expect(403);

    const r1 = (await adjust('RETURN', early.id, '2019-03-12').expect(200)).body;
    expect(r1).toMatchObject({ kind: 'ADJUST', status: 'ISSUED', provider: 'EXTERNAL', originalId: first.id, taxable: -100_000, vat: -10_000, total: -110_000 });
    await adjust('RETURN', early.id, '2019-03-12').expect(409);
    const r2 = (await adjust('ALLOWANCE', cut.id, '2019-03-12').expect(200)).body;
    expect(r2).toMatchObject({ kind: 'ADJUST', taxable: -50_000, vat: -5_000, total: -55_000 });
    expect(await pending(o)).toEqual([]);

    // 1.000.000 − 100.000 − 50.000 = 850.000; thuế 85.000, đúng bằng phát sinh Có 3331 trong tháng.
    const rows = await vat('2019-03-01', '2019-03-31');
    expect([sum(rows, 'taxable'), sum(rows, 'vat'), sum(rows, 'total')]).toEqual([850_000, 85_000, 935_000]);
    expect(-(await qa.net('3331', '2019-03-01', '2019-03-31'))).toBe(85_000);

    const shown = (await qa.manager.get(`/api/einvoice?from=2019-03-01&to=2019-03-31&search=${o.code}`).expect(200)).body.rows as { id: string; kind: string; adjusted: boolean; sourceCode?: string; originalNo?: string }[];
    expect(shown.find((x) => x.id === first.id)).toMatchObject({ kind: 'ORIGINAL', adjusted: true });
    expect(shown.find((x) => x.id === r1.id)).toMatchObject({ kind: 'ADJUST', sourceCode: early.code, originalNo: `1${SERIES} · ${first.number}` });

    // Chốt chặn: phiếu đã có hoá đơn điều chỉnh không huỷ được; hoá đơn gốc đã điều chỉnh không gỡ, không thay thế được.
    await qa.manager.post(`/api/sales-orders/${o.id}/allowances/${cut.id}/cancel`, {}).expect(400);
    await qa.manager.post(`/api/sales-orders/${o.id}/returns/${early.id}/cancel`, {}).expect(400);
    await qa.manager.post(`/api/einvoice/${first.id}/void`, { reason: 'Nhập nhầm' }).expect(400);
    await replace(first.id, '2019-03-20').expect(400);

    // Gỡ hoá đơn điều chỉnh: phiếu trở lại danh sách, huỷ được, ghi lại được.
    await qa.manager.post(`/api/einvoice/${r2.id}/void`, { reason: 'Nhập nhầm số' }).expect(200);
    expect((await pending(o)).map((p) => p.code)).toEqual([cut.code]);
    await adjust('ALLOWANCE', cut.id, '2019-03-13').expect(200);
    expect(sum(await vat('2019-03-01', '2019-03-31'), 'vat')).toBe(85_000);
  });

  it('hai người ghi cùng một phiếu cùng lúc: chỉ một hoá đơn điều chỉnh', async () => {
    const o = await order('2019-05-02');
    await invoice(o, '2019-05-02');
    const r = await giveBack(o, 3, '2019-05-10');
    const rs = await Promise.all([adjust('RETURN', r.id, '2019-05-10'), adjust('RETURN', r.id, '2019-05-10')]);
    expect(rs.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await qa.prisma.eInvoice.count({ where: { returnId: r.id } })).toBe(1);
  });

  it('thay thế: hoá đơn cũ hết hiệu lực, hoá đơn mới kê khai ở kỳ hoá đơn gốc; gỡ thì trở lại như cũ', async () => {
    const o = await order('2019-06-28');
    const old = await invoice(o, '2019-06-28');
    await replace(old.id, '2019-06-27').expect(400);
    await replace(old.id, '2019-07-02', { reason: 'ab' }).expect(400);
    await replace(old.id, '2019-07-02', { buyer: { companyName: 'Công ty Đúng', taxCode: '123' } }).expect(400);
    expect((await qa.prisma.eInvoice.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('ISSUED');

    const buyer = { companyName: 'Công ty Đúng Tên', taxCode: '0109876543', address: '9 Trần Phú, Huế' };
    const now = (await replace(old.id, '2019-07-02', { buyer }).expect(200)).body;
    expect(now).toMatchObject({ kind: 'REPLACE', status: 'ISSUED', originalId: old.id, total: 1_100_000, vat: 100_000 });
    expect((await qa.prisma.eInvoice.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('REPLACED');
    await replace(old.id, '2019-07-02').expect(400); // hoá đơn cũ không còn hiệu lực

    // Tháng 6 vẫn một hoá đơn 1.100.000 (số mới), tháng 7 không có gì.
    expect((await vat('2019-06-01', '2019-06-30', o)).map((r) => [r.number, r.kind, r.total])).toEqual([[now.number, 'REPLACE', 1_100_000]]);
    expect(await vat('2019-07-01', '2019-07-31', o)).toEqual([]);
    // Đợt giao vẫn là đã có hoá đơn.
    const out = (await qa.manager.get(`/api/einvoice/outstanding?from=2019-06-01&to=2019-07-31&search=${o.code}`).expect(200)).body;
    expect(out.items).toEqual([]);

    // Trả hàng sau khi thay thế: điều chỉnh cho hoá đơn mới, và hoá đơn mới bị khoá lại.
    const back = await giveBack(o, 2, '2019-07-10');
    expect((await pending(o))[0].originals.map((x) => x.id)).toEqual([now.id]);
    const adj = (await adjust('RETURN', back.id, '2019-07-10').expect(200)).body;
    expect(adj).toMatchObject({ originalId: now.id, total: -220_000 });
    await qa.manager.post(`/api/einvoice/${now.id}/void`, { reason: 'Nhập nhầm số' }).expect(400);
    await replace(adj.id, '2019-07-11').expect(400); // hoá đơn điều chỉnh không thay thế

    await qa.manager.post(`/api/einvoice/${adj.id}/void`, { reason: 'Nhập nhầm số' }).expect(200);
    await qa.manager.post(`/api/einvoice/${now.id}/void`, { reason: 'Nhập nhầm số' }).expect(200);
    expect((await vat('2019-06-01', '2019-06-30', o)).map((r) => [r.number, r.kind])).toEqual([[old.number, 'ORIGINAL']]);
    // Thay thế lại lần nữa, rồi thay thế chính hoá đơn thay thế: vẫn ở kỳ của hoá đơn gốc.
    const second = (await replace(old.id, '2019-07-03').expect(200)).body;
    const third = (await replace(second.id, '2019-08-05').expect(200)).body;
    expect((await vat('2019-06-01', '2019-08-31', o)).map((r) => r.number)).toEqual([third.number]);
    expect((await vat('2019-06-01', '2019-06-30', o)).map((r) => r.number)).toEqual([third.number]);
  });

  it('kỳ đã khoá sổ: không ghi, không gỡ hoá đơn điều chỉnh hay thay thế trong kỳ đó; ngày sau kỳ khoá thì được', async () => {
    const o = await order('2019-08-10'), other = await order('2019-08-12');
    const first = await invoice(o, '2019-08-10');
    const old = await invoice(other, '2019-08-12');
    const r = await giveBack(o, 1, '2019-08-20');
    await qa.manager.put('/api/company/lock-date', { lockDate: '2019-08-31' }).expect(200);
    try {
      await adjust('RETURN', r.id, '2019-08-25').expect(400);
      await replace(old.id, '2019-08-25').expect(400);
      expect((await pending(o)).map((p) => p.code)).toEqual([r.code]);
      expect((await qa.prisma.eInvoice.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('ISSUED');
      await qa.manager.post(`/api/einvoice/${first.id}/void`, { reason: 'Nhập nhầm số' }).expect(400);
      await adjust('RETURN', r.id, '2019-09-02').expect(200);
      expect((await vat('2019-09-01', '2019-09-02', o)).map((x) => [x.kind, x.total])).toEqual([['ADJUST', -110_000]]);
    } finally {
      await qa.manager.put('/api/company/lock-date', { lockDate: null }).expect(200);
    }
    const adj = await qa.prisma.eInvoice.findFirstOrThrow({ where: { returnId: r.id } });
    await qa.manager.post(`/api/einvoice/${adj.id}/void`, { reason: 'Kết thúc bài thử' }).expect(200);
  });

  it('bán lẻ trong hoá đơn gộp: hàng trả trước khi gộp đã trừ sẵn, hàng trả sau thì điều chỉnh hoá đơn gộp', async () => {
    const cash = ((await qa.manager.get('/api/retail-sales/config').expect(200)).body.accounts as { id: string; type: string }[]).find((x) => x.type === 'TIEN_MAT')!.id;
    const DAY = '2019-09-04';
    const sell = async (): Promise<Order> => {
      const s = (await qa.manager.post('/api/retail-sales', { warehouseId: WH, accountId: cash, date: DAY, amount: 440_000, lines: [{ productId, unit: 'Cái', quantity: 4, unitPrice: 100_000, vatRate: 10 }] }).expect(201)).body;
      const row = await qa.prisma.salesOrder.findFirstOrThrow({ where: { isRetail: true, OR: [{ id: s.id ?? '' }, { id: s.order?.id ?? '' }] }, include: { lines: true, deliveries: true } });
      return row;
    };
    const before = await sell(), after = await sell();
    await giveBack(before, 1, DAY);
    const waiting = (await qa.manager.get(`/api/einvoice/daily?date=${DAY}`).expect(200)).body as { items: { deliveryId: string }[]; total: number };
    expect(waiting.total).toBe(770_000); // 330.000 + 440.000
    const batch = (await qa.manager.post('/api/einvoice/daily/record', { date: DAY, deliveryIds: waiting.items.map((i) => i.deliveryId), templateCode: '1', series: SERIES, number: no(), issueDate: DAY }).expect(200)).body;
    const later = await giveBack(after, 1, '2019-09-06');
    expect(await pending(before)).toEqual([]);
    expect(await pending(after)).toEqual([expect.objectContaining({ code: later.code, amount: 110_000, originals: [expect.objectContaining({ id: batch.id, batch: true })] })]);
    expect((await adjust('RETURN', later.id, '2019-09-06').expect(200)).body).toMatchObject({ originalBatchId: batch.id, total: -110_000 });
    await qa.manager.post(`/api/einvoice/daily/${batch.id}/void`, { reason: 'Nhập nhầm số' }).expect(400);
    // 700.000 − 100.000, thuế 60.000 = sổ cái tháng 9.
    const rows = await vat('2019-09-01', '2019-09-30');
    expect([sum(rows, 'taxable'), sum(rows, 'vat')]).toEqual([600_000, 60_000]);
    expect(-(await qa.net('3331', '2019-09-01', '2019-09-30'))).toBe(60_000);
  });
});
