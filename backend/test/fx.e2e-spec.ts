// Kế toán ngoại tệ: mua bán ngoại tệ, thu của khách và trả nhà cung cấp bằng USD, chênh lệch tỷ giá, đánh giá lại cuối kỳ. Database riêng nt_qa_fx, tháng 3/2019.
import { QaApp, openQaApp } from './qa-app.js';

interface Doc { ref: string; fxOpen: number; vndOpen: number; bookRate: number }
interface Overview { accounts: { id: string; fx: number; vnd: number }[]; documents: Doc[]; differences: { ref: string; amount: number }[]; revaluations: { id: string; canUndo: boolean; isCancelled: boolean }[] }

describe('Ngoại tệ (e2e)', () => {
  let qa: QaApp;
  let usd = '', vnd = '', customerId = '', supplierId = '', wh = '', part = '', sale = '', saleCode = '', buyCode = '';
  let thu = '', chi = '';
  const post = (url: string, body: object = {}) => qa.manager.post(`/api/${url}`, body);
  const get = async <T>(url: string) => (await qa.manager.get(`/api/${url}`).expect(200)).body as T;
  const net = (code: string) => qa.net(code, '2019-01-01', '2019-12-31');
  const overview = () => get<Overview>('accounting/fx');
  const debt = async (side: 'receivables' | 'payables', id: string) => (await get<{ partnerId: string; balance: number }[]>(side)).find((r) => r.partnerId === id)?.balance ?? 0;
  const fxVoucher = (body: object) => post('accounting/fx/vouchers', { accountId: usd, ...body });
  /** Sổ cái khớp sổ công nợ và sổ quỹ. */
  const matched = async () => {
    expect([await net('131'), -(await net('331'))]).toEqual([await debt('receivables', customerId), await debt('payables', supplierId)]);
    const a = (await overview()).accounts.find((x) => x.id === usd)!;
    const v = (await get<{ id: string; balance: number }[]>('cash-accounts')).find((x) => x.id === vnd)!;
    expect(await net('112')).toBe(a.vnd + v.balance);
    expect(await net('413')).toBe(0);
    expect(await net('113')).toBe(0);
  };

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_fx');
    await post('accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    wh = (await qa.prisma.warehouse.findFirstOrThrow({ orderBy: { id: 'asc' } })).id;
    supplierId = (await post('suppliers', { name: 'E2E NCC nước ngoài', creditDays: 30 }).expect(201)).body.id;
    customerId = (await post('customers', { name: 'E2E Khách xuất khẩu', type: 'SI', creditDays: 30, tagIds: [] }).expect(201)).body.id;
    part = (await post('products', { name: 'E2E Vải', type: 'VAT_TU', baseUnit: 'Cái', retailPrice: 250_000 }).expect(201)).body.id;
    vnd = (await post('cash-accounts', { name: 'VND ngân hàng', type: 'NGAN_HANG', accountNumber: '1', openingBalance: 0 }).expect(201)).body.id;
    usd = (await post('cash-accounts', { name: 'USD ngân hàng', type: 'NGAN_HANG', accountNumber: '2', openingBalance: 0, currency: 'USD' }).expect(201)).body.id;
    const [c, s] = await Promise.all(['THU', 'CHI'].map((kind) => qa.prisma.cashCategory.findFirstOrThrow({ where: { kind: kind as 'THU', partnerType: kind === 'THU' ? 'KHACH_HANG' : 'NHA_CUNG_CAP' }, orderBy: { sortOrder: 'asc' } })));
    thu = c.name; chi = s.name;
    await qa.prisma.cashCategory.upsert({ where: { code: 'E2E_GOP_VON' }, update: {}, create: { code: 'E2E_GOP_VON', name: 'E2E Góp vốn', kind: 'THU', partnerType: 'KHAC', defaultAccountCode: '411' } });
    await post('cash-vouchers', { kind: 'THU', date: '2019-03-01', category: 'E2E Góp vốn', partnerType: 'KHAC', accountId: vnd, amount: 100_000_000 }).expect(201);

    // Mua 100 cái × 10 USD, tỷ giá 23.000 = 23.000.000.
    const po = (await post('purchase-orders', { supplierId, date: '2019-03-01', currency: 'USD', exchangeRate: 23_000, lines: [{ productId: part, quantity: 100, unitPrice: 1, unitPriceFx: 10, vatRate: 0, warehouseId: wh }] }).expect(201)).body;
    expect(po.lines[0].unitPrice).toBe(230_000);
    buyCode = po.code;
    await post(`purchase-orders/${po.id}/send`).expect(200);
    await post(`purchase-orders/${po.id}/receive`, { date: '2019-03-02', items: [{ lineIndex: 0, quantity: 100, warehouseId: wh }] }).expect(200);
    // Bán xuất khẩu 50 cái × 20 USD, tỷ giá 23.100 = 23.100.000.
    const so = (await post('sales-orders', { customerId, tagIds: [], orderDate: '2019-03-03', saleType: 'XUAT_KHAU', currency: 'USD', exchangeRate: 23_100, discountAmount: 0, lines: [{ productId: part, unit: 'Cái', quantity: 50, unitPrice: 462_000, unitPriceFx: 20, vatRate: 0, warehouseId: wh }] }).expect(201)).body;
    sale = so.id; saleCode = so.code;
    await post(`sales-orders/${sale}/deliver`, { date: '2019-03-04', items: [{ lineIndex: 0, quantity: 50, warehouseId: wh }] }).expect(200);
  }, 240_000);
  afterAll(() => qa?.close());

  it('quỹ ngoại tệ không nhận phiếu thường; đơn nhập có loại tiền phải có tỷ giá', async () => {
    await post('cash-vouchers', { kind: 'THU', date: '2019-03-05', category: 'E2E Góp vốn', partnerType: 'KHAC', accountId: usd, amount: 1_000 }).expect(400);
    await post('purchase-orders', { supplierId, date: '2019-03-01', currency: 'USD', lines: [{ productId: part, quantity: 1, unitPrice: 1 }] }).expect(400);
    await post('cash-accounts', { name: 'Sai', type: 'TIEN_MAT', openingBalance: 0, currency: 'USD', fxOpening: 5 }).expect(400);
    const docs = (await overview()).documents;
    expect(docs.map((d) => [d.ref, d.fxOpen, d.vndOpen, d.bookRate])).toEqual([[saleCode, 1000, 23_100_000, 23_100], [buyCode, 1000, 23_000_000, 23_000]]);
    await matched();
  });

  it('mua 600 USD, khách trả 400 USD: quỹ 1.000 USD, lãi tỷ giá vào 515', async () => {
    await post('cash-transfers', { fromAccountId: vnd, toAccountId: usd, date: '2019-03-05', amount: 13_920_000 }).expect(400); // thiếu số USD
    await post('cash-transfers', { fromAccountId: vnd, toAccountId: usd, date: '2019-03-05', amount: 13_920_000, fxAmount: 600 }).expect(201); // 23.200
    await fxVoucher({ kind: 'THU', date: '2019-03-06', category: thu, partnerId: customerId, fxAmount: 400, lines: [{ ref: saleCode, fxAmount: 400 }] }).expect(400); // thiếu tỷ giá
    await fxVoucher({ kind: 'THU', date: '2019-03-06', category: thu, partnerId: customerId, fxAmount: 1001, rate: 23_300, lines: [{ ref: saleCode, fxAmount: 1001 }] }).expect(400);
    const r = (await fxVoucher({ kind: 'THU', date: '2019-03-06', category: thu, partnerId: customerId, fxAmount: 400, rate: 23_300, lines: [{ ref: saleCode, fxAmount: 400 }] }).expect(201)).body;
    expect(r).toMatchObject({ amount: 9_320_000, difference: 80_000 }); // 400 × (23.300 − 23.100)
    expect(await net('515')).toBe(-80_000);
    expect(await debt('receivables', customerId)).toBe(600 * 23_100);
    expect((await overview()).accounts.find((a) => a.id === usd)).toMatchObject({ fx: 1000, vnd: 23_240_000 });
    await matched();
  });

  it('trả nhà cung cấp 500 USD theo tỷ giá ghi sổ của quỹ: lỗ vào 635; huỷ phiếu thì mọi số trở lại', async () => {
    await fxVoucher({ kind: 'CHI', date: '2019-03-07', category: chi, partnerId: supplierId, fxAmount: 1500, lines: [{ ref: buyCode, fxAmount: 1000 }] }).expect(400); // quỹ chỉ có 1.000
    await fxVoucher({ kind: 'CHI', date: '2019-03-07', category: chi, partnerId: supplierId, fxAmount: 500, lines: [{ ref: buyCode, fxAmount: 300 }] }).expect(400); // 200 USD chưa gắn đơn trong khi đơn còn nợ
    const pay = () => fxVoucher({ kind: 'CHI', date: '2019-03-07', category: chi, partnerId: supplierId, fxAmount: 500, lines: [{ ref: buyCode, fxAmount: 500 }] }).expect(201);
    const first = (await pay()).body;
    expect(first).toMatchObject({ amount: 11_620_000, difference: -120_000 }); // 500 × (23.240 − 23.000)
    expect([await net('635'), await debt('payables', supplierId)]).toEqual([120_000, 11_500_000]);
    await matched();
    await post(`cash-vouchers/${first.id}/cancel`, {}).expect(200);
    expect([await net('635'), await debt('payables', supplierId)]).toEqual([0, 23_000_000]);
    await matched();
    await pay();
  });

  it('bán 100 USD: chênh lệch với giá ghi sổ vào 515, huỷ được', async () => {
    const t = (await post('cash-transfers', { fromAccountId: usd, toAccountId: vnd, date: '2019-03-08', amount: 2_350_000, fxAmount: 100 }).expect(201)).body;
    expect(t.difference).toBe(26_000); // 2.350.000 − 100 × 23.240
    expect(await net('515')).toBe(-106_000);
    await matched();
    await post(`cash-transfers/${t.id}/cancel`, {}).expect(200);
    expect(await net('515')).toBe(-80_000);
    await matched();
  });

  let revaluation = '';
  it('đánh giá lại 31/03 theo 23.500: tiền, phải thu lãi; phải trả lỗ; 413 về 0', async () => {
    await post('accounting/fx/revaluations', { date: '2019-03-31', rates: [] }).expect(400);
    await qa.sale.post('/api/accounting/fx/revaluations', { date: '2019-03-31', rates: [{ currency: 'USD', rate: 23_500 }] }).expect(403);
    await post('accounting/fx/rates', { currency: 'USD', date: '2019-03-31', rate: 23_500 }).expect(201);
    const p = await get<{ gain: number; rates: object[]; missing: string[] }>('accounting/fx/revaluation-preview?date=2019-03-31');
    // tiền 500 × 260 = 130.000; phải thu 600 × 400 = 240.000; phải trả 500 × 500 = −250.000
    expect(p).toMatchObject({ gain: 120_000, rates: [{ currency: 'USD', rate: 23_500 }], missing: [] });
    const r = (await post('accounting/fx/revaluations', { date: '2019-03-31', rates: [{ currency: 'USD', rate: 23_500 }] }).expect(201)).body;
    revaluation = r.id;
    expect(r.gain).toBe(120_000);
    expect([await debt('receivables', customerId), await debt('payables', supplierId)]).toEqual([14_100_000, 11_750_000]);
    expect(await net('515')).toBe(-200_000);
    await matched();
    const flow = await get<{ items: { code: string; amount: number }[]; check: { difference: number } }>('accounting/cash-flow?from=2019-01-01&to=2019-12-31');
    expect(flow.items.find((i) => i.code === '61')!.amount).toBe(130_000);
    expect(flow.check.difference).toBe(0);
    await fxVoucher({ kind: 'THU', date: '2019-03-20', category: thu, partnerId: customerId, fxAmount: 1, rate: 23_300 }).expect(400); // trước ngày đánh giá lại
  });

  it('thu nốt sau đánh giá lại dùng tỷ giá mới; huỷ đánh giá lại phải huỷ phiếu đó trước', async () => {
    const r = (await fxVoucher({ kind: 'THU', date: '2019-04-05', category: thu, partnerId: customerId, fxAmount: 600, rate: 23_600, lines: [{ ref: saleCode, fxAmount: 600 }] }).expect(201)).body;
    expect(r.difference).toBe(60_000); // 600 × (23.600 − 23.500)
    expect(await debt('receivables', customerId)).toBe(0);
    await matched();
    await post(`accounting/fx/revaluations/${revaluation}/undo`).expect(400);
    await post(`cash-vouchers/${r.id}/cancel`, {}).expect(200);
    await post(`accounting/fx/revaluations/${revaluation}/undo`).expect(200);
    expect([await debt('receivables', customerId), await debt('payables', supplierId), await net('515')]).toEqual([13_860_000, 11_500_000, -80_000]);
    await matched();
  });

  it('đánh giá lại SAU khi đã thu ở tháng sau: chênh lệch tháng sau tự bớt, đơn vẫn hết nợ', async () => {
    expect((await fxVoucher({ kind: 'THU', date: '2019-04-05', category: thu, partnerId: customerId, fxAmount: 600, rate: 23_600, lines: [{ ref: saleCode, fxAmount: 600 }] }).expect(201)).body.difference).toBe(300_000);
    await post('accounting/fx/revaluations', { date: '2019-03-31', rates: [{ currency: 'USD', rate: 23_500 }] }).expect(201);
    expect(await debt('receivables', customerId)).toBe(0);
    expect(await qa.net('515', '2019-04-01', '2019-04-30')).toBe(-60_000);
    await matched();
    const o = await overview();
    expect(o.documents.map((d) => [d.ref, d.fxOpen, d.bookRate])).toEqual([[buyCode, 500, 23_500]]);
    const id = o.revaluations.find((x) => x.canUndo)!.id;
    await post(`accounting/fx/revaluations/${id}/undo`).expect(200);
    expect([await debt('receivables', customerId), await qa.net('515', '2019-04-01', '2019-04-30')]).toEqual([0, -300_000]);
    await matched();
  });

  it('hoá đơn dịch vụ bằng USD: ghi nợ theo tỷ giá hoá đơn, trả bằng quỹ USD thì tính chênh lệch', async () => {
    const debtBefore = await debt('payables', supplierId);
    const bill = (body: object = {}) => post('purchase-bills', { supplierId, date: '2019-04-10', invoiceNo: 'INV-1', currency: 'USD', exchangeRate: 23_400, lines: [{ accountCode: '642', description: 'Phí tư vấn', amount: 100, vatRate: 10 }], ...body });
    await bill({ exchangeRate: undefined }).expect(400);
    await bill({ currency: 'VND' }).expect(400);
    const b = (await bill().expect(201)).body;
    expect(b).toMatchObject({ currency: 'USD', exchangeRate: 23_400, taxable: 2_340_000, vat: 234_000, total: 2_574_000 });
    expect(b.lines[0]).toMatchObject({ amount: 2_340_000, amountFx: 100 });
    expect(await debt('payables', supplierId)).toBe(debtBefore + 2_574_000);
    expect((await overview()).documents.find((d) => d.ref === b.code)).toMatchObject({ fxOpen: 110, vndOpen: 2_574_000, bookRate: 23_400 });
    await matched();
    const paid = (await fxVoucher({ kind: 'CHI', date: '2019-04-11', category: chi, partnerId: supplierId, fxAmount: 110, lines: [{ ref: b.code, fxAmount: 110 }] }).expect(201)).body;
    expect(paid.amount + paid.difference).toBe(2_574_000);
    expect(await debt('payables', supplierId)).toBe(debtBefore);
    await matched();
    await post(`purchase-bills/${b.id}/cancel`).expect(400);
    await post(`cash-vouchers/${paid.id}/cancel`, {}).expect(200);
    await post(`purchase-bills/${b.id}/cancel`).expect(200);
    expect(await debt('payables', supplierId)).toBe(debtBefore);
    await matched();
  });

  it('đổi thẳng USD sang EUR: xuất theo giá ghi sổ, nhận theo giá thực tế, chênh lệch vào 515', async () => {
    const eur = (await post('cash-accounts', { name: 'EUR ngân hàng', type: 'NGAN_HANG', accountNumber: '3', openingBalance: 0, currency: 'EUR' }).expect(201)).body.id;
    const of = async (id: string) => { const a = (await overview()).accounts.find((x) => x.id === id)!; return { fx: a.fx, vnd: a.vnd }; };
    const before = await of(usd), income = await net('515'), bankTotal = await net('112');
    const out = Math.round((before.vnd / before.fx) * 100);
    const swap = (body: object) => post('cash-transfers', { fromAccountId: usd, toAccountId: eur, date: '2019-04-20', amount: out + 50_000, fxAmount: 100, ...body });
    await swap({}).expect(400); // thiếu số EUR
    const t = (await swap({ toFxAmount: 90 }).expect(201)).body;
    expect(t).toMatchObject({ fxAmount: 100, toFxAmount: 90, toCurrency: 'EUR', difference: 50_000 });
    expect([await of(usd), await of(eur)]).toEqual([{ fx: before.fx - 100, vnd: before.vnd - out }, { fx: 90, vnd: out + 50_000 }]);
    expect([await net('515') - income, await net('112') - bankTotal, await net('113')]).toEqual([-50_000, 50_000, 0]);
    await post(`cash-transfers/${t.id}/cancel`, {}).expect(200);
    expect([await of(usd), await of(eur), await net('515')]).toEqual([before, { fx: 0, vnd: 0 }, income]);
    await matched();
  });
});
