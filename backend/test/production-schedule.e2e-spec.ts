// Lịch sản xuất: năng lực tổ, ngày dự kiến xong của lệnh, làm gấp, hẹn ngày cho đơn mới.
import { isoDay } from '../src/modules/reports/report.rules.js';
import { openQaApp, type QaApp } from './qa-app.js';

const today = isoDay();

describe('Lịch sản xuất (e2e)', () => {
  let qa: QaApp;
  let shop: Awaited<ReturnType<QaApp['as']>>;
  let productId = '', a = '', b = '';
  const get = async (u: string) => (await qa.manager.get(`/api/${u}`).expect(200)).body;
  const everyDay = [1, 2, 3, 4, 5, 6, 7];
  const cap = (body: object) => qa.manager.put('/api/production-capacity', { teams: [], workdays: everyDay, holidays: [], ...body });
  const newOrder = async (quantity: number, neededByDate?: string) => {
    const o = (await qa.manager.post('/api/sales-orders', {
      customerId: 'kh-01', tagIds: [], orderDate: today, neededByDate, discountAmount: 0, salesRep: 'quan.ly@ninhtrang.local', lines: [{ productId, unit: 'Cái', quantity, unitPrice: 500_000 }],
    }).expect(201)).body;
    return (await qa.manager.post(`/api/sales-orders/${o.id}/production-orders`).expect(201)).body.created[0].id as string;
  };
  const plus = (n: number) => new Date(Date.parse(today) + n * 86_400_000).toISOString().slice(0, 10);
  const mine = async (id: string) => (await get('production-schedule')).orders.find((x: any) => x.id === id);

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_schedule');
    shop = await qa.as('xuong@ninhtrang.local');
    // Lệnh mẫu của seed không chiếm chỗ trong lịch.
    await qa.prisma.productionOrder.updateMany({ data: { status: 'HUY' } });
    productId = (await qa.manager.post('/api/products', { name: 'E2E Bàn', type: 'THANH_PHAM', baseUnit: 'Cái', retailPrice: 500_000 }).expect(201)).body.id;
    await qa.manager.put(`/api/production-routings/${productId}`, { steps: [{ name: 'Cắt', team: 'Tổ cắt', days: 1, minutes: 48 }, { name: 'Ráp', team: 'Tổ ráp', days: 2, minutes: 96 }] }).expect(200);
  }, 240_000);
  afterAll(() => qa?.close());

  it('chưa khai năng lực: nhắc tổ còn thiếu, tạm tính theo số ngày', async () => {
    a = await newOrder(10, plus(10));
    expect((await get('production-capacity')).missing).toEqual(['Tổ cắt', 'Tổ ráp']);
    const x = await mine(a);
    expect(x.gaps).toEqual(['Tổ cắt chưa khai số người', 'Tổ ráp chưa khai số người']);
    expect(x.finish).not.toBeNull();
  });

  it('khai năng lực: chỉ người có quyền định mức; chặn tổ trùng, ngày sai, tuần không có ngày làm', async () => {
    await shop.put('/api/production-capacity', { teams: [], workdays: everyDay, holidays: [] }).expect(403);
    await cap({ workdays: [] }).expect(400);
    await cap({ teams: [{ name: 'Tổ cắt', workers: 1, hours: 8 }, { name: 'tổ  CẮT', workers: 1, hours: 8 }] }).expect(400);
    await cap({ holidays: [{ date: '2027-02-31' }] }).expect(400);
    await cap({ holidays: [{ date: '2027-02-01' }, { date: '2027-02-01' }] }).expect(400);
    const r = (await cap({ teams: [{ name: 'Tổ cắt', workers: 1, hours: 8 }, { name: 'Tổ ráp', workers: 2, hours: 8 }] }).expect(200)).body;
    expect([r.missing, r.teams.length]).toEqual([[], 2]);
  });

  it('xếp theo năng lực: 10 cái hết 1 ngày cắt, 1 ngày ráp; lệnh thứ hai chờ tổ cắt', async () => {
    b = await newOrder(10, plus(11));
    const x = await mine(a), y = await mine(b);
    expect([x.finish, x.gaps, x.late]).toEqual([plus(1), [], false]);
    expect([y.finish, y.heldBy]).toEqual([plus(2), { team: 'Tổ cắt', days: 1 }]);
    const cut = (await get('production-schedule')).teams.find((t: any) => t.name === 'Tổ cắt');
    expect([cut.capacity, cut.backlog, cut.busyUntil, cut.days[0].hours, cut.days[0].jobs[0].orderId]).toEqual([8, 16, plus(1), 8, a]);
  });

  it('ngày nghỉ đẩy lịch lùi', async () => {
    const teams = [{ name: 'Tổ cắt', workers: 1, hours: 8 }, { name: 'Tổ ráp', workers: 2, hours: 8 }];
    await cap({ teams, holidays: [{ date: plus(1), name: 'Nghỉ' }] }).expect(200);
    expect((await mine(a)).finish).toBe(plus(2));
    await cap({ teams }).expect(200);
  });

  it('làm gấp: người duyệt lệnh đánh dấu được, xưởng thì không; lệnh gấp lên đầu', async () => {
    await shop.patch(`/api/production-orders/${b}/urgent`, { urgent: true }).expect(403);
    const r = (await qa.manager.patch(`/api/production-orders/${b}/urgent`, { urgent: true }).expect(200)).body;
    expect(r.orders.map((x: any) => [x.id, x.finish])).toEqual([[b, plus(1)], [a, plus(2)]]);
    await qa.manager.patch(`/api/production-orders/${b}/urgent`, { urgent: false }).expect(200);
  });

  it('ghi sản lượng làm việc còn lại ít đi', async () => {
    await qa.manager.post(`/api/production-orders/${a}/start`, { date: today }).expect(200);
    const cut = (await get(`production-orders/${a}/steps`)).steps[0];
    expect(cut.minutes).toBe(48);
    await shop.post(`/api/production-steps/${cut.id}/entries`, { date: today, quantity: 10 }).expect(201);
    expect((await mine(a)).steps.map((s: any) => s.name)).toEqual(['Ráp']);
    expect((await mine(b)).finish).toBe(plus(1));
  });

  it('hẹn ngày cho đơn mới: xếp sau hoặc chen trước, nêu lệnh bị đẩy trễ; tính xong không để lại gì', async () => {
    const o = await qa.prisma.productionOrder.findUniqueOrThrow({ where: { id: b } });
    await qa.prisma.salesOrder.update({ where: { id: o.sourceOrderId }, data: { neededByDate: new Date(plus(1)) } });
    const r = await get(`production-schedule/estimate?productId=${productId}&quantity=10`);
    expect([r.normal.finish, r.urgent.finish]).toEqual([plus(2), plus(1)]);
    expect(r.urgent.madeLate.map((x: any) => [x.id, x.finish])).toEqual([[b, plus(2)]]);
    expect((await get('production-schedule')).orders).toHaveLength(2);
    await qa.manager.get(`/api/production-schedule/estimate?productId=${productId}&quantity=0`).expect(400);
    const plain = (await qa.manager.post('/api/products', { name: 'E2E Ghế', type: 'THANH_PHAM', baseUnit: 'Cái' }).expect(201)).body.id;
    expect((await qa.manager.get(`/api/production-schedule/estimate?productId=${plain}&quantity=1`).expect(400)).body.message).toContain('quy trình');
  });

  it('lệnh đã huỷ rời lịch, không đánh dấu gấp được', async () => {
    await qa.manager.post(`/api/production-orders/${b}/cancel`, { reason: 'E2E' }).expect(200);
    await qa.manager.patch(`/api/production-orders/${b}/urgent`, { urgent: true }).expect(400);
    expect(await mine(b)).toBeUndefined();
  });
});
