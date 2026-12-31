// Kê khai bảo hiểm (D02-LT): gợi ý từ bảng lương, lập và xoá lần báo, đối chiếu số phải đóng. Database riêng nt_qa_insurance, năm 2019.
import { QaApp, openQaApp } from './qa-app.js';

describe('Kê khai bảo hiểm (e2e)', () => {
  let qa: QaApp;
  const id: Record<string, string> = {};
  const url = (u: string) => `/api/accounting/${u}`;
  const post = (u: string, body: object = {}) => qa.manager.post(url(u), body);
  const month = async (p: string) => (await qa.manager.get(url(`insurance/months/${p}`)).expect(200)).body;
  const declare = (body: object) => post('insurance/declarations', body);
  const run = (period: string) => post('payroll/run', { period }).expect(201);
  /** Bảng công một người nghỉ cả tháng, ký hiệu `mark`. */
  const away = async (period: string, employeeId: string, mark: string) => {
    const s = (await qa.manager.get(url(`timesheets/${period}`)).expect(200)).body;
    const lines = s.lines.map((l: any) => ({ employeeId: l.employeeId, marks: l.employeeId === employeeId ? l.marks.map((m: string) => (m === 'X' ? mark : m)) : l.marks }));
    await post(`timesheets/${period}`, { standardDays: s.standardDays, lines }).expect(201);
  };
  const kinds = (m: any) => m.suggestions.map((s: any) => [s.name, s.kind, s.salary, s.fromMonth]);

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_insurance');
    const add = async (key: string, body: object) => { id[key] = (await post('employees', { center: 'QUAN_LY', ...body }).expect(201)).body.id; };
    await add('an', { name: 'An', baseSalary: 10_000_000, socialNo: '0123456789', birthDate: '1990-02-03', jobTitle: 'Kế toán', laborContract: 'KHONG_THOI_HAN', contractDate: '2018-01-01' });
    await add('binh', { name: 'Bình', baseSalary: 8_000_000 });
    await add('chi', { name: 'Chi', baseSalary: 5_000_000, taxMode: 'KHAU_TRU' });
    await run('2019-01');
  }, 240_000);
  afterAll(() => qa?.close());

  it('hồ sơ bảo hiểm của nhân viên: kiểm tra, sửa, xoá trắng', async () => {
    await post('employees', { name: 'X', center: 'QUAN_LY', baseSalary: 1, birthDate: '1990-02-31' }).expect(400);
    const patch = async (body: object) => (await qa.manager.patch(url(`employees/${id.binh}`), body).expect(200)).body;
    expect(await patch({ clinic: 'BV Quận 1', birthDate: '1995-05-05' })).toMatchObject({ clinic: 'BV Quận 1', birthDate: '1995-05-05' });
    const e = await patch({ clinic: '', name: 'Bình' });
    expect(e.clinic).toBeNull();
    expect(e.birthDate).toBe('1995-05-05');
  });

  it('chưa báo ai: mọi người có hợp đồng là tăng mới; người thời vụ không có', async () => {
    await qa.sale.get(url('insurance/months/2019-01')).expect(403);
    await qa.manager.get(url('insurance/months/2019-13')).expect(400);
    const m = await month('2019-01');
    expect(m).toMatchObject({ started: false, hasRun: true, participants: [], declared: { people: 0 }, payroll: { people: 2, fund: 18_000_000 } });
    expect(kinds(m)).toEqual([['An', 'TANG_MOI', 10_000_000, '2019-01'], ['Bình', 'TANG_MOI', 8_000_000, '2019-01']]);
    expect(m.suggestions[0].missing).toEqual([]);
    expect(m.suggestions[1].missing).toContain('mã số BHXH');
  });

  it('ghi nhận người đã tham gia từ trước, rồi khớp với bảng lương', async () => {
    const lines = [{ employeeId: id.an, kind: 'TANG_MOI', salary: 10_000_000, fromMonth: '2019-01' }];
    await declare({ period: '2019-01', isOpening: true, lines: [{ ...lines[0], kind: 'TANG_LAI' }] }).expect(400);
    await declare({ period: '2019-01', lines: [...lines, ...lines] }).expect(400);
    await declare({ period: '2019-01', lines: [{ ...lines[0], fromMonth: '2019-02' }] }).expect(400);
    await declare({ period: '2019-01', isOpening: true, lines }).expect(201);
    expect((await declare({ period: '2019-01', lines }).expect(400)).body.message).toContain('đang tham gia');
    expect(kinds(await month('2019-01'))).toEqual([['Bình', 'TANG_MOI', 8_000_000, '2019-01']]);
  });

  it('đổi lương và quên báo: gợi ý từ tháng đầu tiên lệch; hai người báo cùng lúc chỉ một lần được', async () => {
    await qa.manager.patch(url(`employees/${id.an}`), { baseSalary: 12_000_000 }).expect(200);
    await run('2019-02');
    const m = await month('2019-03'); // chưa chốt lương tháng 3: tính thử
    expect(m.hasRun).toBe(false);
    expect(kinds(m)).toEqual([['An', 'DIEU_CHINH_LUONG', 12_000_000, '2019-02'], ['Bình', 'TANG_MOI', 8_000_000, '2019-01']]);
    const body = { period: '2019-03', lines: m.suggestions.map((s: any) => ({ employeeId: s.employeeId, kind: s.kind, salary: s.salary, fromMonth: s.fromMonth })) };
    const codes = (await Promise.all([declare(body), declare(body)])).map((r) => r.status).sort((a, b) => a - b);
    expect(codes).toEqual([201, 400]);
    const after = await month('2019-03');
    expect(after.suggestions).toEqual([]);
    expect(after.participants.map((p: any) => [p.name, p.salary, p.since])).toEqual([['An', 12_000_000, '2019-02'], ['Bình', 8_000_000, '2019-01']]);
    expect(after.declared).toEqual(after.payroll);
    expect(after.declared.bhxh).toBe(20_000_000 * 0.255);
    expect((await month('2019-01')).participants.map((p: any) => p.salary)).toEqual([10_000_000, 8_000_000]);
  });

  it('nghỉ ốm cả tháng rồi đi làm lại; nghỉ việc', async () => {
    await away('2019-03', id.binh, 'O');
    await run('2019-03').catch(() => undefined);
    const m = await month('2019-03');
    expect(kinds(m)).toEqual([['Bình', 'GIAM_OM_DAU', 8_000_000, '2019-03']]);
    await declare({ period: '2019-03', no: 'HS-01', lines: [{ employeeId: id.binh, kind: 'GIAM_THAI_SAN', salary: 1, fromMonth: '2019-03', toMonth: '2019-08', note: 'Sinh con' }] }).expect(201);
    expect(kinds(await month('2019-04'))).toEqual([['Bình', 'TANG_LAI', 8_000_000, '2019-04']]);
    await qa.manager.patch(url(`employees/${id.an}`), { isActive: false }).expect(200);
    expect(kinds(await month('2019-04'))[0]).toEqual(['An', 'GIAM_NGHI_VIEC', 12_000_000, '2019-04']);
  });

  it('danh sách lần báo, xoá đúng thứ tự', async () => {
    const list = (await qa.manager.get(url('insurance/declarations')).expect(200)).body;
    const last = list.find((d: any) => d.no === 'HS-01');
    expect(last.lines[0]).toMatchObject({ name: 'Bình', kind: 'GIAM_THAI_SAN', salary: 8_000_000, previousSalary: 8_000_000, toMonth: '2019-08', birthDate: '1995-05-05' });
    const earlier = list.find((d: any) => d.lines.some((l: any) => l.kind === 'DIEU_CHINH_LUONG'));
    expect((await qa.manager.del(url(`insurance/declarations/${earlier.id}`)).expect(400)).body.message).toContain('Bình');
    await qa.manager.del(url(`insurance/declarations/${last.id}`)).expect(200);
    await qa.manager.del(url(`insurance/declarations/${last.id}`)).expect(404);
    expect(kinds(await month('2019-03'))).toEqual([['Bình', 'GIAM_OM_DAU', 8_000_000, '2019-03']]);
  });

  it('thông tin đơn vị; bảng lương cũ chưa ghi mức đóng thì suy từ BHXH đã trừ', async () => {
    expect((await qa.manager.put(url('insurance/unit'), { code: 'YN0001', office: 'BHXH cơ sở' }).expect(200)).body).toMatchObject({ code: 'YN0001' });
    await qa.manager.put(url('insurance/unit'), { code: 'YN0002' }).expect(200);
    expect((await month('2019-01')).unit).toMatchObject({ code: 'YN0002', office: null });
    await qa.prisma.payrollLine.updateMany({ data: { insuranceBase: null } });
    expect((await month('2019-01')).payroll).toMatchObject({ people: 2, fund: 18_000_000 });
  });
});
