// Xử lý tiếp thừa, thiếu quỹ; hoá đơn mua trả tiền mặt; dự báo có đơn hàng; lưu chuyển tiền tệ gián tiếp. Database riêng nt_qa_cashnext.
import { QaApp, openQaApp } from './qa-app.js';

interface Count { id: string; code: string; pending: number; resolutionVoucherCode: string | null; settlements: { id: string; kind: string; voucherCode: string | null; isCancelled: boolean }[] }
interface Flow { items: { code: string; amount: number }[]; check: { difference: number }; closing: number }
interface Forecast { orders: boolean; items: { ref: string; amount: number; basis: string; date: string }[] }

describe('Thu chi: việc còn lại (e2e)', () => {
  let qa: QaApp;
  let cash = '', bank = '', wh = '', part = '', supplierId = '', customerId = '';
  const post = (url: string, body: object = {}) => qa.manager.post(`/api/${url}`, body);
  const get = async <T>(url: string) => (await qa.manager.get(`/api/${url}`).expect(200)).body as T;
  const net = (code: string) => qa.net(code, '2019-01-01', '2019-12-31');
  const voucher = (body: object) => post('cash-vouchers', { kind: 'CHI', date: '2019-03-10', category: 'Chi trả nhà cung cấp', partnerType: 'NHA_CUNG_CAP', partnerId: supplierId, accountId: cash, ...body });
  const balance = async () => (await get<{ bookAmount: number }>(`cash-counts/book/${cash}/2019-04-01`)).bookAmount;
  const count = async (diff: number) => {
    const target = (await balance()) + diff;
    return (await post('cash-counts', { accountId: cash, date: '2019-04-01', denominations: [{ value: target, count: 1 }] }).expect(201)).body as Count;
  };

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_cashnext');
    await post('accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    const accounts = await qa.prisma.cashAccount.findMany({ where: { currency: null }, orderBy: { sortOrder: 'asc' } });
    [cash, bank] = [accounts.find((a) => a.type === 'TIEN_MAT')!.id, accounts.find((a) => a.type !== 'TIEN_MAT')!.id];
    wh = (await qa.prisma.warehouse.findFirstOrThrow({ orderBy: { id: 'asc' } })).id;
    supplierId = (await post('suppliers', { name: 'E2E NCC', taxCode: '0312345678', creditDays: 10 }).expect(201)).body.id;
    customerId = (await post('customers', { name: 'E2E Khách', type: 'LE', creditDays: 5, tagIds: [] }).expect(201)).body.id;
    part = (await post('products', { name: 'E2E Hàng', type: 'VAT_TU', baseUnit: 'Cái', retailPrice: 900_000 }).expect(201)).body.id;
    for (const accountId of [cash, bank]) await post('cash-vouchers', { kind: 'THU', date: '2019-03-01', category: 'Thu khác', partnerType: 'KHAC', accountId, amount: 50_000_000 }).expect(201);
  }, 240_000);
  afterAll(() => qa?.close());

  it('thiếu quỹ: thu bồi thường một phần, phần còn lại vào chi phí khác', async () => {
    const c = await count(-900_000);
    await post(`cash-counts/${c.id}/settle`, { kind: 'BOI_THUONG', date: '2019-04-02', amount: 1, personName: 'An' }).expect(400); // chưa treo vào 1381
    expect(((await post(`cash-counts/${c.id}/resolve`, { option: 'CHO_XU_LY' }).expect(200)).body as Count).pending).toBe(900_000);
    const settle = (body: object) => post(`cash-counts/${c.id}/settle`, { kind: 'BOI_THUONG', date: '2019-04-02', amount: 600_000, personName: 'Thủ quỹ An', ...body });
    await qa.sale.post(`/api/cash-counts/${c.id}/settle`, { kind: 'CHI_PHI', date: '2019-04-02', amount: 1 }).expect(403);
    await settle({ kind: 'TRA_LAI' }).expect(400);
    await settle({ personName: undefined }).expect(400);
    await settle({ amount: 900_001 }).expect(400);
    await settle({ date: '2019-03-31' }).expect(400);
    const paid = (await settle({}).expect(200)).body as Count;
    expect([paid.pending, paid.settlements[0].voucherCode?.slice(0, 2)]).toEqual([300_000, 'PT']);
    expect(((await settle({ kind: 'CHI_PHI', amount: 300_000 }).expect(200)).body as Count).pending).toBe(0);
    expect([await net('1381'), await net('811')]).toEqual([0, 300_000]);

    // Phải huỷ các lần xử lý tiếp trước; phiếu và bút toán của chúng không huỷ riêng được.
    await post(`cash-counts/${c.id}/unresolve`).expect(400);
    await post(`cash-counts/${c.id}/cancel`).expect(400);
    const v = await qa.prisma.cashVoucher.findUniqueOrThrow({ where: { code: paid.settlements[0].voucherCode! } });
    expect((await post(`cash-vouchers/${v.id}/cancel`, { reason: 'x' }).expect(400)).body.message).toContain('Kiểm kê quỹ');
    const entry = await qa.prisma.journalEntry.findFirstOrThrow({ where: { source: 'CASH_COUNT' } });
    await post(`accounting/journal/${entry.id}/reverse`, {}).expect(400);
    await voucher({ kind: 'THU', category: 'Thu bồi thường thiếu quỹ', partnerType: 'KHAC', partnerId: undefined, amount: 1 }).expect(400);

    const now = (await get<Count[]>('cash-counts')).find((x) => x.id === c.id)!;
    for (const s of now.settlements) await post(`cash-counts/${c.id}/settlements/${s.id}/cancel`, { reason: 'E2E' }).expect(200);
    await post(`cash-counts/${c.id}/settlements/${now.settlements[0].id}/cancel`).expect(400);
    expect([await net('1381'), await net('811')]).toEqual([900_000, 0]);
    await post(`cash-counts/${c.id}/cancel`).expect(200);
    expect(await net('1381')).toBe(0);
  });

  it('thừa quỹ: trả lại người nộp thừa, phần không rõ vào thu nhập khác', async () => {
    const c = await count(500_000);
    await post(`cash-counts/${c.id}/resolve`, { option: 'CHO_XU_LY' }).expect(200);
    await post(`cash-counts/${c.id}/settle`, { kind: 'BOI_THUONG', date: '2019-04-02', amount: 1, personName: 'x' }).expect(400);
    const paid = (await post(`cash-counts/${c.id}/settle`, { kind: 'TRA_LAI', date: '2019-04-02', amount: 200_000, personName: 'Khách Bình' }).expect(200)).body as Count;
    expect(paid.settlements[0].voucherCode?.slice(0, 2)).toBe('PC');
    await post(`cash-counts/${c.id}/settle`, { kind: 'THU_NHAP', date: '2019-04-02', amount: 300_000 }).expect(200);
    expect([await net('3381'), await net('711')]).toEqual([0, -100_300_000]);
  });

  it('hoá đơn mua: báo khi trả tiền mặt từ mức quy định, không báo khi chuyển khoản', async () => {
    const bill = async (no: string, amount: number, date = '2019-03-05') =>
      (await post('purchase-bills', { supplierId, date, invoiceSeries: '1C19', invoiceNo: no, invoiceDate: date, lines: [{ description: 'Vận chuyển', accountCode: '642', amount, vatRate: 10 }] }).expect(201)).body.code as string;
    const [b1, b2, b3] = [await bill('1', 20_000_000), await bill('2', 30_000_000, '2019-03-06'), await bill('3', 1_000_000, '2019-03-07')];
    await voucher({ amount: 5_000_000, allocations: [{ ref: b1, amount: 5_000_000 }] }).expect(201);
    await voucher({ amount: 33_000_000, accountId: bank, allocations: [{ ref: b2, amount: 33_000_000 }] }).expect(201);
    await voucher({ amount: 1_100_000, allocations: [{ ref: b3, amount: 1_100_000 }] }).expect(201);
    const r = await get<{ rows: { number: string; cashPaid: number; cashWarning: boolean }[]; cashWarnings: { count: number; vat: number } }>('accounting/vat/inputs?from=2019-03-01&to=2019-03-31');
    expect(r.rows.map((x) => [x.number, x.cashPaid, x.cashWarning])).toEqual([['1', 5_000_000, true], ['2', 0, false], ['3', 1_100_000, false]]);
    expect(r.cashWarnings).toEqual({ count: 1, vat: 2_000_000 });
    // Phiếu chi không chọn chứng từ: trừ vào khoản đến hạn sớm nhất như công nợ.
    await voucher({ amount: 2_000_000 }).expect(201);
    const again = await get<{ rows: { number: string; cashPaid: number }[] }>('accounting/vat/inputs?from=2019-03-01&to=2019-03-31');
    expect(again.rows.find((x) => x.number === '1')!.cashPaid).toBe(7_000_000);
  });

  it('dự báo: đơn chưa giao, chưa nhận chỉ tính khi chọn', async () => {
    const day = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const plus = (n: number) => new Date(new Date(day).getTime() + n * 86_400_000).toISOString().slice(0, 10);
    const line = { productId: part, quantity: 10, unitPrice: 100_000, vatRate: 10, warehouseId: wh };
    const so = (await post('sales-orders', { customerId, tagIds: [], orderDate: day, neededByDate: plus(3), discountAmount: 0, lines: [{ ...line, unit: 'Cái' }] }).expect(201)).body.code as string;
    const po = (await post('purchase-orders', { supplierId, date: day, lines: [line] }).expect(201)).body as { id: string; code: string };
    const mine = async (q: string) => { const f = await get<Forecast>(`cash-forecast?to=${plus(30)}${q}`); return { on: f.orders, items: f.items.filter((i) => [so, po.code].includes(i.ref)).map((i) => [i.ref, i.amount, i.date, i.basis]) }; };
    expect(await mine('')).toEqual({ on: false, items: [] });
    expect((await mine('&orders=true')).items).toEqual([[so, 1_100_000, plus(8), 'DON_HANG']]); // đơn mua còn nháp
    await post(`purchase-orders/${po.id}/send`).expect(200);
    await post(`purchase-orders/${po.id}/receive`, { date: day, items: [{ lineIndex: 0, quantity: 4, warehouseId: wh }] }).expect(200);
    const f = await mine('&orders=true');
    expect(f.items).toContainEqual([po.code, -660_000, plus(10), 'DON_HANG']);
    expect(f.items).toContainEqual([po.code, -440_000, plus(10), 'HAN']);
  });

  it('lưu chuyển tiền tệ gián tiếp: mã 20 và tiền cuối kỳ bằng phương pháp trực tiếp', async () => {
    await post('accounting/assets', { name: 'Máy', cost: 24_000_000, usageStartDate: '2019-03-01', usefulLifeMonths: 24, expenseAccount: '642' }).expect(201);
    await post('accounting/assets/depreciate', { period: '2019-03' }).expect(200);
    const direct = await get<Flow>('accounting/cash-flow?from=2019-01-01&to=2019-12-31');
    const indirect = await get<Flow>('accounting/cash-flow?from=2019-01-01&to=2019-12-31&method=indirect');
    const of = (f: Flow, code: string) => f.items.find((i) => i.code === code)?.amount;
    for (const code of ['20', '30', '40', '50', '60', '70']) expect(of(indirect, code)).toBe(of(direct, code));
    expect(indirect.check.difference).toBe(0);
    expect(of(indirect, '02')).toBe(1_000_000);
    const profit = -(await net('642')) - (await net('811')) - (await net('711'));
    expect(of(indirect, '01')).toBe(profit);
    await qa.manager.get('/api/accounting/cash-flow?from=2019-01-01&to=2019-12-31&method=x').expect(400);
  });
});
