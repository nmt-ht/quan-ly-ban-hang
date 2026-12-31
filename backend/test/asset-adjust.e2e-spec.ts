// Nâng cấp, đánh giá lại tài sản cố định: nguyên giá, khấu hao từ tháng điều chỉnh, bút toán, huỷ. Database riêng nt_qa_assetadj, năm 2019.
import { QaApp, openQaApp } from './qa-app.js';

interface Asset { id: string; code: string; cost: number; accumulated: number; remaining: number; monthly: number; monthsLeft: number }

describe('Nâng cấp, đánh giá lại tài sản cố định (e2e)', () => {
  let qa: QaApp;
  let id = '', up = '', re = '';
  const post = (url: string, body: object = {}) => qa.manager.post(`/api/${url}`, body);
  const net = (code: string) => qa.net(code, '2019-01-01', '2019-12-31');
  const asset = async () => ((await qa.manager.get('/api/accounting/assets').expect(200)).body as Asset[]).find((a) => a.id === id)!;
  const adjust = (body: object) => post('accounting/asset-adjustments', { assetId: id, kind: 'NANG_CAP', date: '2019-03-10', reason: 'Thay động cơ', ...body });

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_assetadj');
    await post('accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    id = (await post('accounting/assets', { name: 'Xe tải', cost: 12_000_000, usageStartDate: '2019-01-01', usefulLifeMonths: 12, expenseAccount: '642' }).expect(201)).body.id;
    await post('accounting/assets/depreciate', { period: '2019-01' }).expect(200);
  }, 240_000);
  afterAll(() => qa?.close());

  it('hoá đơn nâng cấp ghi vào 2413, không ghi vào chi phí', async () => {
    const supplierId = (await post('suppliers', { name: 'E2E Gara', creditDays: 0 }).expect(201)).body.id;
    await post('purchase-bills', { supplierId, date: '2019-03-08', description: 'Thay động cơ', vatRate: 0, lines: [{ description: 'Động cơ', accountCode: '2413', amount: 5_000_000, vatRate: 0 }] }).expect(201);
    expect(await net('2413')).toBe(5_000_000);
  });

  it('từ chối: không có quyền, tháng trước chưa trích, TK sai, không đổi gì', async () => {
    await qa.sale.post('/api/accounting/asset-adjustments', { assetId: id, kind: 'NANG_CAP', date: '2019-03-10', reason: 'x', amount: 1 }).expect(403);
    expect((await adjust({ amount: 5_000_000 }).expect(400)).body.message).toContain('02/2019');
    await post('accounting/assets/depreciate', { period: '2019-02' }).expect(200);
    await adjust({}).expect(400);
    await adjust({ amount: 5_000_000, counterAccount: '211' }).expect(400);
    await adjust({ amount: 5_000_000, counterAccount: '111' }).expect(400);
    await adjust({ amount: 5_000_000, counterAccount: '331' }).expect(400);
    await adjust({ kind: 'DANH_GIA_LAI' }).expect(400);
    await adjust({ kind: 'DANH_GIA_LAI', accumulated: 12_000_000 }).expect(400);
    await adjust({ amount: 5_000_000, date: '2019-02-20' }).expect(400); // tháng 2 đã trích
  });

  it('nâng cấp: nguyên giá tăng, giá trị còn lại chia lại cho số tháng còn lại', async () => {
    up = (await adjust({ amount: 5_000_000, counterAccount: '2413' }).expect(201)).body.id;
    expect(await asset()).toMatchObject({ cost: 17_000_000, accumulated: 2_000_000, remaining: 15_000_000, monthly: 1_500_000, monthsLeft: 10 });
    expect([await net('2413'), await net('211')]).toEqual([0, 5_000_000]);
    expect((await post('accounting/assets/depreciate/undo', { period: '2019-02' })).status).toBeGreaterThanOrEqual(400);
    await post('accounting/assets/depreciate', { period: '2019-03' }).expect(200);
    expect(await asset()).toMatchObject({ accumulated: 3_500_000, monthly: 1_500_000, monthsLeft: 9 });
    await post(`accounting/asset-adjustments/${up}/cancel`).expect(400); // tháng 3 đã trích theo mức mới
  });

  it('đánh giá lại giảm: phần giảm vào 811, đổi số tháng còn lại', async () => {
    re = (await adjust({ kind: 'DANH_GIA_LAI', date: '2019-04-02', reason: 'Giảm giá trị', cost: 13_500_000, remainingMonths: 5 }).expect(201)).body.id;
    expect(await asset()).toMatchObject({ cost: 13_500_000, accumulated: 3_500_000, monthly: 2_000_000, monthsLeft: 5 });
    expect([await net('811'), await net('211')]).toEqual([3_500_000, 1_500_000]);
    const entry = await qa.prisma.journalEntry.findFirstOrThrow({ where: { refType: 'AssetAdjustment', refId: re } });
    await post(`accounting/journal/${entry.id}/reverse`, {}).expect(400);
    await post(`accounting/assets/${id}/dispose`, { date: '2019-04-01', reason: 'x' }).expect(400); // trước ngày đánh giá lại
  });

  it('sổ tài sản: số đầu năm, tăng, trích trong năm, cuối kỳ; biên bản kiểm kê ngày cũ theo nguyên giá ngày đó; thẻ tài sản', async () => {
    const get = async (url: string) => (await qa.manager.get(`/api/accounting/${url}`).expect(200)).body;
    await qa.manager.get('/api/accounting/asset-book?year=abc').expect(400);
    await qa.sale.get('/api/accounting/asset-book?year=2019').expect(403);
    const book = await get('asset-book?year=2019');
    expect(book.rows).toHaveLength(1);
    expect(book.rows[0]).toMatchObject({ isNew: true, firstCost: 12_000_000, firstAccumulated: 0, depreciation: 3_500_000, lastCost: 13_500_000, lastAccumulated: 3_500_000, changes: [{ cost: 5_000_000 }, { cost: -3_500_000 }] });
    expect(book).toMatchObject({ opening: { cost: 0 }, closing: { cost: 13_500_000, accumulated: 3_500_000 } });
    // Nguyên giá ban đầu chưa vào 211 (hoá đơn mua ghi riêng) nên sổ lệch đúng 12 triệu; 214 khớp.
    expect(book.ledger).toMatchObject([{ account: '211', difference: 12_000_000 }, { account: '214', difference: 0 }]);
    expect((await get('asset-book?year=2018')).rows).toEqual([]);
    expect((await get('asset-book?year=2020')).opening).toEqual({ cost: 13_500_000, accumulated: 3_500_000 });

    expect((await get('asset-counts/book?date=2019-03-09'))[0]).toMatchObject({ cost: 12_000_000, accumulated: 2_000_000 });
    expect((await get('asset-counts/book?date=2019-03-31'))[0]).toMatchObject({ cost: 17_000_000, accumulated: 3_500_000 });

    const card = await get(`asset-book/cards/${id}`);
    expect(card.costs.map((c: { cost: number }) => c.cost)).toEqual([12_000_000, 5_000_000, -3_500_000]);
    expect(card).toMatchObject({ openingAccumulated: 0, years: [{ year: '2019', amount: 3_500_000, total: 3_500_000 }] });
    await qa.manager.get('/api/accounting/asset-book/cards/khong-co').expect(404);
  });

  it('huỷ lần cuối trước, sổ cái và mức khấu hao trở lại', async () => {
    await post(`accounting/asset-adjustments/${up}/cancel`).expect(400);
    expect((await post(`accounting/asset-adjustments/${re}/cancel`, { reason: 'E2E' }).expect(200)).body.isCancelled).toBe(true);
    expect(await asset()).toMatchObject({ cost: 17_000_000, accumulated: 3_500_000, monthly: 1_500_000, monthsLeft: 9 });
    expect([await net('811'), await net('211')]).toEqual([0, 5_000_000]);
    await post(`accounting/asset-adjustments/${re}/cancel`).expect(400);
    expect((await qa.manager.get('/api/accounting/asset-adjustments').expect(200)).body).toHaveLength(2);
  });

  it('trích hết đời tài sản: hao mòn đúng bằng nguyên giá', async () => {
    for (let m = 4; m <= 12; m++) await post('accounting/assets/depreciate', { period: `2019-${String(m).padStart(2, '0')}` }).expect(200);
    expect(await asset()).toMatchObject({ accumulated: 17_000_000, remaining: 0, monthsLeft: 0 });
  }, 60_000);
});
