// Yêu cầu hỗ trợ, bảo hành: tra hàng đã bán, lập, giao việc, ghi tiến độ, giữ hàng của khách, đóng, mở lại, thống kê, thông báo.
import { isoDay } from '../src/modules/reports/report.rules.js';
import { warrantyEnd } from '../src/modules/support/support.rules.js';
import { openQaApp, type QaApp } from './qa-app.js';

const today = isoDay();
const plus = (n: number) => new Date(Date.parse(today) + n * 86_400_000).toISOString().slice(0, 10);

describe('Yêu cầu hỗ trợ, bảo hành (e2e)', () => {
  let qa: QaApp;
  let shop: Awaited<ReturnType<QaApp['as']>>, driver: typeof shop, seller2: typeof shop;
  let customerId = '', printer = '', order: { id: string; code: string }, other = '';
  const get = async (u: string) => (await qa.manager.get(`/api/${u}`).expect(200)).body;
  const post = async (u: string, body: object = {}) => (await qa.manager.post(`/api/${u}`, body).expect((r) => { if (r.status >= 300) throw new Error(`${u}: ${r.status} ${JSON.stringify(r.body)}`); })).body;
  const base = () => ({ kind: 'BAO_HANH', title: 'Máy in kẹt giấy', customerId, orderId: order.id, productId: printer, quantity: 1, serial: 'E2E-S1', receivedDate: today, dueDate: plus(3) });

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_support');
    [shop, driver, seller2] = [await qa.as('xuong@ninhtrang.local'), await qa.as('tai.xe@ninhtrang.local'), await qa.as('sale2@ninhtrang.local')];
    const wh = (await qa.prisma.warehouse.findFirstOrThrow({ where: { isActive: true } })).id;
    printer = (await post('products', { name: 'E2E Máy in', type: 'VAT_TU', baseUnit: 'Cái', retailPrice: 5_000_000, warrantyMonths: 12, trackMode: 'SERIAL', defaultWarehouseId: wh })).id;
    await post('warehouse-vouchers', { type: 'NHAP', date: today, reason: 'E2E', warehouseId: wh, lines: [{ productId: printer, quantity: 2, lots: [{ lotNo: 'E2E-S1', quantity: 1 }, { lotNo: 'E2E-S2', quantity: 1 }] }] });
    customerId = (await post('customers', { name: 'E2E Khách bảo hành', phone: '0909123456', type: 'LE', creditDays: 0, tagIds: [] })).id;
    other = (await post('customers', { name: 'E2E Khách khác', type: 'LE', creditDays: 0, tagIds: [] })).id;
    order = await post('sales-orders', { customerId, tagIds: [], orderDate: today, discountAmount: 0, salesRep: 'sale1@ninhtrang.local', lines: [{ productId: printer, unit: 'Cái', quantity: 2, unitPrice: 5_000_000, vatRate: 0, warehouseId: wh }] });
    await post(`sales-orders/${order.id}/deliver`, { date: today, items: [{ lineIndex: 0, quantity: 2, warehouseId: wh }] });
    const [waiting] = await get('stock-lots/pending');
    await qa.manager.put(`/api/stock-lots/lines/${waiting.lineId}`, { lots: [{ lotNo: 'E2E-S1', quantity: 1 }, { lotNo: 'E2E-S2', quantity: 1 }] }).expect(200);
  }, 240_000);
  afterAll(() => qa?.close());

  it('tra hàng đã bán theo khách, mã đơn, điện thoại, serial; người bán chỉ thấy đơn của mình', async () => {
    for (const q of [`customerId=${customerId}`, `orderId=${order.id}`, `q=${order.code.toLowerCase()}`, 'q=0909 123 456', 'q=e2e-s1']) {
      const rows = await get(`support-tickets/purchases?${q}`);
      expect([q, rows.length, rows[0]?.orderCode, rows[0]?.quantity, rows[0]?.warrantyUntil]).toEqual([q, 1, order.code, 2, warrantyEnd(today, 12)]);
    }
    expect((await get('support-tickets/purchases?q=e2e-s1'))[0].serial).toBe('E2E-S1');
    expect(await get('support-tickets/purchases?q=ab')).toEqual([]);
    expect((await qa.sale.get('/api/support-tickets/purchases?q=E2E-S1').expect(200)).body).toHaveLength(1);
    expect((await seller2.get('/api/support-tickets/purchases?q=E2E-S1').expect(200)).body).toHaveLength(0);
    expect((await shop.get('/api/support-tickets/purchases?q=E2E-S1').expect(200)).body).toEqual([]);
  });

  it('đơn cũ không có đợt giao thì lấy ngày giao ghi trên đơn', async () => {
    const old = await qa.prisma.salesOrder.findFirstOrThrow({ where: { deliveries: { none: {} }, status: 'HOAN_THANH', deliveredDate: { not: null }, lines: { some: { receivedQuantity: { gt: 0 }, product: { type: { not: 'DICH_VU' } } } } } });
    const day = old.deliveredDate!.toISOString().slice(0, 10);
    const rows = await get(`support-tickets/purchases?orderId=${old.id}`);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].deliveredDate).toBe(day);
    const stats = await get(`support-tickets/stats?from=${day}&to=${day}`);
    expect(stats.total).toBe(0);
  });

  let id = '';
  it('lập yêu cầu: tính hạn bảo hành từ ngày giao, từ chối đơn của khách khác, hàng không có trong đơn', async () => {
    await driver.get('/api/support-tickets').expect(403);
    await shop.post('/api/support-tickets', base()).expect(403);
    await qa.manager.post('/api/support-tickets', { ...base(), customerId: other }).expect(400);
    await qa.manager.post('/api/support-tickets', { ...base(), productId: 'sp-khung-soi-20x30' }).expect(400);
    await qa.manager.post('/api/support-tickets', { ...base(), dueDate: plus(-1) }).expect(400);
    await seller2.post('/api/support-tickets', base()).expect(400);
    const t = (await qa.sale.post('/api/support-tickets', base()).expect(201)).body;
    id = t.id;
    expect(t).toMatchObject({ code: 'YC0000001', status: 'MOI', warrantyUntil: warrantyEnd(today, 12), contactPhone: '0909123456', orderCode: order.code, canOpenOrder: true });
    expect((await get('support-tickets/purchases?q=E2E-S1'))[0].openTickets).toEqual(['YC0000001']);
    expect((await get('alerts')).find((a: any) => a.key === 'ticket-new')).toMatchObject({ to: '/ho-tro' });
  });

  it('người phụ trách chỉ có quyền xem vẫn ghi được tiến độ việc của mình, không ghi việc của người khác', async () => {
    await shop.post(`/api/support-tickets/${id}/notes`, { text: 'x' }).expect(403);
    const t = (await qa.manager.put(`/api/support-tickets/${id}`, { ...base(), assignee: 'xuong@ninhtrang.local', goodsInDate: today }).expect(200)).body;
    expect(t.assignee).toBe('xuong@ninhtrang.local');
    await qa.manager.put(`/api/support-tickets/${id}`, { ...base(), assignee: 'nv.da.nghi@ninhtrang.local' }).expect(400);
    await qa.manager.put(`/api/support-tickets/${id}`, { ...base(), updatedAt: new Date(0).toISOString() }).expect(409);
    const n = (await shop.post(`/api/support-tickets/${id}/notes`, { text: 'Đã tháo máy, thiếu trục cuốn' }).expect(200)).body;
    expect([n.status, n.notes.at(-1).text, n.notes.at(-1).status]).toEqual(['DANG_XU_LY', 'Đã tháo máy, thiếu trục cuốn', 'DANG_XU_LY']);
    await shop.post(`/api/support-tickets/${id}/close`, { result: 'DA_SUA', resolution: 'x', date: today }).expect(403);
    expect((await get('alerts')).some((a: any) => a.key === 'ticket-new')).toBe(false);
  });

  it('còn giữ hàng của khách thì chưa đóng được; đóng rồi không sửa; mở lại được', async () => {
    const close = { result: 'DA_SUA', resolution: 'Thay trục cuốn', date: today };
    expect((await qa.manager.post(`/api/support-tickets/${id}/close`, close).expect(400)).body.message).toContain('Đang giữ hàng');
    await qa.manager.post(`/api/support-tickets/${id}/cancel`, { reason: 'x' }).expect(400);
    await qa.manager.put(`/api/support-tickets/${id}`, { ...base(), assignee: 'xuong@ninhtrang.local', goodsInDate: today, goodsOutDate: today }).expect(200);
    expect(await post(`support-tickets/${id}/close`, close)).toMatchObject({ status: 'DA_XONG', result: 'DA_SUA', closedDate: today, canNote: false });
    await qa.manager.put(`/api/support-tickets/${id}`, base()).expect(400);
    await qa.manager.post(`/api/support-tickets/${id}/notes`, { text: 'x' }).expect(400);
    const stats = await get(`support-tickets/stats?from=${today}&to=${today}`);
    expect([stats.total, stats.done, stats.averageDays, stats.late]).toEqual([1, 1, 0, 0]);
    expect(stats.products[0]).toMatchObject({ productId: printer, count: 1, warranty: 1, delivered: 2 });
    const again = await post(`support-tickets/${id}/reopen`, { reason: 'Khách báo vẫn kẹt' });
    expect(again.status).toBe('DANG_XU_LY');
    expect(again).not.toMatchObject({ result: 'DA_SUA' });
    expect(again.notes).toHaveLength(3);
  });

  it('quá hạn thì báo; đổi số tháng bảo hành của mặt hàng không đổi yêu cầu cũ; huỷ cần lý do', async () => {
    await qa.prisma.supportTicket.update({ where: { id }, data: { receivedDate: new Date(plus(-5)), dueDate: new Date(plus(-1)) } });
    expect((await get('alerts')).find((a: any) => a.key === 'ticket-late').title).toContain('1 yêu cầu');
    await qa.prisma.product.update({ where: { id: printer }, data: { warrantyMonths: 1 } });
    expect((await get(`support-tickets/${id}`)).warrantyUntil).toBe(warrantyEnd(today, 12));
    await qa.manager.post(`/api/support-tickets/${id}/cancel`, {}).expect(400);
    await post(`support-tickets/${id}/cancel`, { reason: 'Khách rút yêu cầu' });
    expect((await get('alerts')).some((a: any) => a.key === 'ticket-late')).toBe(false);
    expect((await get(`support-tickets?customerId=${customerId}`)).map((t: any) => t.status)).toEqual(['HUY']);
    expect(await get(`support-tickets?customerId=${other}`)).toEqual([]);
  });
});
