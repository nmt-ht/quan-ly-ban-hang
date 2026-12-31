// Ngân sách, điều chuyển và kiểm kê công cụ dụng cụ, phân tích tài chính. Database riêng nt_qa_budget, năm 2019 (thông báo vượt chi: năm nay).
import { QaApp, openQaApp } from './qa-app.js';

interface BudgetView { year: number; month: number; rows: { accountCode: string; side: string; planned: boolean; plan: number[]; actual: number[] }[]; overspent: { accountCode: string; plan: number; actual: number }[] }

describe('Ngân sách, công cụ dụng cụ, chỉ số tài chính (e2e)', () => {
  let qa: QaApp;
  const post = (url: string, body: object = {}) => qa.manager.post(`/api/accounting/${url}`, body);
  const get = async <T>(url: string) => (await qa.manager.get(`/api/accounting/${url}`).expect(200)).body as T;
  const net = (code: string) => qa.net(code, '2019-01-01', '2019-12-31');
  const entry = (date: string, debit: string, credit: string, amount: number) => post('journal', { date, lines: [{ accountCode: debit, debit: amount, credit: 0 }, { accountCode: credit, debit: 0, credit: amount }] }).expect(201);
  const months = (...x: number[]) => Array.from({ length: 12 }, (_, i) => x[i] ?? 0);

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_budget');
    await post('settings', { ledgerStartDate: '2019-01-01' }).expect(201);
  }, 240_000);
  afterAll(() => qa?.close());

  describe('ngân sách', () => {
    const save = (year: number, lines: object[]) => qa.manager.put('/api/accounting/budget', { year, lines });

    it('kiểm tra khi lưu', async () => {
      await qa.sale.get('/api/accounting/budget?year=2019').expect(403);
      await save(2019, [{ accountCode: '642', months: [1, 2] }]).expect(400);
      await save(2019, [{ accountCode: '642', months: months(-1) }]).expect(400);
      await save(2019, [{ accountCode: '111', months: months(1) }]).expect(400);
      await save(2019, [{ accountCode: '642', months: months(1) }, { accountCode: '642', months: months(1) }]).expect(400);
      await save(2019, [{ accountCode: '521', months: months(1) }, { accountCode: '5211', months: months(1) }]).expect(400);
    });

    it('so với sổ cái theo tháng, khoản chi ngoài dự toán vẫn hiện, lưu lại là thay toàn bộ', async () => {
      await entry('2019-01-15', '642', '111', 900_000);
      await entry('2019-02-15', '642', '111', 1_300_000);
      await entry('2019-02-16', '111', '511', 5_000_000);
      await entry('2019-02-17', '811', '111', 200_000);
      const b = (await save(2019, [{ accountCode: '642', months: months(1_000_000, 1_000_000) }, { accountCode: '511', months: months(0, 4_000_000) }]).expect(200)).body as BudgetView;
      expect(b.month).toBe(12);
      expect(b.rows.map((r) => [r.accountCode, r.side, r.planned, r.plan[1], r.actual[0], r.actual[1]])).toEqual([
        ['511', 'THU', true, 4_000_000, 0, 5_000_000], ['642', 'CHI', true, 1_000_000, 900_000, 1_300_000], ['811', 'CHI', false, 0, 0, 200_000],
      ]);
      expect(b.overspent).toEqual([{ accountCode: '642', name: expect.any(String), plan: 2_000_000, actual: 2_200_000 }]);
      const again = (await save(2019, [{ accountCode: '642', months: months(3_000_000) }]).expect(200)).body as BudgetView;
      expect(again.rows.find((r) => r.accountCode === '511')).toMatchObject({ planned: false });
      expect(again.overspent).toEqual([]);
    });

    it('năm nay vượt chi thì lên thông báo', async () => {
      const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
      await save(Number(today.slice(0, 4)), [{ accountCode: '642', months: Array.from({ length: 12 }, () => 1000) }]).expect(200);
      const alert = async () => ((await qa.manager.get('/api/alerts').expect(200)).body as { key: string; to: string }[]).find((a) => a.key === 'budget');
      expect(await alert()).toBeUndefined();
      await entry(today, '642', '111', 50_000);
      expect(await alert()).toMatchObject({ to: '/ke-toan/ngan-sach' });
    });
  });

  describe('công cụ dụng cụ', () => {
    let tool = '', transfer = '';
    const move = (body: object) => post('tool-transfers', { assetId: tool, date: '2019-05-10', toDepartment: 'Cửa hàng', toAccount: '641', ...body });

    it('điều chuyển: đổi bộ phận và TK chi phí, tháng đã phân bổ thì không đổi TK', async () => {
      tool = (await post('prepaid', { name: 'E2E Máy khoan', cost: 12_000_000, startDate: '2019-04-01', allocationMonths: 12, expenseAccount: '642', fundingAccount: '111', department: 'Kho', quantity: 3 }).expect(201)).body.id;
      const [b641, b642] = [await net('641'), await net('642')];
      await post('prepaid/allocate', { period: '2019-04' }).expect(200);
      await move({ date: '2019-04-20' }).expect(400);
      await move({ date: '2019-03-20' }).expect(400);
      transfer = (await move({}).expect(201)).body.id;
      await move({ toDepartment: 'Cửa hàng', date: '2019-05-11' }).expect(400); // không có gì thay đổi
      expect((await get<{ id: string; department: string; expenseAccount: string; quantity: number }[]>('prepaid')).find((i) => i.id === tool)).toMatchObject({ department: 'Cửa hàng', expenseAccount: '641', quantity: 3 });
      await post('prepaid/allocate', { period: '2019-05' }).expect(200);
      expect([await net('641') - b641, await net('642') - b642]).toEqual([1_000_000, 1_000_000]);
      await post(`tool-transfers/${transfer}/cancel`).expect(400); // tháng 5 đã phân bổ theo TK mới
    });

    it('phân bổ lại một tháng cũ thì vào TK của bộ phận lúc đó', async () => {
      await post('prepaid/allocate/undo', { period: '2019-05' }).expect(200);
      await post('prepaid/allocate/undo', { period: '2019-04' }).expect(200);
      const before = await net('642');
      await post('prepaid/allocate', { period: '2019-04' }).expect(200);
      expect(await net('642') - before).toBe(1_000_000);
      await post('prepaid/allocate', { period: '2019-05' }).expect(200);
    });

    it('kiểm kê: số trên sổ tại ngày kiểm kê, số đếm được, công cụ thừa; không ghi sổ', async () => {
      const book = await get<{ assetId: string; department: string; quantity: number; accumulated: number; remaining: number }[]>('tool-counts/book?date=2019-05-09');
      expect(book.find((b) => b.assetId === tool)).toMatchObject({ department: 'Kho', quantity: 3, accumulated: 1_000_000, remaining: 11_000_000 });
      const lines = book.map((b) => ({ assetId: b.assetId, condition: 'TOT', actualQuantity: b.assetId === tool ? 2 : b.quantity }));
      const entries = await qa.prisma.journalEntry.count();
      await post('tool-counts', { date: '2019-05-09', lines: [] }).expect(400);
      await post('tool-counts', { date: '2019-05-09', lines: lines.map((l) => ({ ...l, condition: 'MAT' })) }).expect(400);
      await post('tool-counts', { date: '2019-05-09', lines: lines.map((l) => ({ ...l, actualQuantity: -1 })) }).expect(400);
      const c = (await post('tool-counts', { date: '2019-05-09', members: 'An, Bình', lines, extras: [{ name: 'Thang nhôm', actualQuantity: 2 }] }).expect(201)).body;
      expect(c.code).toMatch(/^KCC/);
      expect(c.lines.find((l: { assetId: string }) => l.assetId === tool)).toMatchObject({ quantity: 3, actualQuantity: 2 });
      expect(c.lines.at(-1)).toMatchObject({ name: 'Thang nhôm', actualQuantity: 2, assetId: null });
      expect(await qa.prisma.journalEntry.count()).toBe(entries);
      await post(`tool-counts/${c.id}/cancel`, { reason: 'đếm lại' }).expect(200);
      await post(`tool-counts/${c.id}/cancel`).expect(400);
    });

    it('ghi giảm một phần: giá trị của phần đó vào chi phí, phần còn lại phân bổ tiếp, huỷ thì trở lại như cũ', async () => {
      const view = async () => (await get<{ id: string; cost: number; allocated: number; quantity: number; status: string; writeOffs: object[] }[]>('prepaid')).find((i) => i.id === tool)!;
      const off = (body: object) => post(`prepaid/${tool}/write-off`, { date: '2019-06-05', reason: 'Hỏng', ...body });
      const before = await net('641');
      await off({ quantity: 0 }).expect(400);
      await off({ quantity: 4 }).expect(400);
      await off({ quantity: 1 }).expect(200);
      expect(await view()).toMatchObject({ cost: 8_000_000, allocated: 1_333_333, quantity: 2, status: 'DANG_PHAN_BO', writeOffs: [{ quantity: 1, amount: 3_333_333 }] });
      expect(await net('641') - before).toBe(3_333_333);
      const book = (date: string) => get<{ assetId: string }[]>(`tool-counts/book?date=${date}`).then((b) => b.find((x) => x.assetId === tool));
      expect(await book('2019-06-04')).toMatchObject({ quantity: 3, cost: 12_000_000, accumulated: 2_000_000 });
      expect(await book('2019-06-05')).toMatchObject({ quantity: 2, cost: 8_000_000, accumulated: 1_333_333 });
      const places = (await get<{ books: { department: string; rows: { kind: string; code: string; quantity: number; amount: number }[] }[] }>('asset-book/places?year=2019')).books;
      const at = (d: string) => places.find((b) => b.department === d)!.rows.map((r) => [r.kind, r.quantity, r.amount]);
      expect(at('Kho')).toEqual([['in', 3, 12_000_000], ['out', 3, 12_000_000]]);
      expect(at('Cửa hàng')).toEqual([['in', 3, 12_000_000], ['out', 1, 4_000_000]]);
      await post('prepaid/allocate/undo', { period: '2019-05' }).expect(400); // số ghi giảm tính theo tháng này
      await post('prepaid/allocate', { period: '2019-06' }).expect(200);
      expect(await net('641') - before).toBe(4_000_000);
      await post('prepaid/allocate/undo', { period: '2019-06' }).expect(200);

      await off({ date: '2019-06-06' }).expect(200); // ghi giảm nốt
      expect(await view()).toMatchObject({ status: 'DA_GIAM', quantity: 2 });
      expect(await net('641') - before).toBe(10_000_000);
      await post(`prepaid/${tool}/write-off/undo`).expect(200); // lần gần nhất trước
      expect(await view()).toMatchObject({ status: 'DANG_PHAN_BO', cost: 8_000_000, quantity: 2 });
      await post(`prepaid/${tool}/write-off/undo`).expect(200);
      expect(await view()).toMatchObject({ cost: 12_000_000, allocated: 2_000_000, quantity: 3, writeOffs: [] });
      expect(await net('641')).toBe(before);
      await post(`prepaid/${tool}/write-off/undo`).expect(400);
    });
  });

  it('phân tích tài chính: số lấy từ báo cáo, kèm cùng kỳ năm trước', async () => {
    await qa.manager.get('/api/accounting/financial-ratios').expect(400);
    const r = await get<{ from: string; priorDate: string; balanced: boolean; figures: { label: string; value: number; prior: number }[]; ratios: { key: string; value: number | null; prior: number | null }[] }>('financial-ratios?date=2019-12-31');
    expect(r).toMatchObject({ from: '2019-01-01', priorDate: '2018-12-31', balanced: true });
    expect(r.figures.find((f) => f.label === 'Doanh thu thuần')).toMatchObject({ value: 5_000_000, prior: 0 });
    expect(r.ratios).toHaveLength(15);
    expect(r.ratios.find((x) => x.key === 'gross')).toMatchObject({ value: 100, prior: null });
  });
});
