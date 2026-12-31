// Chấm công, lương khoán, chốt lương, chi lương, nộp bảo hiểm và thuế TNCN. Database riêng nt_qa_payroll, tháng 3/2019 (26 ngày công thứ 2 đến thứ 7).
import { QaApp, openQaApp } from './qa-app.js';

describe('Lương nâng cao (e2e)', () => {
  let qa: QaApp;
  let accountId = '';
  const id: Record<string, string> = {};
  const P = '2019-03';
  const net = (code: string) => qa.net(code, '2019-01-01', '2019-12-31');
  const post = (url: string, body: object = {}) => qa.manager.post(`/api/accounting/${url}`, body);
  const get = (url: string) => qa.manager.get(`/api/accounting/${url}`);
  const sheet = async (period = P) => (await get(`timesheets/${period}`).expect(200)).body as { saved: boolean; locked: boolean; standardDays: number; lines: { employeeId: string; isNew: boolean; marks: string[] }[] };

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_payroll');
    await post('settings', { ledgerStartDate: '2019-01-01' }).expect(201);
    accountId = (await qa.manager.post('/api/cash-accounts', { name: 'E2E Quỹ lương', type: 'TIEN_MAT', openingBalance: 100_000_000 }).expect(201)).body.id;
    const add = async (key: string, body: object) => { id[key] = (await post('employees', body).expect(201)).body.id; };
    await add('office', { name: 'An văn phòng', center: 'QUAN_LY', baseSalary: 26_000_000, allowance: 2_600_000, bankName: 'VCB', bankAccount: '0011' });
    await add('piece', { name: 'Bình khoán', center: 'SAN_XUAT', baseSalary: 0, payType: 'KHOAN' });
    await add('casual', { name: 'Chi thời vụ', center: 'BAN_HANG', baseSalary: 3_000_000, taxMode: 'KHAU_TRU', taxCode: '8001' });
  }, 240_000);
  afterAll(() => qa?.close());

  it('chấm công: bảng gợi ý, kiểm tra ký hiệu, lưu, xoá', async () => {
    const s = await sheet();
    expect(s).toMatchObject({ saved: false, locked: false, standardDays: 26 });
    expect(s.lines).toHaveLength(3);
    expect(s.lines[0].marks).toHaveLength(31);
    expect(s.lines[0].marks.filter((m) => m === 'X')).toHaveLength(26);
    await qa.sale.get('/api/accounting/timesheets/2019-03').expect(403);
    await get('timesheets/2019-13').expect(400);
    // An: nghỉ không lương 2 ngày (1, 2/3), phép 1 ngày (4/3), làm thêm 4 giờ. Bình không có ngày phép.
    const marks = s.lines[0].marks.map((m, i) => (i < 2 ? 'K' : i === 3 ? 'P' : m));
    const line = { employeeId: id.office, marks, otWeekday: 4 };
    await post(`timesheets/${P}`, { standardDays: 26, lines: [{ ...line, marks: marks.slice(1) }] }).expect(400);
    await post(`timesheets/${P}`, { standardDays: 26, lines: [{ ...line, marks: marks.map(() => 'Z') }] }).expect(400);
    await post(`timesheets/${P}`, { standardDays: 26, lines: [line, line] }).expect(400);
    await post(`timesheets/${P}`, { standardDays: 0, lines: [line] }).expect(400);
    await post(`timesheets/${P}`, { standardDays: 26, lines: [line] }).expect(201);
    await qa.manager.del(`/api/accounting/timesheets/${P}`).expect(200);
    await qa.manager.del(`/api/accounting/timesheets/${P}`).expect(404);
    const saved = (await post(`timesheets/${P}`, { standardDays: 26, lines: [line, { employeeId: id.piece, marks: s.lines[1].marks }] }).expect(201)).body;
    expect(saved).toMatchObject({ saved: true });
    expect(saved.lines.map((l: { isNew: boolean }) => l.isNew)).toEqual([false, false, true]);
  });

  it('lương khoán theo sản lượng', async () => {
    const body = { employeeId: id.piece, date: '2019-03-10', description: 'May áo', quantity: 100, unitPrice: 50_000 };
    await post('piecework', { ...body, quantity: 0 }).expect(400);
    await post('piecework', { ...body, productionOrderId: 'khong-co' }).expect(400);
    const extra = (await post('piecework', body).expect(201)).body;
    expect(extra.amount).toBe(5_000_000);
    await post('piecework', { ...body, date: '2019-04-01' }).expect(201); // tháng khác, không vào kỳ 3
    await qa.manager.del(`/api/accounting/piecework/${extra.id}`).expect(200);
    await post('piecework', body).expect(201);
    expect((await get(`piecework?period=${P}`).expect(200)).body.rows).toHaveLength(1);
  });

  it('chốt lương theo công, khoán, thời vụ; bút toán cân với bảng', async () => {
    const pv = (await post('payroll/preview', { period: P }).expect(200)).body;
    expect(pv.rows[0]).toMatchObject({ paidDays: 24, timePay: 24_000_000, allowance: 2_400_000, overtime: 750_000, gross: 27_150_000, taxable: 8_170_000, pit: 408_500, net: 24_011_500, missingTimesheet: false });
    expect(pv.rows[1]).toMatchObject({ piecework: 5_000_000, timePay: 0, net: 5_000_000 });
    expect(pv.rows[2]).toMatchObject({ gross: 3_000_000, pit: 300_000, net: 2_700_000, missingTimesheet: true });
    await post('payroll/run', { period: P, adjustments: [{ employeeId: id.casual, amount: -5_000_000 }] }).expect(400); // thực lĩnh âm
    await post('payroll/run', { period: P }).expect(201);
    expect(await net('334')).toBe(-31_711_500);
    expect([await net('3383'), await net('3384'), await net('3385'), await net('3382'), await net('3335')]).toEqual([-6_630_000, -1_170_000, -520_000, -520_000, -708_500]);
    expect((await sheet()).locked).toBe(true);
    await qa.manager.del(`/api/accounting/timesheets/${P}`).expect(400);
    await post('piecework', { employeeId: id.piece, date: '2019-03-11', description: 'x', quantity: 1, unitPrice: 1 }).expect(400);
  });

  it('chi lương từng người, không vượt phần còn lại; đã chi thì không huỷ được bảng lương', async () => {
    const pay = { kind: 'LUONG', period: P, date: '2019-04-05', accountId, lines: [{ employeeId: id.office, amount: 20_000_000 }, { employeeId: id.piece, amount: 5_000_000 }] };
    await qa.sale.post('/api/accounting/payroll-payments', pay).expect(403);
    await post('payroll-payments', { ...pay, period: '2019-02' }).expect(400);
    await post('payroll-payments', { ...pay, date: '2019-02-28' }).expect(400);
    await post('payroll-payments', { ...pay, lines: [{ employeeId: id.piece, amount: 5_000_001 }] }).expect(400);
    const p = (await post('payroll-payments', pay).expect(201)).body;
    expect(p).toMatchObject({ amount: 25_000_000 });
    await post('payroll-payments', { ...pay, lines: [{ employeeId: id.piece, amount: 1 }] }).expect(400);
    const row = async () => (await get(`payroll/runs/${P}`).expect(200)).body.rows[0];
    expect(await row()).toMatchObject({ paid: 20_000_000, bankAccount: '0011' });
    expect((await get('payroll/runs').expect(200)).body[0]).toMatchObject({ paid: 25_000_000, net: 31_711_500 });
    expect([await net('334'), await net('111')]).toEqual([-6_711_500, -25_000_000]);
    await post(`payroll/runs/${P}/cancel`).expect(400);
    const voucher = await qa.prisma.cashVoucher.findUniqueOrThrow({ where: { code: p.voucherCode } });
    await qa.manager.post(`/api/cash-vouchers/${voucher.id}/cancel`).expect(400);
    await post(`payroll-payments/${p.id}/cancel`, { reason: 'E2E' }).expect(200);
    await post(`payroll-payments/${p.id}/cancel`).expect(400);
    expect([await net('334'), await net('111')]).toEqual([-31_711_500, 0]);
    expect((await row()).paid).toBe(0);
    await post('payroll-payments', pay).expect(201);
  });

  it('nộp bảo hiểm tách đúng tài khoản, nộp thuế TNCN; số còn phải nộp giảm theo', async () => {
    const due = async () => (await get('payroll-payments').expect(200)).body.due;
    expect(await due()).toEqual({ bhxh: 6_630_000, bhyt: 1_170_000, bhtn: 520_000, kpcd: 520_000, pit: 708_500 });
    await post('payroll-payments', { kind: 'BAO_HIEM', date: '2019-04-10', accountId }).expect(400);
    const ins = (await post('payroll-payments', { kind: 'BAO_HIEM', date: '2019-04-10', accountId, bhxh: 6_630_000, bhyt: 1_170_000, bhtn: 520_000, kpcd: 500_000 }).expect(201)).body;
    expect([await net('3383'), await net('3384'), await net('3385'), await net('3382')]).toEqual([0, 0, 0, -20_000]);
    const tax = (await post('payroll-payments', { kind: 'THUE_TNCN', date: '2019-04-20', accountId, amount: 708_500 }).expect(201)).body;
    expect(await net('3335')).toBe(0);
    expect(await due()).toEqual({ bhxh: 0, bhyt: 0, bhtn: 0, kpcd: 20_000, pit: 0 });
    const split = await qa.prisma.journalEntry.findFirstOrThrow({ where: { refType: 'PayrollPayment', refId: ins.id } });
    await post(`journal/${split.id}/reverse`).expect(400);
    await qa.manager.post('/api/cash-vouchers', { kind: 'CHI', date: '2019-04-21', category: 'Nộp thuế TNCN', partnerType: 'KHAC', accountId, amount: 1 }).expect(400);
    await post(`payroll-payments/${ins.id}/cancel`).expect(200);
    await post(`payroll-payments/${tax.id}/cancel`).expect(200);
    expect([await net('3383'), await net('3382'), await net('3335')]).toEqual([-6_630_000, -520_000, -708_500]);
  });

  it('tham số lương theo kỳ hiệu lực: bộ mới chỉ áp dụng từ kỳ của nó, xoá thì về bộ trước', async () => {
    const s = (await get('payroll/settings').expect(200)).body;
    await get('payroll/settings?period=2019-13').expect(400);
    const saved = (await post('payroll/settings', { ...s, effectiveFrom: '2019-05', bhxhEmployee: 10 }).expect(200)).body;
    expect(saved).toMatchObject({ effectiveFrom: '2019-05', bhxhEmployee: 10, hoursPerDay: s.hoursPerDay });
    const ee = async (period: string) => (await post('payroll/preview', { period }).expect(200)).body.rows.find((r: { employeeId: string }) => r.employeeId === id.office).bhxhEe;
    expect([await ee('2019-04'), await ee('2019-05'), await ee('2019-06')]).toEqual([2_080_000, 2_600_000, 2_600_000]);
    expect((await get('payroll/settings/versions').expect(200)).body).toEqual([{ effectiveFrom: '2019-05', first: false, runs: 0 }, { effectiveFrom: s.effectiveFrom, first: true, runs: 1 }]);
    await qa.manager.del(`/api/accounting/payroll/settings/${s.effectiveFrom}`).expect(400);
    await qa.manager.del('/api/accounting/payroll/settings/2019-05').expect(200);
    await qa.manager.del('/api/accounting/payroll/settings/2019-05').expect(404);
    expect(await ee('2019-05')).toBe(2_080_000);
  });

  it('số liệu tờ khai thuế TNCN', async () => {
    await get('payroll/pit?from=2019-04&to=2019-01').expect(400);
    const r = (await get('payroll/pit?from=2019-01&to=2019-03').expect(200)).body;
    expect(r.periods).toEqual([P]);
    expect(r.total).toEqual({ people: 3, income: 34_400_000, taxExempt: 750_000, pit: 708_500, withheldPeople: 2, withheldIncome: 29_400_000, withheldTaxable: 11_170_000 });
    expect(r.contract).toMatchObject({ people: 2, pit: 408_500 });
    expect(r.casual).toMatchObject({ people: 1, income: 3_000_000, pit: 300_000 });
    expect(r.rows[2]).toMatchObject({ taxCode: '8001', months: 1 });
  });

  it('người phụ thuộc: kê danh sách thì bảng lương đếm theo tháng, một người không giảm trừ ở hai nơi', async () => {
    const child = { name: 'Con An', birthDate: '2015-02-01', taxCode: '079215000001', relation: 'CON', fromMonth: '2019-05', toMonth: '2019-06' };
    const put = (key: string, dependentList: object[]) => qa.manager.patch(`/api/accounting/employees/${id[key]}`, { dependentList });
    await put('office', [{ ...child, taxCode: '123' }]).expect(400);
    await put('office', [{ ...child, birthDate: '2015-02-30' }]).expect(400);
    await put('office', [{ ...child, toMonth: '2019-04' }]).expect(400);
    await put('office', [child, { ...child, fromMonth: '2019-06', toMonth: null }]).expect(400);
    expect((await put('office', [child]).expect(200)).body.dependentList).toEqual([child]);
    await put('piece', [{ ...child, fromMonth: '2019-06', toMonth: null }]).expect(409);
    await put('piece', [{ ...child, fromMonth: '2019-07', toMonth: null }]).expect(200);
    await put('piece', []).expect(200);
    await qa.manager.patch(`/api/accounting/employees/${id.office}`, { note: 'x' }).expect(200); // không gửi danh sách thì giữ nguyên
    const deduction = async (period: string) => (await post('payroll/preview', { period }).expect(200)).body.rows[0].deduction;
    expect([await deduction('2019-04'), await deduction('2019-05'), await deduction('2019-07')]).toEqual([15_500_000, 21_700_000, 15_500_000]);
  });

  it('quyết toán năm: uỷ quyền thì giảm trừ đủ 12 tháng và ra số thừa, không uỷ quyền chỉ liệt kê', async () => {
    await qa.sale.get('/api/accounting/payroll/pit-year/2019').expect(403);
    const y = (await get('payroll/pit-year/2019').expect(200)).body;
    expect(y).toMatchObject({ people: 3 });
    expect(y.missingPeriods).toHaveLength(11);
    expect(y.contract[0]).toMatchObject({ income: 26_400_000, withheld: 408_500, authorized: false, taxable: 8_170_000, due: 0, overpaid: 0 });
    expect(y.casual).toEqual([expect.objectContaining({ income: 3_000_000, withheld: 300_000 })]);
    await post('payroll/pit-year/2019/authorizations', { employeeIds: ['khong-co'], authorized: true }).expect(404);
    const a = (await post('payroll/pit-year/2019/authorizations', { employeeIds: [id.office], authorized: true }).expect(200)).body;
    expect(a.contract[0]).toMatchObject({ authorized: true, deduction: 12 * 15_500_000 + 2 * 6_200_000, taxable: 0, due: 0, overpaid: 408_500, missingDependents: false });
    expect(a.contract[0].dependents).toEqual([expect.objectContaining({ taxCode: '079215000001', months: 2, from: '2019-05', to: '2019-06' })]);
    const off = (await post('payroll/pit-year/2019/authorizations', { employeeIds: [id.office], authorized: false }).expect(200)).body;
    expect(off.contract[0].authorized).toBe(false);
    expect((await get('payroll/pit-year/2018').expect(200)).body.contract).toEqual([]);
  });
});
