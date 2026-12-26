// Tờ khai hàng nhập khẩu: thuế nhập khẩu vào giá nhập (Có 3333), thuế GTGT được khấu trừ (Có 33312), nộp thuế. Database riêng nt_qa_import_tax, 2019.
import { QaApp, openQaApp } from './qa-app.js';

describe('Thuế hàng nhập khẩu (e2e)', () => {
  let qa: QaApp;
  let bank = '', supplierId = '', orderId = '', emptyOrder = '', billId = '';
  const product: string[] = [];
  const post = (url: string, body: object = {}) => qa.manager.post(`/api/${url}`, body);
  const get = async <T>(url: string) => (await qa.manager.get(`/api/${url}`).expect(200)).body as T;
  const net = (code: string) => qa.net(code, '2019-01-01', '2019-12-31');
  const avg = async (i: number) => (await qa.prisma.product.findUniqueOrThrow({ where: { id: product[i] } })).avgCost.toNumber();
  const owed = async () => (await get<{ partnerId: string; total: number }[]>('payables')).find((r) => r.partnerId === supplierId);
  const declare = (body: object = {}) => post('purchase-bills/import', { purchaseOrderId: orderId, date: '2019-02-02', declarationNo: '10350001', customsValue: 2_000_000, duty: 200_000, vatRate: 10, ...body });
  const vat = (from: string, to: string) => get<{ rows: { number: string; vat: number; taxable: number }[]; uninvoiced: { ref: string; vat: number }[] }>(`accounting/vat/inputs?from=${from}&to=${to}`);

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_import_tax');
    await post('accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    bank = (await post('cash-accounts', { name: 'E2E Ngân hàng', type: 'NGAN_HANG', accountNumber: '1', openingBalance: 100_000_000 }).expect(201)).body.id;
    supplierId = (await post('suppliers', { name: 'E2E NCC nước ngoài', creditDays: 0 }).expect(201)).body.id;
    for (const name of ['E2E Hàng A', 'E2E Hàng B']) product.push((await post('products', { name, type: 'VAT_TU', baseUnit: 'Cái' }).expect(201)).body.id);
    const order = async (lines: object[]) => (await post('purchase-orders', { supplierId, date: '2019-02-01', lines }).expect(201)).body.id as string;
    orderId = await order([{ productId: product[0], quantity: 10, unitPrice: 100_000, vatRate: 0, warehouseId: 'wh-vattu' }, { productId: product[1], quantity: 5, unitPrice: 200_000, vatRate: 0, warehouseId: 'wh-vattu' }]);
    await post(`purchase-orders/${orderId}/send`).expect(200);
    await post(`purchase-orders/${orderId}/receive`, { date: '2019-02-01', items: [{ lineIndex: 0, quantity: 10, warehouseId: 'wh-vattu' }, { lineIndex: 1, quantity: 5, warehouseId: 'wh-vattu' }] }).expect(200);
    emptyOrder = await order([{ productId: product[0], quantity: 1, unitPrice: 1000, vatRate: 0, warehouseId: 'wh-vattu' }]);
  }, 240_000);
  afterAll(() => qa?.close());

  it('kiểm tra: quyền, thuế, đơn chưa nhận hàng', async () => {
    await qa.sale.post('/api/purchase-bills/import', { purchaseOrderId: orderId, date: '2019-02-02', declarationNo: '1', customsValue: 1, duty: 1, vatRate: 0 }).expect(403);
    await declare({ duty: 0, vatRate: 0 }).expect(400);
    await declare({ duty: -1 }).expect(400);
    await declare({ vatRate: 0, vat: 5 }).expect(400);
    await declare({ purchaseOrderId: emptyOrder }).expect(400);
  });

  it('ghi tờ khai: thuế nhập khẩu vào giá nhập, thuế GTGT tính trên trị giá cộng thuế nhập khẩu, không thành nợ nhà cung cấp', async () => {
    const debt = await owed();
    const b = (await declare().expect(201)).body;
    billId = b.id;
    expect(b).toMatchObject({ isImport: true, taxable: 200_000, vat: 220_000, purchaseOrderId: orderId });
    expect(b.code).toMatch(/^TNK/);
    expect([await avg(0), await avg(1)]).toEqual([110_000, 220_000]); // hai mặt hàng giá trị bằng nhau, mỗi bên 100.000
    expect([await net('3333'), await net('33312'), await net('133')]).toEqual([-200_000, -220_000, 220_000]);
    expect(await net('156')).toBe(2_200_000);
    expect(await owed()).toEqual(debt);
    await declare().expect(409); // trùng số tờ khai
  });

  it('bảng kê mua vào: chưa nộp thuế thì chưa được kê khai, nộp rồi thì vào tháng nộp', async () => {
    const feb = await vat('2019-02-01', '2019-02-28');
    expect(feb.rows).toEqual([]);
    expect(feb.uninvoiced.find((u) => u.vat === 220_000)).toBeDefined();
    const pay = (part: string, date = '2019-03-05') => post(`import-declarations/${billId}/pay`, { part, date, accountId: bank });
    await pay('GTGT', '2019-02-01').expect(400);
    const v = (await pay('GTGT').expect(201)).body;
    await pay('GTGT').expect(400);
    await pay('NHAP_KHAU').expect(201);
    expect([await net('3333'), await net('33312'), await net('112')]).toEqual([0, 0, -420_000]);
    expect((await vat('2019-02-01', '2019-02-28')).uninvoiced.filter((u) => u.vat > 0)).toEqual([]);
    expect((await vat('2019-03-01', '2019-03-31')).rows).toEqual([expect.objectContaining({ number: '10350001', taxable: 2_200_000, vat: 220_000 })]);
    await post(`cash-vouchers/${(await qa.prisma.cashVoucher.findUniqueOrThrow({ where: { code: v.voucherCode } })).id}/cancel`).expect(400);
  });

  it('thuế hàng nhập khẩu không lẫn vào thuế GTGT bán ra; bảng cân đối cân', async () => {
    const s = await get<{ output: { vat: number }; reconciliation: { outputVatLedger: number; inputDifference: number } }>('accounting/vat/summary?from=2019-01-01&to=2019-12-31');
    expect(s).toMatchObject({ output: { vat: 0 }, reconciliation: { outputVatLedger: 0, inputDifference: 0 } });
    expect(await get('accounting/statements/financial-position?date=2019-12-31')).toMatchObject({ balanced: true, unmapped: [] });
  });

  it('huỷ: phải huỷ lần nộp trước, rồi giá nhập và sổ về như cũ', async () => {
    await post(`purchase-bills/${billId}/cancel`).expect(400);
    await post(`import-declarations/${billId}/pay/cancel`, { part: 'GTGT' }).expect(200);
    await post(`import-declarations/${billId}/pay/cancel`, { part: 'GTGT' }).expect(400);
    await post(`import-declarations/${billId}/pay/cancel`, { part: 'NHAP_KHAU', reason: 'sai quỹ' }).expect(200);
    await post(`purchase-bills/${billId}/cancel`, { reason: 'sai tờ khai' }).expect(200);
    expect([await avg(0), await avg(1)]).toEqual([100_000, 200_000]);
    expect([await net('3333'), await net('33312'), await net('133'), await net('156')]).toEqual([0, 0, 0, 2_000_000]);
    await post(`import-declarations/${billId}/pay`, { part: 'GTGT', date: '2019-03-05', accountId: bank }).expect(400);
    const again = (await declare().expect(201)).body; // số tờ khai dùng lại được sau khi huỷ
    await post(`purchase-bills/${again.id}/cancel`, { reason: 'thử' }).expect(200);
  });

  it('thuế tiêu thụ đặc biệt và bảo vệ môi trường: vào giá nhập, vào giá tính thuế GTGT, nộp bằng phiếu riêng', async () => {
    await declare({ exciseTax: -1 }).expect(400);
    const b = (await declare({ declarationNo: '10350002', exciseTax: 300_000, envTax: 100_000 }).expect(201)).body;
    expect(b).toMatchObject({ duty: 200_000, exciseTax: 300_000, envTax: 100_000, taxable: 600_000, vat: 260_000, total: 860_000 });
    expect(b.lines.map((l: { amount: number }) => l.amount)).toEqual([200_000, 300_000, 100_000]);
    expect([await avg(0), await avg(1)]).toEqual([130_000, 260_000]);
    const taxes = () => Promise.all(['3333', '3332', '33381', '33312'].map(net));
    expect(await taxes()).toEqual([-200_000, -300_000, -100_000, -260_000]);
    const pay = (part: string) => post(`import-declarations/${b.id}/pay`, { part, date: '2019-03-05', accountId: bank });
    await pay('KHAC').expect(400);
    for (const part of ['NHAP_KHAU', 'TTDB', 'BVMT', 'GTGT']) await pay(part).expect(201);
    await pay('TTDB').expect(400);
    expect([await taxes(), await net('112')]).toEqual([[0, 0, 0, 0], -860_000]);
    const paid = await qa.prisma.purchaseBill.findUniqueOrThrow({ where: { id: b.id } });
    await post(`cash-vouchers/${paid.envVoucherId}/cancel`).expect(400);
    await post('cash-vouchers', { kind: 'CHI', date: '2019-03-05', category: 'Nộp thuế tiêu thụ đặc biệt hàng nhập khẩu', partnerType: 'KHAC', accountId: bank, amount: 1000 }).expect(400);
    expect(await get('accounting/statements/financial-position?date=2019-02-28')).toMatchObject({ balanced: true, unmapped: [] });
    await post(`import-declarations/${b.id}/pay/cancel`, { part: 'TTDB' }).expect(200);
    await post(`purchase-bills/${b.id}/cancel`).expect(400); // còn ba khoản đã nộp
    expect(await taxes()).toEqual([0, -300_000, 0, 0]);
  });
});
