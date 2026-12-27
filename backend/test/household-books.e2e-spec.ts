// Đợt 10 — sổ kế toán hộ kinh doanh (Thông tư 152/2025/TT-BTC): S2a, S2b, S2c, S2e và thiết lập thuế từng năm.
// Database riêng nt_qa_hkd, năm 2019, mọi số tính tay ghi ở từng bài. Hàng A giá vốn 50.000, bán 100.000; không ghi thuế trên đơn.
import { vnDay } from '../src/common/text.js';
import { openQaApp, QaApp } from './qa-app.js';

const WH = 'wh-ninhtrang';
const GROUPS = [{ key: 'PHAN_PHOI', vat: 1, pit: 0.5 }, { key: 'SAN_XUAT', vat: 3, pit: 1.5 }, { key: 'DICH_VU', vat: 5, pit: 2 }, { key: 'CHO_THUE', vat: 5, pit: 5 }, { key: 'KHAC', vat: 2, pit: 1 }];
const SETUP = { band: 'DEN_3_TY', method: 'DOANH_THU', exemptRevenue: 1_000_000_000, exemptGroup: null, mainGroup: 'PHAN_PHOI', groups: GROUPS, incomeRate: 15, pitReduction: 0, expenseMap: {} };
const Q1 = ['2019-01-01', '2019-03-31'], Q2 = ['2019-04-01', '2019-06-30'], YEAR = ['2019-01-01', '2019-12-31'];

interface Line { productId: string; quantity: number; unitPrice: number; unit?: string }

describe('Sổ kế toán hộ kinh doanh (e2e)', () => {
  let qa: QaApp;
  let goods = '', service = '', customerId = '', fund = '';
  let second: { id: string; lines: { id: string }[] };

  const book = async (kind: 'revenue' | 'income' | 'money', [from, to]: string[]) => (await qa.manager.get(`/api/accounting/household/${kind}?from=${from}&to=${to}`).expect(200)).body;
  const setup = (over: object = {}, year = 2019) => qa.manager.put(`/api/accounting/household/settings/${year}`, { ...SETUP, ...over });
  const group = (b: { groups: { key: string }[] }, key: string) => b.groups.find((g) => g.key === key);
  const newOrder = async (date: string, lines: Line[], discountAmount = 0) =>
    (await qa.manager.post('/api/sales-orders', { customerId, tagIds: [], orderDate: date, discountAmount, lines: lines.map((l) => ({ unit: 'Cái', vatRate: 0, warehouseId: WH, ...l })) }).expect(201)).body as { id: string; lines: { id: string }[] };
  const sell = async (date: string, lines: Line[], discountAmount = 0) => {
    const o = await newOrder(date, lines, discountAmount);
    await qa.manager.post(`/api/sales-orders/${o.id}/deliver`, { date, items: lines.map((l, lineIndex) => ({ lineIndex, quantity: l.quantity, warehouseId: WH })) }).expect(200);
    return o;
  };

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_hkd');
    await qa.manager.post('/api/accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    goods = (await qa.manager.post('/api/products', { name: 'E2E Hàng bán', type: 'VAT_TU', baseUnit: 'Cái', retailPrice: 100_000, defaultWarehouseId: WH }).expect(201)).body.id;
    service = (await qa.manager.post('/api/products', { name: 'E2E Công lắp đặt', type: 'DICH_VU', baseUnit: 'Lần', retailPrice: 100_000_000 }).expect(201)).body.id;
    customerId = (await qa.manager.post('/api/customers', { name: 'Chị Hoa', type: 'SI', creditDays: 0, tagIds: [], addresses: [{ address: '5 Lê Lợi, Huế', isDefault: true }] }).expect(201)).body.id;
    fund = (await qa.manager.post('/api/cash-accounts', { name: 'E2E Quỹ hộ', type: 'TIEN_MAT', openingBalance: 5_000_000 }).expect(201)).body.id;
    await qa.manager.post('/api/warehouse-vouchers', { type: 'NHAP', date: '2019-01-05', warehouseId: WH, lines: [{ productId: goods, quantity: 30_000, unitPrice: 50_000 }] }).expect(201);

    await sell('2019-02-10', [{ productId: goods, quantity: 8000, unitPrice: 100_000 }]); // 800 triệu, giá vốn 400 triệu
    // 600 triệu hàng + 100 triệu công, chiết khấu cả đơn 7 triệu chia 6 : 1 → 594 triệu + 99 triệu; giá vốn 300 triệu
    second = await sell('2019-05-10', [{ productId: goods, quantity: 6000, unitPrice: 100_000 }, { productId: service, quantity: 1, unitPrice: 100_000_000, unit: 'Lần' }], 7_000_000);
    // Trả 40 cái × 99.000 = 3,96 triệu (giá vốn 2 triệu), giảm giá 1 triệu
    await qa.manager.post(`/api/sales-orders/${second.id}/returns`, { date: '2019-06-05', warehouseId: WH, reason: 'Hàng lỗi', lines: [{ orderLineId: second.lines[0].id, quantity: 40 }] }).expect(201);
    await qa.manager.post(`/api/sales-orders/${second.id}/allowances`, { date: '2019-06-06', reason: 'Hàng xước', lines: [{ orderLineId: second.lines[0].id, taxable: 1_000_000 }] }).expect(201);
  }, 240_000);
  afterAll(async () => { await qa?.close(); });

  it('chưa thiết lập: gợi ý mức theo doanh thu và dùng tỷ lệ điền sẵn', async () => {
    // 800 + 594 + 99 − 3,96 − 1 = 1.488,04 triệu
    const s = (await qa.manager.get('/api/accounting/household/settings/2019').expect(200)).body;
    expect(s).toMatchObject({ saved: false, revenue: 1_488_040_000, lastYearRevenue: 0, suggestedBand: 'DEN_3_TY', setup: { band: 'DEN_3_TY', method: 'DOANH_THU', groups: GROUPS, incomeRate: 15, pitReduction: 0 } });
    expect(s.expenseAccounts.map((a: { code: string }) => a.code)).toEqual(expect.arrayContaining(['632', '642', '811']));
    expect(s.expenseAccounts.some((a: { code: string }) => a.code.startsWith('821'))).toBe(false);
    expect(await book('revenue', Q1)).toMatchObject({ saved: false, form: 'S2a-HKD' });
  });

  it('S2a: doanh thu theo ngành nghề, thuế từng quý cộng lại bằng cả năm', async () => {
    await setup({ ownerName: 'Nguyễn Văn Hộ' }).expect(200);
    const q1 = await book('revenue', Q1), q2 = await book('revenue', Q2), year = await book('revenue', YEAR);
    // Quý I: 800 triệu × 1% = 8 triệu; TNCN chưa có vì chưa quá 1 tỷ.
    expect(q1.totals).toEqual({ revenue: 800_000_000, vat: 8_000_000, pitBase: 0, pit: 0, pitPayable: 0 });
    // Quý II: hàng 589,04 triệu × 1% + công 99 triệu × 5% = 5.890.400 + 4.950.000.
    expect(group(q2, 'PHAN_PHOI')).toMatchObject({ revenue: 589_040_000, vat: 5_890_400 });
    expect(group(q2, 'DICH_VU')).toMatchObject({ revenue: 99_000_000, vat: 4_950_000, pitBase: 0, pit: 0 });
    // Mức 1 tỷ trừ hết phần công (tỷ lệ cao hơn) trước, còn 901 triệu trừ vào hàng: 1.389,04 − 901 = 488,04 triệu × 0,5%.
    expect(q2.totals).toEqual({ revenue: 688_040_000, vat: 10_840_400, pitBase: 488_040_000, pit: 2_440_200, pitPayable: 2_440_200 });
    expect(year.totals).toEqual({ revenue: 1_488_040_000, vat: 18_840_400, pitBase: 488_040_000, pit: 2_440_200, pitPayable: 2_440_200 });
    expect(q2.rows.map((r: { date: string; group: string; amount: number }) => [r.date, r.group, r.amount])).toEqual([
      ['2019-05-10', 'PHAN_PHOI', 594_000_000], ['2019-05-10', 'DICH_VU', 99_000_000], ['2019-06-05', 'PHAN_PHOI', -3_960_000], ['2019-06-06', 'PHAN_PHOI', -1_000_000],
    ]);
    expect(q2.warnings).toEqual([]);
    expect(year).toMatchObject({ saved: true, truncated: false, yearToDate: 1_488_040_000 });

    // Giảm 30% thuế TNCN: 2.440.200 − 732.060. Chọn trừ mức miễn thuế vào ngành hàng trước: công còn 99 triệu × 2%, hàng còn 389,04 triệu × 0,5%.
    await setup({ pitReduction: 30 }).expect(200);
    expect((await book('revenue', YEAR)).totals).toMatchObject({ pit: 2_440_200, pitPayable: 1_708_140 });
    await setup({ exemptGroup: 'PHAN_PHOI' }).expect(200);
    expect((await book('revenue', YEAR)).totals).toMatchObject({ pitBase: 488_040_000, pit: 3_925_200 });
  });

  it('chọn ngành nghề riêng cho mặt hàng; đơn có ghi thuế GTGT thì nhắc', async () => {
    const base = { name: 'E2E Công lắp đặt', type: 'DICH_VU', baseUnit: 'Lần', retailPrice: 100_000_000 };
    await qa.manager.put(`/api/products/${service}`, { ...base, taxGroup: 'LA_HOAC' }).expect(400);
    await qa.manager.put(`/api/products/${service}`, { ...base, taxGroup: 'SAN_XUAT' }).expect(200);
    await setup().expect(200);
    const q2 = await book('revenue', Q2);
    expect([group(q2, 'DICH_VU'), group(q2, 'SAN_XUAT')]).toEqual([undefined, expect.objectContaining({ revenue: 99_000_000, vat: 2_970_000 })]);
    // Không gửi thì giữ nguyên, gửi null thì về theo loại hàng.
    expect((await qa.manager.put(`/api/products/${service}`, base).expect(200)).body.taxGroup).toBe('SAN_XUAT');
    expect((await qa.manager.put(`/api/products/${service}`, { ...base, taxGroup: null }).expect(200)).body.taxGroup).toBeNull();

    const o = (await qa.manager.post('/api/sales-orders', { customerId, tagIds: [], orderDate: '2018-08-01', discountAmount: 0, lines: [{ productId: service, unit: 'Lần', quantity: 1, unitPrice: 1_000_000, vatRate: 10 }] }).expect(201)).body;
    await qa.manager.post(`/api/sales-orders/${o.id}/deliver`, { date: '2018-08-01', items: [{ lineIndex: 0, quantity: 1 }] }).expect(200);
    const old = await book('revenue', ['2018-01-01', '2018-12-31']);
    expect(old).toMatchObject({ saved: false, form: 'S1a-HKD', totals: { revenue: 1_100_000, vat: 0, pit: 0 } });
    expect(old.warnings).toEqual([expect.stringContaining('100.000 đ thuế GTGT')]);
  });

  it('S2b và S2c: thuế TNCN theo thu nhập, chi phí xếp đúng dòng của mẫu', async () => {
    const supplierId = (await qa.manager.get('/api/suppliers').expect(200)).body[0].id;
    // Điện nước 10 triệu + thuế 1 triệu; chi khác 2,2 triệu; tiền phạt 0,5 triệu (811, không tính vào chi phí); lãi vay tự ghi 635.
    await qa.manager.post('/api/purchase-bills', { supplierId, date: '2019-05-20', lines: [{ accountCode: '642', description: 'Điện nước', amount: 10_000_000, vatRate: 10 }] }).expect(201);
    await qa.manager.post('/api/cash-vouchers', { kind: 'CHI', date: '2019-05-15', category: 'Chi khác', partnerType: 'KHAC', accountId: fund, amount: 2_200_000, description: 'Sửa xe' }).expect(201);
    await qa.manager.post('/api/accounting/journal', { date: '2019-06-10', description: 'Phạt chậm nộp', lines: [{ accountCode: '811', debit: 500_000, credit: 0 }, { accountCode: '111', debit: 0, credit: 500_000 }] }).expect(201);

    await setup({ method: 'THU_NHAP' }).expect(200);
    const sold = await book('revenue', Q2);
    expect(sold).toMatchObject({ form: 'S2b-HKD', totals: { vat: 10_840_400, pit: 0 } });

    const q2 = await book('income', Q2);
    const cost = Object.fromEntries(q2.expenses.map((e: { key: string; amount: number }) => [e.key, e.amount]));
    // a) 6.000 × 50.000 − 40 × 50.000 = 298 triệu; d) 10 + 2,2 triệu. Chênh lệch 688,04 − 310,2 = 377,84 triệu × 15%.
    expect(cost).toEqual({ a: 298_000_000, b: 0, c: 0, d: 12_200_000, dd: 0, e: 0, KHONG_TRU: 500_000 });
    expect(q2).toMatchObject({ form: 'S2c-HKD', taxed: true, revenue: 688_040_000, expense: 310_200_000, income: 377_840_000, tax: 56_676_000, payable: 56_676_000 });
    expect(q2.yearToDate).toEqual({ revenue: 1_488_040_000, expense: 710_200_000, income: 777_840_000, tax: 116_676_000, payable: 116_676_000 });
    expect(q2.warnings).toEqual([expect.stringContaining('1.000.000 đ thuế GTGT đầu vào')]);
    // Giá vốn trên sổ này bằng phát sinh 632 trên sổ cái.
    expect(await qa.net('632', Q2[0], Q2[1])).toBe(298_000_000);

    // Kế toán đưa cả TK 642 ra khỏi chi phí hợp lý; mức trên 3 tỷ thì luôn tính theo thu nhập dù gửi cách khác.
    await setup({ band: 'DEN_50_TY', method: 'DOANH_THU', incomeRate: 17, expenseMap: { 642: 'KHONG_TRU' } }).expect(200);
    const over = await book('income', Q2);
    expect(over).toMatchObject({ setup: { method: 'THU_NHAP' }, expense: 298_000_000, income: 390_040_000, tax: 66_306_800 });
  });

  it('miễn thuế: mẫu S1a, doanh thu vượt mức thì nhắc; S2c không ra thuế', async () => {
    await setup({ band: 'MIEN', method: null }).expect(200);
    const q1 = await book('revenue', Q1), year = await book('revenue', YEAR);
    expect(q1).toMatchObject({ form: 'S1a-HKD', totals: { revenue: 800_000_000, vat: 0, pit: 0 }, warnings: [] });
    expect(year.warnings).toEqual([expect.stringContaining('1.488.040.000 đ, đã vượt mức')]);
    expect(await book('income', Q2)).toMatchObject({ taxed: false, tax: 0, payable: 0 });
  });

  it('hàng giao theo chuyến: doanh thu và giá vốn vào sổ, hàng mang về được trừ', async () => {
    const today = vnDay(), all = [`${today.slice(0, 4)}-01-01`, today];
    const pick = (b: { expenses: { key: string; amount: number }[] }) => b.expenses.find((e) => e.key === 'a')!.amount;
    const before = await book('income', all);
    const o = await newOrder(today, [{ productId: goods, quantity: 10, unitPrice: 100_000 }]);
    const trip = (await qa.manager.post('/api/delivery-trips', { date: today }).expect(201)).body;
    await qa.manager.post(`/api/delivery-trips/${trip.id}/orders`, { orderIds: [o.id] }).expect(200);
    await qa.manager.post(`/api/delivery-trips/${trip.id}/ship`).expect(200);
    await qa.manager.post(`/api/delivery-trips/${trip.id}/orders/${o.id}/confirm`, { lines: [{ lineIndex: 0, received: 7 }] }).expect(200);
    await qa.manager.post(`/api/delivery-trips/${trip.id}/return`).expect(200);
    const after = await book('income', all);
    expect([after.revenue - before.revenue, pick(after) - pick(before)]).toEqual([700_000, 350_000]); // 7 cái × 100.000, 7 × 50.000
  });

  it('S2e: từng quỹ có đầu kỳ, thu, chi, cuối kỳ', async () => {
    await qa.manager.post('/api/cash-vouchers', { kind: 'THU', date: '2019-07-02', category: 'Thu khác', partnerType: 'KHAC', accountId: fund, amount: 700_000 }).expect(201);
    const mine = (b: { accounts: { id: string }[] }) => b.accounts.find((a) => a.id === fund);
    expect(mine(await book('money', Q2))).toMatchObject({ type: 'TIEN_MAT', opening: 5_000_000, received: 0, paid: 2_200_000, closing: 2_800_000, rows: [expect.objectContaining({ date: '2019-05-15', paid: 2_200_000, description: 'Chi khác · Sửa xe' })] });
    expect(mine(await book('money', ['2019-07-01', '2019-09-30']))).toMatchObject({ opening: 2_800_000, received: 700_000, paid: 0, closing: 3_500_000 });
  });

  it('thiết lập: chặn dữ liệu sai và người không có quyền; năm sau lấy bản năm trước làm mẫu', async () => {
    await setup({ groups: GROUPS.slice(1) }).expect(400);
    await setup({ groups: [...GROUPS.slice(1), GROUPS[1]] }).expect(400);
    await setup({ expenseMap: { 642: 'x' } }).expect(400);
    await setup({ expenseMap: { 111: 'a' } }).expect(400);
    await setup({ incomeRate: 120 }).expect(400);
    await qa.manager.get('/api/accounting/household/revenue?from=2019-12-01&to=2020-01-31').expect(400); // hai năm
    await qa.sale.get('/api/accounting/household/revenue?from=2019-01-01&to=2019-03-31').expect(403);
    await qa.sale.put('/api/accounting/household/settings/2019', SETUP).expect(403);
    await setup({ groups: GROUPS.map((g) => (g.key === 'KHAC' ? { ...g, vat: 2.5 } : g)), ownerName: 'Nguyễn Văn Hộ', pitReduction: 30 }).expect(200);
    const next = (await qa.manager.get('/api/accounting/household/settings/2020').expect(200)).body;
    expect(next).toMatchObject({ saved: false, setup: { ownerName: 'Nguyễn Văn Hộ', pitReduction: 0 } });
    expect(next.setup.groups.find((g: { key: string }) => g.key === 'KHAC').vat).toBe(2.5);
    expect(await qa.prisma.auditLog.count({ where: { action: 'accounting.household_setup' } })).toBeGreaterThan(0);
  });
});
