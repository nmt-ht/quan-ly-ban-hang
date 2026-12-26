// Khế ước vay (TK 341) và doanh thu nhận trước (TK 3387). Database riêng nt_qa_loans, năm 2019.
import { QaApp, openQaApp } from './qa-app.js';

interface LoanView { id: string; code: string; state: string; balance: number; repaid: number; interestPaid: number; accruedUnpaid?: number; accruals?: object[]; entries: { id: string; isCancelled: boolean; voucherCode?: string; interestVoucherCode?: string; balance?: number }[] }
interface DeferredView { id: string; code: string; recognized: number; remaining: number; status: string; voucherCode: string; entries: { period: string; amount: number }[]; ended: { amount: number; vat: number | null; voucherCode: string | null } | null }

describe('Khế ước vay và doanh thu nhận trước (e2e)', () => {
  let qa: QaApp;
  let bank = '', customerId = '';
  const post = (url: string, body: object = {}) => qa.manager.post(`/api/${url}`, body);
  const get = async <T>(url: string) => (await qa.manager.get(`/api/${url}`).expect(200)).body as T;
  const net = (code: string, to = '2019-12-31') => qa.net(code, '2019-01-01', to);
  const voucherId = async (code: string) => (await qa.prisma.cashVoucher.findUniqueOrThrow({ where: { code } })).id;
  const line = (lines: { code: string; amount: number | null; prior: number | null }[], code: string) => lines.find((l) => l.code === code)!;

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_loans');
    await post('accounting/settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    bank = (await post('cash-accounts', { name: 'E2E Ngân hàng', type: 'NGAN_HANG', accountNumber: '1', openingBalance: 100_000_000 }).expect(201)).body.id;
    customerId = (await post('customers', { name: 'E2E Khách trả trước', type: 'LE', creditDays: 0, tagIds: [] }).expect(201)).body.id;
  }, 240_000);
  afterAll(() => qa?.close());

  describe('khế ước vay', () => {
    let loan: LoanView;
    const terms = { lender: 'E2E Ngân hàng ABC', contractNo: 'HDTD-01', startDate: '2019-01-01', dueDate: '2020-06-30', limitAmount: 730_000_000, annualRate: 10 };
    const refresh = async () => { loan = (await get<LoanView[]>('accounting/loans')).find((l) => l.id === loan.id)!; return loan; };

    it('khai khế ước: kiểm tra điều khoản và quyền', async () => {
      await qa.sale.get('/api/accounting/loans').expect(403);
      await post('accounting/loans', { ...terms, dueDate: '2018-12-31' }).expect(400);
      await post('accounting/loans', { ...terms, openingPrincipal: 1_000_000 }).expect(400); // thiếu ngày
      loan = (await post('accounting/loans', terms).expect(201)).body;
      expect(loan).toMatchObject({ state: 'CHUA_GIAI_NGAN', balance: 0 });
      expect(loan.code).toMatch(/^KU/);
    });

    it('giải ngân: phiếu thu Có 341, không vượt hạn mức', async () => {
      const draw = (body: object) => post(`accounting/loans/${loan.id}/draws`, { date: '2019-01-01', accountId: bank, amount: 365_000_000, ...body });
      await draw({ date: '2018-12-31' }).expect(400);
      await draw({}).expect(201);
      await draw({ amount: 365_000_001, date: '2019-01-10' }).expect(400);
      expect(await net('341')).toBe(-365_000_000);
      expect(await net('112')).toBe(365_000_000);
      expect((await get<{ amount: number; balance: number }>(`accounting/loans/${loan.id}/interest?to=2019-01-31`))).toMatchObject({ balance: 365_000_000, amount: 3_000_000 });
    });

    it('trả gốc và lãi: hai phiếu chi, lãi vào 635, lần sau tính từ ngày đã trả lãi', async () => {
      const pay = (body: object) => post(`accounting/loans/${loan.id}/payments`, { date: '2019-01-31', accountId: bank, ...body });
      await pay({}).expect(400);
      await pay({ principal: 365_000_001 }).expect(400);
      loan = (await pay({ principal: 165_000_000, interest: 3_000_000 }).expect(201)).body;
      expect(loan).toMatchObject({ balance: 200_000_000, repaid: 165_000_000, interestPaid: 3_000_000 });
      expect(await net('341')).toBe(-200_000_000);
      expect(await net('635')).toBe(3_000_000);
      expect((await get<{ from: string; amount: number }>(`accounting/loans/${loan.id}/interest?to=2019-03-02`))).toMatchObject({ from: '2019-01-31', amount: 1_643_836 });
      await pay({ date: '2019-01-15', principal: 1_000_000 }).expect(400); // chen vào khoảng đã trả lãi
    });

    it('phiếu của khế ước không huỷ, không lập tay được ở Thu chi; huỷ phải theo thứ tự', async () => {
      const [draw, pay] = loan.entries;
      await post(`cash-vouchers/${await voucherId(draw.voucherCode!)}/cancel`).expect(400);
      await post(`cash-vouchers/${await voucherId(pay.interestVoucherCode!)}/cancel`).expect(400);
      await post('cash-vouchers', { kind: 'CHI', date: '2019-02-01', category: 'Trả lãi vay', partnerType: 'KHAC', accountId: bank, amount: 1000 }).expect(400);
      await post(`accounting/loans/entries/${draw.id}/cancel`).expect(400); // đã trả lãi tính theo lần này
      await post(`accounting/loans/${loan.id}/cancel`).expect(400);
      await post(`accounting/loans/entries/${pay.id}/cancel`, { reason: 'nhầm' }).expect(200);
      expect(await net('341')).toBe(-365_000_000);
      expect(await net('635')).toBe(0);
      await post(`accounting/loans/entries/${pay.id}/cancel`).expect(400);
      await post(`accounting/loans/${loan.id}/payments`, { date: '2019-01-31', accountId: bank, principal: 165_000_000, interest: 3_000_000 }).expect(201);
    });

    it('sửa điều khoản: gia hạn được, không đổi ngày vay, không hạ hạn mức dưới dư nợ đã có', async () => {
      const put = (body: object) => qa.manager.put(`/api/accounting/loans/${loan.id}`, { ...terms, ...body });
      await put({ startDate: '2019-01-02' }).expect(400);
      await put({ limitAmount: 300_000_000 }).expect(400);
      expect((await put({ dueDate: '2020-12-31' }).expect(200)).body).toMatchObject({ dueDate: '2020-12-31' });
    });

    it('báo cáo tài chính: vay dài hạn, lãi vay, lưu chuyển tiền; bảng cân', async () => {
      const at = async (date: string) => get<{ lines: { code: string; amount: number; prior: number }[]; balanced: boolean; unmapped: string[] }>(`accounting/statements/financial-position?date=${date}`);
      const early = await at('2019-06-30');
      expect([line(early.lines, '416').amount, line(early.lines, '425').amount]).toEqual([0, 200_000_000]);
      expect(early).toMatchObject({ balanced: true, unmapped: [] });
      const late = await at('2019-12-31');
      expect([line(late.lines, '416').amount, line(late.lines, '425').amount]).toEqual([200_000_000, 0]);
      const b02 = await get<{ lines: { code: string; amount: number | null; prior: number | null }[] }>('accounting/statements/income-statement?from=2019-01-01&to=2019-12-31');
      expect(line(b02.lines, '23').amount).toBe(3_000_000);
      expect(line(b02.lines, '22').amount).toBe(3_000_000);
    });

    it('khoản vay có từ trước: chỉ tính dư nợ và lãi, không ghi sổ lần nữa; quá hạn thì lên thông báo và dự báo dòng tiền', async () => {
      const before = await net('341');
      const old = (await post('accounting/loans', { ...terms, contractNo: 'CU', startDate: '2018-05-01', dueDate: '2019-04-30', limitAmount: 50_000_000, openingPrincipal: 36_500_000, openingDate: '2018-12-31' }).expect(201)).body as LoanView;
      expect(old).toMatchObject({ state: 'QUA_HAN', balance: 36_500_000 });
      expect(await net('341')).toBe(before);
      expect((await get<{ amount: number }>(`accounting/loans/${old.id}/interest?to=2019-01-10`)).amount).toBe(100_000);
      const alerts = await get<{ key: string; title: string }[]>('alerts');
      expect(alerts.find((a) => a.key === 'loan-late')?.title).toContain('236.500.000');
      const forecast = await get<{ items: { ref: string; amount: number; basis: string }[] }>('cash-forecast');
      expect(forecast.items.find((i) => i.ref === old.code)).toMatchObject({ amount: -36_500_000, basis: 'QUA_HAN' });
      await post(`accounting/loans/${old.id}/cancel`, { reason: 'khai nhầm' }).expect(200);
      expect((await refresh()).state).toBe('QUA_HAN');
    });

    it('trích lãi cuối tháng: Nợ 635 / Có 335, theo thứ tự tháng, lần trả lãi sau xoá số đã trích', async () => {
      const accrue = (period: string) => post('accounting/loans/accrue', { period });
      const undo = (period: string) => post('accounting/loans/accrue/undo', { period });
      const pay = (date: string, interest: number) => post(`accounting/loans/${loan.id}/payments`, { date, accountId: bank, interest });
      await qa.sale.post('/api/accounting/loans/accrue', { period: '2019-02' }).expect(403);
      expect((await accrue('2019-02').expect(200)).body).toEqual({ period: '2019-02', total: 1_534_247, count: 1 }); // 28 ngày × 200 triệu × 10%
      await accrue('2019-02').expect(400);
      expect((await accrue('2019-03').expect(200)).body.total).toBe(1_698_630);
      await accrue('2019-01').expect(400);
      expect([await net('335'), await net('635')]).toEqual([-3_232_877, 6_232_877]);
      expect(await refresh()).toMatchObject({ accruedUnpaid: 3_232_877, accruals: [{ period: '2019-02', from: '2019-01-31', to: '2019-02-28' }, { period: '2019-03' }] });
      await pay('2019-03-15', 1_000_000).expect(400); // chen vào khoảng đã trích

      await pay('2019-04-10', 3_780_822).expect(201); // 69 ngày
      expect([await net('335'), await net('635')]).toEqual([0, 6_780_822]);
      expect(await qa.net('635', '2019-04-01', '2019-04-30')).toBe(547_945); // tháng 4 chỉ chịu 10 ngày
      expect((await refresh()).accruedUnpaid).toBe(0);
      const b02 = await get<{ lines: { code: string; amount: number | null; prior: number | null }[] }>('accounting/statements/income-statement?from=2019-01-01&to=2019-12-31');
      expect([line(b02.lines, '22').amount, line(b02.lines, '23').amount]).toEqual([6_780_822, 6_780_822]);
      await undo('2019-03').expect(400); // đã trả phần này
      await post(`accounting/loans/entries/${loan.entries.at(-1)!.id}/cancel`, { reason: 'nhầm' }).expect(200);
      expect([await net('335'), await net('635')]).toEqual([-3_232_877, 6_232_877]);
      expect(await get('accounting/statements/financial-position?date=2019-03-31')).toMatchObject({ balanced: true, unmapped: [] });

      const entry = await qa.prisma.journalEntry.findFirstOrThrow({ where: { refType: 'LoanAccrual' } });
      await post(`accounting/journal/${entry.id}/reverse`, {}).expect(400);
      await undo('2019-02').expect(400);
      await undo('2019-03').expect(200);
      await undo('2019-02').expect(200);
      await undo('2019-02').expect(400);
      expect([await net('335'), await net('635')]).toEqual([0, 3_000_000]);
    });
  });

  describe('doanh thu nhận trước', () => {
    let d: DeferredView;
    const body = { name: 'Bảo trì 3 tháng', date: '2019-10-05', amount: 10_000_000, vatRate: 10, startPeriod: '2019-10', months: 3, invoiceSeries: '1C19TAA', invoiceNo: '77' };
    const create = (extra: object = {}) => post('accounting/deferred-revenues', { ...body, customerId, accountId: bank, ...extra });
    const recognize = (period: string) => post('accounting/deferred-revenues/recognize', { period });
    const item = async (id: string) => (await get<DeferredView[]>('accounting/deferred-revenues')).find((x) => x.id === id)!;

    it('thu tiền: 3387 còn đúng phần chưa thuế, thuế vào 3331 và bảng kê bán ra', async () => {
      await create({ startPeriod: '2019-09' }).expect(400);
      await create({ revenueAccount: '642' }).expect(400);
      d = (await create().expect(201)).body;
      expect(d).toMatchObject({ recognized: 0, remaining: 10_000_000, status: 'DANG_PHAN_BO' });
      expect(await net('3387')).toBe(-10_000_000);
      expect(await net('3331')).toBe(-1_000_000);
      const vat = await get<{ output: { vat: number }; reconciliation: { outputDifference: number } }>('accounting/vat/summary?from=2019-10-01&to=2019-10-31');
      expect(vat).toMatchObject({ output: { vat: 1_000_000 }, reconciliation: { outputDifference: 0 } });
      await post(`cash-vouchers/${await voucherId(d.voucherCode)}/cancel`).expect(400);
    });

    it('ghi nhận từng tháng, bỏ sót thì bù, không ghi hai lần', async () => {
      expect((await recognize('2019-10').expect(200)).body).toMatchObject({ total: 3_333_333, count: 1 });
      expect((await recognize('2019-10').expect(200)).body).toMatchObject({ total: 0, count: 0 });
      expect((await recognize('2019-12').expect(200)).body).toMatchObject({ total: 6_666_667 }); // bù tháng 11
      expect((await recognize('2019-11').expect(200)).body).toMatchObject({ total: 0 });
      expect(await net('3387')).toBe(0);
      expect(await net('511')).toBe(-10_000_000);
      expect((await item(d.id)).status).toBe('HET_PHAN_BO');
      const entry = await qa.prisma.journalEntry.findFirstOrThrow({ where: { refType: 'DeferredRecognition', refId: '2019-10' } });
      await post(`accounting/journal/${entry.id}/reverse`).expect(400);
    });

    it('huỷ ghi nhận: tháng sau trước, rồi ghi lại được', async () => {
      const undo = (period: string) => post('accounting/deferred-revenues/recognize/undo', { period });
      await undo('2019-10').expect(400);
      await undo('2019-12').expect(200);
      expect(await net('511')).toBe(-3_333_333);
      await post(`accounting/deferred-revenues/${d.id}/cancel`).expect(400); // còn tháng 10
      await recognize('2019-11').expect(200);
      expect((await item(d.id)).recognized).toBe(6_666_667);
      await undo('2019-11').expect(200);
    });

    it('kết thúc sớm: hoàn phần còn lại cả thuế, hoặc đưa vào doanh thu; huỷ kết thúc trả về như cũ', async () => {
      const end = (extra: object) => post(`accounting/deferred-revenues/${d.id}/end`, { date: '2019-11-20', reason: 'Khách dừng', ...extra });
      await end({ date: '2019-09-20' }).expect(400);
      const done = (await end({ refundAccountId: bank, invoiceNo: '80' }).expect(200)).body as DeferredView;
      expect(done.ended).toMatchObject({ amount: 6_666_667, vat: 666_667 });
      expect(await net('3387')).toBe(0);
      expect(await net('3331')).toBe(-333_333);
      const vat = await get<{ output: { vat: number }; reconciliation: { outputDifference: number } }>('accounting/vat/summary?from=2019-11-01&to=2019-11-30');
      expect(vat).toMatchObject({ output: { vat: -666_667 }, reconciliation: { outputDifference: 0 } });
      await post('accounting/deferred-revenues/recognize/undo', { period: '2019-10' }).expect(400);
      await post(`accounting/deferred-revenues/${d.id}/end/undo`).expect(200);
      expect([await net('3387'), await net('3331')]).toEqual([-6_666_667, -1_000_000]);

      await end({}).expect(200);
      expect([await net('3387'), await net('511')]).toEqual([0, -10_000_000]);
      expect((await item(d.id))).toMatchObject({ status: 'KET_THUC', remaining: 0 });
      expect((await recognize('2019-12').expect(200)).body.total).toBe(0);
      await post(`accounting/deferred-revenues/${d.id}/end/undo`).expect(200);
    });

    it('huỷ khoản chưa ghi nhận: phiếu thu, thuế và 3387 về như trước', async () => {
      const before = [await net('3387'), await net('3331'), await net('112')];
      const x = (await create({ invoiceNo: '78' }).expect(201)).body as DeferredView;
      await post(`accounting/deferred-revenues/${x.id}/cancel`, { reason: 'nhầm' }).expect(200);
      expect([await net('3387'), await net('3331'), await net('112')]).toEqual(before);
      await post(`accounting/deferred-revenues/${x.id}/cancel`).expect(400);
    });

    it('bảng cân đối vẫn cân, 3387 vào phải trả khác', async () => {
      const p = await get<{ lines: { code: string; amount: number; prior: number }[]; balanced: boolean; unmapped: string[] }>('accounting/statements/financial-position?date=2019-12-31');
      expect(p).toMatchObject({ balanced: true, unmapped: [] });
      expect(line(p.lines, '415').amount).toBe(6_666_667);
    });
  });
});
