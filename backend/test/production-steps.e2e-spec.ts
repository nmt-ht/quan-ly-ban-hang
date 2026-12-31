// Công đoạn sản xuất: quy trình của thành phẩm chép sang lệnh, ghi sản lượng, lương khoán tự sinh, bảng việc của xưởng.
import { isoDay } from '../src/modules/reports/report.rules.js';
import { openQaApp, type QaApp } from './qa-app.js';

const today = isoDay();

describe('Công đoạn sản xuất (e2e)', () => {
  let qa: QaApp;
  let shop: Awaited<ReturnType<QaApp['as']>>;
  let productId = '', orderId = '', lsxId = '', khoan = '', thang = '';
  const m = {
    get: async (u: string) => (await qa.manager.get(`/api/${u}`).expect(200)).body,
    post: (u: string, b: object = {}) => qa.manager.post(`/api/${u}`, b),
    put: (u: string, b: object = {}) => qa.manager.put(`/api/${u}`, b),
  };
  const view = () => m.get(`production-orders/${lsxId}/steps`);
  const add = (stepId: string, body: object) => shop.post(`/api/production-steps/${stepId}/entries`, { date: today, ...body });
  const pieces = () => qa.prisma.pieceworkEntry.findMany({ where: { productionOrderId: lsxId } });
  const newOrder = async () => {
    const o = (await m.post('sales-orders', {
      customerId: 'kh-01', tagIds: [], orderDate: today, discountAmount: 0, salesRep: 'quan.ly@ninhtrang.local', lines: [{ productId, unit: 'Cái', quantity: 10, unitPrice: 500_000 }],
    }).expect(201)).body;
    orderId = o.id;
    return (await m.post(`sales-orders/${o.id}/production-orders`).expect(201)).body.created[0].id as string;
  };

  beforeAll(async () => {
    qa = await openQaApp('nt_qa_steps');
    shop = await qa.as('xuong@ninhtrang.local');
    productId = (await m.post('products', { name: 'E2E Tủ', type: 'THANH_PHAM', baseUnit: 'Cái', retailPrice: 500_000 }).expect(201)).body.id;
    const staff = async (name: string, payType: string) => (await m.post('accounting/employees', { name, center: 'SAN_XUAT', baseSalary: 5_000_000, payType }).expect(201)).body.id as string;
    khoan = await staff('Thợ khoán', 'KHOAN');
    thang = await staff('Thợ tháng', 'THANG');
  }, 240_000);
  afterAll(() => qa?.close());

  it('quy trình: chỉ thành phẩm, người có quyền định mức; xưởng xem được nhưng không thấy đơn giá', async () => {
    const steps = [{ name: 'Cắt', team: 'Tổ cắt', days: 1, unitPrice: 10_000 }, { name: 'Ráp', team: 'Tổ ráp', days: 2, unitPrice: 20_000 }];
    await shop.put(`/api/production-routings/${productId}`, { steps }).expect(403);
    const wood = (await m.post('products', { name: 'E2E Gỗ', type: 'VAT_TU', baseUnit: 'Tấm' }).expect(201)).body.id;
    await m.put(`production-routings/${wood}`, { steps }).expect(400);
    await m.put(`production-routings/${productId}`, { steps: [{ name: 'Cắt', days: 1.5 }] }).expect(400);
    await m.put(`production-routings/${productId}`, { steps }).expect(200);
    const mine = (await shop.get('/api/production-routings').expect(200)).body.find((r: any) => r.productId === productId);
    expect(mine.steps[0]).toEqual({ name: 'Cắt', team: 'Tổ cắt', days: 1, minutes: 0 });
  });

  it('lập lệnh chép quy trình; sửa quy trình sau đó không đổi lệnh; chưa bắt đầu thì chưa ghi sản lượng', async () => {
    lsxId = await newOrder();
    await m.put(`production-routings/${productId}`, { steps: [{ name: 'Khác' }] }).expect(200);
    const v = await view();
    expect(v.steps.map((s: any) => [s.name, s.unitPrice, s.waiting])).toEqual([['Cắt', 10_000, 10], ['Ráp', 20_000, 0]]);
    await add(v.steps[0].id, { quantity: 1 }).expect(400);
    await m.post(`production-orders/${lsxId}/start`, { date: today }).expect(200);
  });

  it('ghi sản lượng: thợ khoán có lương khoán, thợ tháng thì không; không vượt công đoạn trước', async () => {
    const [cut, join] = (await view()).steps;
    const r = (await add(cut.id, { quantity: 6, employeeId: khoan }).expect(201)).body;
    expect(r.showsPay).toBe(false);
    expect(r.steps[0]).not.toHaveProperty('unitPrice');
    expect((await pieces()).map((p) => [p.employeeId, p.amount.toNumber()])).toEqual([[khoan, 60_000]]);
    await add(join.id, { quantity: 4, scrap: 1, employeeId: thang }).expect(201);
    expect(await pieces()).toHaveLength(1);
    expect((await add(join.id, { quantity: 2 }).expect(400)).body.message).toContain('Ráp');
    expect((await add(cut.id, { quantity: 6 }).expect(400)).body.message).toContain('quá 1'); // 10 cái, làm bù 1 hỏng = 11
    await add(cut.id, { quantity: 0 }).expect(400);
    await add(cut.id, { quantity: 1, date: '2099-01-01' }).expect(400);
    await add(cut.id, { quantity: 5 }).expect(201);
    expect((await view()).steps.map((s: any) => [s.done, s.scrap, s.waiting])).toEqual([[11, 0, 0], [4, 1, 6]]);
  });

  it('hai người ghi cùng lúc không vượt được số đang chờ', async () => {
    const join = (await view()).steps[1];
    const codes = (await Promise.all([add(join.id, { quantity: 4 }), add(join.id, { quantity: 4 })])).map((r) => r.status).sort((a, b) => a - b);
    expect(codes).toEqual([201, 400]);
  });

  it('xoá: không để công đoạn sau vượt; lương khoán đi theo và không xoá riêng được; tháng đã chốt lương thì khoá', async () => {
    const cut = (await view()).steps[0];
    const paid = cut.entries.find((e: any) => e.amount);
    expect((await shop.del(`/api/production-step-entries/${paid.id}`).expect(400)).body.message).toContain('Ráp');
    const piece = (await pieces())[0];
    expect((await qa.manager.del(`/api/accounting/piecework/${piece.id}`).expect(400)).body.message).toContain('lệnh sản xuất');
    const month = today.slice(0, 7);
    const run = await qa.prisma.payrollRun.create({ data: { period: month, date: new Date(today), createdById: (await qa.prisma.user.findFirstOrThrow()).id } });
    await shop.del(`/api/production-step-entries/${paid.id}`).expect(400);
    await qa.prisma.payrollRun.delete({ where: { id: run.id } });
    for (const e of (await view()).steps[1].entries) await shop.del(`/api/production-step-entries/${e.id}`).expect(200);
    await shop.del(`/api/production-step-entries/${paid.id}`).expect(200);
    expect(await pieces()).toHaveLength(0);
    await shop.del(`/api/production-step-entries/${paid.id}`).expect(404);
  });

  it('sửa công đoạn của lệnh: thêm được, không bỏ công đoạn đã ghi; bảng việc và sản lượng', async () => {
    const [cut, join] = (await view()).steps;
    await shop.put(`/api/production-orders/${lsxId}/steps`, { steps: [] }).expect(403);
    await m.put(`production-orders/${lsxId}/steps`, { steps: [{ id: join.id, name: 'Ráp' }] }).expect(400);
    const v = (await m.put(`production-orders/${lsxId}/steps`, { steps: [{ id: cut.id, name: 'Cắt', days: 1 }, { name: 'Sơn', team: 'Tổ sơn', days: 1, unitPrice: 5_000 }, { id: join.id, name: 'Ráp', days: 2 }] }).expect(200)).body;
    expect(v.steps.map((s: any) => [s.name, s.unitPrice, s.waiting])).toEqual([['Cắt', 10_000, 5], ['Sơn', 5_000, 5], ['Ráp', 20_000, 0]]);
    const b = (await shop.get('/api/production-board').expect(200)).body;
    expect(b.rows.filter((r: any) => r.orderId === lsxId).map((r: any) => [r.name, r.waiting, r.late])).toEqual([['Cắt', 5, false], ['Sơn', 5, false], ['Ráp', 0, false]]);
    await qa.sale.get('/api/production-workers').expect(403);
    expect((await shop.get('/api/production-workers').expect(200)).body[0]).not.toHaveProperty('baseSalary');
    const out = await m.get(`production-output?from=${today}&to=${today}`);
    expect(out.rows).toEqual([{ employeeCode: '', employeeName: 'Chưa ghi người làm', stepName: 'Cắt', team: null, quantity: 5, scrap: 0, amount: 0 }]);
    await qa.manager.get('/api/production-output?from=x&to=y').expect(400);
  });

  it('lệnh đã huỷ thì không ghi, không sửa công đoạn', async () => {
    const cut = (await view()).steps[0];
    await m.post(`production-orders/${lsxId}/cancel`, { reason: 'E2E' }).expect(200);
    await add(cut.id, { quantity: 1 }).expect(400);
    await m.put(`production-orders/${lsxId}/steps`, { steps: [] }).expect(400);
    expect(orderId).not.toBe('');
  });

  it('người không xem được đơn giá thêm công đoạn theo quy trình: giá lấy từ quy trình, giá cũ giữ nguyên', async () => {
    await m.put(`production-routings/${productId}`, { steps: [{ name: 'Sơn', unitPrice: 7_000 }, { name: 'Đóng gói', unitPrice: 3_000 }] }).expect(200);
    const id = await newOrder();
    const [paint] = (await m.get(`production-orders/${id}/steps`)).steps;
    // Vai trò Xưởng mặc định không duyệt lệnh; cấp thêm quyền này mà vẫn không cho xem đơn giá.
    const { roleId } = await qa.prisma.user.findFirstOrThrow({ where: { email: 'xuong@ninhtrang.local' } });
    await qa.prisma.rolePermission.create({ data: { roleId, permissionCode: 'production.approve' } });
    const foreman = await qa.as('xuong@ninhtrang.local');
    const save = (steps: object[]) => foreman.put(`/api/production-orders/${id}/steps`, { steps }).expect(200);
    await save([{ id: paint.id, name: 'Sơn', unitPrice: 0 }, { name: 'Đóng gói', unitPrice: 0 }, { name: 'Kiểm', unitPrice: 0 }]);
    expect((await m.get(`production-orders/${id}/steps`)).steps.map((x: any) => x.unitPrice)).toEqual([7_000, 3_000, 0]);
  });
});
