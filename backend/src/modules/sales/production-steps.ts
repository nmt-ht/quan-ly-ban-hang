import { BadRequestException, Body, Controller, Delete, Get, Injectable, NotFoundException, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsNumber, IsOptional, Matches, Max, Min, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { documentDay } from '../../common/period-lock.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { assertPayrollOpen } from '../accounting/timesheets.js';
import { overflowAt, stepFlow } from './production-step.rules.js';
import { round4 } from './sales-order.rules.js';

type Tx = Prisma.TransactionClient;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class StepDto {
  /** Công đoạn đã có của lệnh; bỏ trống = thêm mới. */
  @OptionalText(60) id?: string;
  @Text(120) name!: string;
  @OptionalText(80) team?: string;
  @IsOptional() @IsInt({ message: 'Số ngày phải là số nguyên' }) @Min(0) @Max(365) days?: number;
  /** Phút công cho 1 ĐVT chính (một người làm); 0 = xếp lịch theo số ngày. */
  @IsOptional() @IsNumber() @Min(0, { message: 'Phút công không được âm' }) @Max(100_000) minutes?: number;
  /** Đơn giá khoán cho 1 ĐVT chính; bỏ trống ở lệnh = giữ giá cũ. */
  @IsOptional() @IsNumber() @Min(0, { message: 'Đơn giá khoán không được âm' }) unitPrice?: number;
}

export class StepsDto {
  @IsArray() @ArrayMaxSize(50, { message: 'Tối đa 50 công đoạn' }) @ValidateNested({ each: true }) @Type(() => StepDto) steps!: StepDto[];
}

export class StepEntryDto {
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @IsNumber() @Min(0, { message: 'Số đạt không được âm' }) quantity!: number;
  @IsOptional() @IsNumber() @Min(0, { message: 'Số hỏng không được âm' }) scrap?: number;
  @OptionalText(60) employeeId?: string;
  @OptionalText(300) note?: string;
}

const STEPS = {
  steps: {
    orderBy: { sortOrder: 'asc' },
    include: { entries: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], include: { employee: { select: { code: true, name: true } }, piecework: { select: { amount: true } } } } },
  },
} as const satisfies Prisma.ProductionOrderInclude;
type OrderWithSteps = Prisma.ProductionOrderGetPayload<{ include: typeof STEPS }>;

/** Đơn giá, tiền khoán chỉ cho người khai quy trình hoặc làm lương. */
const seesPay = (user: AuthUser) => user.permissions.some((p) => p === 'bom.manage' || p === 'accounting.payroll');

/** Công đoạn sản xuất: quy trình của thành phẩm, tiến độ từng công đoạn của lệnh, sản lượng của công nhân. */
@Injectable()
export class ProductionStepsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // ---------- quy trình của thành phẩm ----------

  async routings(user: AuthUser) {
    const rows = await this.prisma.productStep.findMany({ orderBy: [{ productId: 'asc' }, { sortOrder: 'asc' }] });
    const by = new Map<string, object[]>();
    for (const { productId, sortOrder: _s, id: _i, unitPrice, minutes, ...s } of rows) {
      by.set(productId, [...(by.get(productId) ?? []), { ...s, minutes: minutes.toNumber(), ...(seesPay(user) ? { unitPrice: unitPrice.toNumber() } : {}) }]);
    }
    return [...by].map(([productId, steps]) => ({ productId, steps }));
  }

  async saveRouting(productId: string, dto: StepsDto) {
    await this.prisma.$transaction(async (tx) => {
      const p = await tx.product.findUnique({ where: { id: productId }, select: { code: true, name: true, type: true } });
      if (!p) throw new NotFoundException('Không tìm thấy mặt hàng');
      if (p.type !== 'THANH_PHAM') throw new BadRequestException('Chỉ thành phẩm mới có quy trình sản xuất.');
      const before = await tx.productStep.findMany({ where: { productId }, orderBy: { sortOrder: 'asc' } });
      await tx.productStep.deleteMany({ where: { productId } });
      await tx.productStep.createMany({
        data: dto.steps.map((s, sortOrder) => ({ productId, sortOrder, name: s.name, team: s.team ?? null, days: s.days ?? 0, minutes: s.minutes ?? 0, unitPrice: s.unitPrice ?? 0 })),
      });
      const names = (l: { name: string }[]) => l.map((s) => s.name).join(' → ') || 'không có';
      await this.audit.log(tx, {
        action: 'product.routing', entityType: 'Product', entityId: productId, entityCode: p.code,
        summary: `Quy trình ${p.code} ${p.name}: ${names(before)} thành ${names(dto.steps)}`,
      });
    });
  }

  // ---------- công đoạn của một lệnh ----------

  async ofOrder(orderId: string, user: AuthUser) {
    const x = await this.prisma.productionOrder.findUnique({ where: { id: orderId }, include: STEPS });
    if (!x) throw new NotFoundException('Không tìm thấy lệnh sản xuất');
    return this.view(x, user);
  }

  /** Thêm, bớt, sắp lại công đoạn của lệnh chưa xong. Công đoạn đã ghi sản lượng thì không bỏ được. */
  async saveOrderSteps(orderId: string, dto: StepsDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const x = await this.locked(tx, orderId);
      if (x.status !== 'NHAP' && x.status !== 'DANG_SAN_XUAT') throw new BadRequestException('Lệnh này đã xong hoặc đã huỷ, không sửa công đoạn được.');
      const old = new Map(x.steps.map((s) => [s.id, s]));
      const kept = new Set(dto.steps.flatMap((s) => s.id ?? []));
      if (kept.size !== dto.steps.filter((s) => s.id).length || [...kept].some((id) => !old.has(id))) throw new BadRequestException('Công đoạn đã thay đổi, tải lại lệnh rồi sửa.');
      const lost = x.steps.find((s) => !kept.has(s.id) && s.entries.length);
      if (lost) throw new BadRequestException(`Công đoạn "${lost.name}" đã ghi sản lượng nên không bỏ được. Xoá các dòng sản lượng trước.`);
      await tx.productionStep.deleteMany({ where: { orderId, id: { notIn: [...kept] } } });
      const routing = new Map((await tx.productStep.findMany({ where: { productId: x.productId } })).map((r) => [r.name, r.unitPrice]));
      for (const [sortOrder, s] of dto.steps.entries()) {
        const data = { sortOrder, name: s.name, team: s.team ?? null, days: s.days ?? 0, minutes: s.minutes };
        // Người không xem được đơn giá: công đoạn cũ giữ giá, công đoạn mới lấy giá theo tên trong quy trình; không âm thầm đưa về 0.
        const price = s.unitPrice === undefined || !seesPay(user) ? undefined : s.unitPrice;
        if (s.id) await tx.productionStep.update({ where: { id: s.id }, data: { ...data, unitPrice: price } });
        else await tx.productionStep.create({ data: { ...data, unitPrice: price ?? routing.get(s.name) ?? 0, orderId } });
      }
      const after = await this.locked(tx, orderId);
      this.assertFlow(after);
      await this.audit.log(tx, {
        action: 'production_order.steps', entityType: 'ProductionOrder', entityId: x.id, entityCode: x.code,
        summary: `Sửa công đoạn ${x.code}: ${after.steps.map((s) => s.name).join(' → ') || 'không có'}`,
      });
      return this.view(after, user);
    });
  }

  /** Ghi sản lượng một công đoạn. Công nhân hưởng khoán và công đoạn có đơn giá thì sinh luôn dòng lương khoán. */
  async addEntry(stepId: string, dto: StepEntryDto, user: AuthUser) {
    const quantity = round4(dto.quantity), scrap = round4(dto.scrap ?? 0);
    if (!(quantity + scrap > 0)) throw new BadRequestException('Nhập số đạt hoặc số hỏng.');
    return this.prisma.$transaction(async (tx) => {
      const x = await this.ofStep(tx, stepId);
      const step = x.steps.find((s) => s.id === stepId)!;
      if (x.status !== 'DANG_SAN_XUAT') throw new BadRequestException('Chỉ ghi sản lượng cho lệnh đang sản xuất.');
      const day = await documentDay(tx, dto.date, 'Sản lượng', [['ngày bắt đầu sản xuất', toDay(x.startDate)]]);
      const e = dto.employeeId ? await tx.employee.findUnique({ where: { id: dto.employeeId } }) : null;
      if (dto.employeeId && !e?.isActive) throw new BadRequestException('Chọn nhân viên đang làm việc.');
      const price = step.unitPrice.toNumber();
      let pieceworkId: string | null = null;
      if (e?.payType === 'KHOAN' && price > 0 && quantity > 0) {
        await assertPayrollOpen(tx, day.slice(0, 7));
        const product = await tx.product.findUniqueOrThrow({ where: { id: x.productId }, select: { name: true } });
        pieceworkId = (await tx.pieceworkEntry.create({
          data: {
            date: fromDay(day)!, employeeId: e.id, description: `${step.name}: ${product.name}`.slice(0, 200), quantity, unitPrice: price, amount: Math.round(quantity * price),
            productionOrderId: x.id, createdById: user.id, createdByName: user.name,
          },
        })).id;
      }
      await tx.productionStepEntry.create({
        data: { stepId, date: fromDay(day)!, quantity, scrap, employeeId: e?.id ?? null, note: dto.note ?? null, pieceworkId, createdById: user.id, createdByName: user.name },
      });
      const after = await this.locked(tx, x.id);
      this.assertFlow(after, after.steps[0].id === stepId);
      await this.audit.log(tx, {
        action: 'production_order.progress', entityType: 'ProductionOrder', entityId: x.id, entityCode: x.code,
        summary: `${x.code} ${step.name}: đạt ${quantity}${scrap ? `, hỏng ${scrap}` : ''}${e ? ` (${e.name})` : ''}`,
      });
      return this.view(after, user);
    });
  }

  async removeEntry(id: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.productionStepEntry.findUnique({ where: { id }, select: { stepId: true } });
      if (!found) throw new NotFoundException('Không tìm thấy dòng sản lượng');
      const x = await this.ofStep(tx, found.stepId);
      // Đọc lại sau khi khoá lệnh: hai người cùng xoá thì người sau nhận 404.
      const step = x.steps.find((s) => s.id === found.stepId)!;
      const entry = step.entries.find((n) => n.id === id);
      if (!entry) throw new NotFoundException('Không tìm thấy dòng sản lượng');
      await documentDay(tx, toDay(entry.date)!, 'Sản lượng');
      if (entry.pieceworkId) await assertPayrollOpen(tx, toDay(entry.date)!.slice(0, 7));
      await tx.productionStepEntry.delete({ where: { id } });
      if (entry.pieceworkId) await tx.pieceworkEntry.delete({ where: { id: entry.pieceworkId } });
      const after = await this.locked(tx, x.id);
      this.assertFlow(after);
      await this.audit.log(tx, {
        action: 'production_order.progress', entityType: 'ProductionOrder', entityId: x.id, entityCode: x.code,
        summary: `Xoá sản lượng ${x.code} ${step.name} ngày ${toDay(entry.date)!.split('-').reverse().join('/')}: đạt ${entry.quantity.toNumber()}, hỏng ${entry.scrap.toNumber()}`,
      });
      return this.view(after, user);
    });
  }

  // ---------- toàn xưởng ----------

  /** Việc của các lệnh đang chạy, từng công đoạn: đang chờ bao nhiêu, hạn khi nào. */
  async board() {
    const rows = await this.prisma.productionOrder.findMany({
      where: { status: 'DANG_SAN_XUAT' }, orderBy: { code: 'asc' },
      include: { ...STEPS, product: { select: { code: true, name: true, baseUnit: true } }, sourceOrder: { select: { neededByDate: true, customer: { select: { name: true } } } } },
    });
    const today = vnDay();
    return {
      withoutSteps: rows.filter((x) => !x.steps.length).map((x) => ({ id: x.id, code: x.code, productName: x.product.name })),
      rows: rows.flatMap((x) => this.progress(x).map((s, i, all) => ({
        orderId: x.id, orderCode: x.code, startDate: toDay(x.startDate), productCode: x.product.code, productName: x.product.name, unit: x.product.baseUnit, customerName: x.sourceOrder.customer.name,
        neededByDate: toDay(x.sourceOrder.neededByDate), orderQuantity: x.quantity.toNumber(), position: i + 1, stepCount: all.length,
        stepId: s.id, name: s.name, team: s.team, done: s.done, scrap: s.scrap, waiting: Math.max(0, s.waiting), dueDate: s.dueDate,
        late: !!s.dueDate && s.dueDate < today && s.done < x.quantity.toNumber(),
      }))),
    };
  }

  /** Sản lượng theo người và công đoạn trong khoảng ngày. */
  async output(from: string, to: string, user: AuthUser) {
    if (!DAY.test(from) || !DAY.test(to) || from > to) throw new BadRequestException('Khoảng ngày không hợp lệ.');
    const entries = await this.prisma.productionStepEntry.findMany({
      where: { date: { gte: fromDay(from)!, lte: fromDay(to)! } },
      include: { step: { select: { name: true, team: true } }, employee: { select: { code: true, name: true } }, piecework: { select: { amount: true } } },
    });
    const by = new Map<string, { employeeCode: string; employeeName: string; stepName: string; team: string | null; quantity: number; scrap: number; amount: number }>();
    for (const e of entries) {
      const key = JSON.stringify([e.employeeId, e.step.name, e.step.team]);
      const r = by.get(key) ?? { employeeCode: e.employee?.code ?? '', employeeName: e.employee?.name ?? 'Chưa ghi người làm', stepName: e.step.name, team: e.step.team, quantity: 0, scrap: 0, amount: 0 };
      r.quantity = round4(r.quantity + e.quantity.toNumber());
      r.scrap = round4(r.scrap + e.scrap.toNumber());
      r.amount += e.piecework?.amount.toNumber() ?? 0;
      by.set(key, r);
    }
    const pay = seesPay(user);
    return {
      from, to, showsPay: pay,
      rows: [...by.values()].sort((a, b) => a.employeeName.localeCompare(b.employeeName, 'vi') || a.stepName.localeCompare(b.stepName, 'vi')).map(({ amount, ...r }) => (pay ? { ...r, amount } : r)),
    };
  }

  /** Người chọn được khi ghi sản lượng: chỉ mã và tên, không có số liệu lương. */
  workers() {
    return this.prisma.employee.findMany({ where: { isActive: true, center: 'SAN_XUAT' }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true } });
  }

  // ---------- helpers ----------

  private async locked(tx: Tx, id: string): Promise<OrderWithSteps> {
    await tx.$queryRaw`SELECT "id" FROM "ProductionOrder" WHERE "id" = ${id} FOR UPDATE`;
    const x = await tx.productionOrder.findUnique({ where: { id }, include: STEPS });
    if (!x) throw new NotFoundException('Không tìm thấy lệnh sản xuất');
    return x;
  }

  private async ofStep(tx: Tx, stepId: string): Promise<OrderWithSteps> {
    const s = await tx.productionStep.findUnique({ where: { id: stepId }, select: { orderId: true } });
    if (!s) throw new NotFoundException('Không tìm thấy công đoạn');
    const x = await this.locked(tx, s.orderId);
    if (!x.steps.some((y) => y.id === stepId)) throw new NotFoundException('Không tìm thấy công đoạn');
    return x;
  }

  private progress(x: OrderWithSteps) {
    const sum = (l: Prisma.Decimal[]) => round4(l.reduce((s, n) => s + n.toNumber(), 0));
    const totals = x.steps.map((s) => ({ days: s.days, done: sum(s.entries.map((e) => e.quantity)), scrap: sum(s.entries.map((e) => e.scrap)) }));
    const flow = stepFlow(x.quantity.toNumber(), totals, toDay(x.startDate));
    return x.steps.map((s, i) => ({ ...s, ...totals[i], ...flow[i] }));
  }

  private assertFlow(x: OrderWithSteps, checkFirst = false) {
    const all = this.progress(x);
    const i = overflowAt(all, checkFirst);
    if (i < 0) return;
    const over = Math.abs(all[i].waiting);
    throw new BadRequestException(i
      ? `Công đoạn "${all[i].name}" ghi quá ${over} so với số "${all[i - 1].name}" đã đạt.`
      : `Công đoạn "${all[i].name}" ghi quá ${over} so với số lượng của lệnh.`);
  }

  private view(x: OrderWithSteps, user: AuthUser) {
    const pay = seesPay(user);
    return {
      orderId: x.id, showsPay: pay,
      steps: this.progress(x).map((s) => ({
        id: s.id, name: s.name, team: s.team, days: s.days, minutes: s.minutes.toNumber(), done: s.done, scrap: s.scrap, waiting: Math.max(0, s.waiting), dueDate: s.dueDate, ...(pay ? { unitPrice: s.unitPrice.toNumber() } : {}),
        entries: s.entries.map((e) => ({
          id: e.id, date: toDay(e.date)!, quantity: e.quantity.toNumber(), scrap: e.scrap.toNumber(), employeeName: e.employee?.name ?? null, note: e.note, createdBy: e.createdByName,
          ...(pay ? { amount: e.piecework?.amount.toNumber() ?? null } : {}),
        })),
      })),
    };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller()
export class ProductionStepsController {
  constructor(private readonly svc: ProductionStepsService) {}

  @RequirePermissions('bom.view')
  @Get('production-routings')
  routings(@CurrentUser() user: AuthUser) {
    return this.svc.routings(user);
  }

  @RequirePermissions('bom.manage')
  @Put('production-routings/:productId')
  async saveRouting(@Param('productId') productId: string, @Body() dto: StepsDto, @CurrentUser() user: AuthUser) {
    await this.svc.saveRouting(productId, dto);
    return this.svc.routings(user);
  }

  @RequirePermissions('production.view')
  @Get('production-orders/:id/steps')
  ofOrder(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.ofOrder(id, user);
  }

  @RequirePermissions('production.approve')
  @Put('production-orders/:id/steps')
  saveSteps(@Param('id') id: string, @Body() dto: StepsDto, @CurrentUser() user: AuthUser) {
    return this.svc.saveOrderSteps(id, dto, user);
  }

  @RequirePermissions('production.update_progress')
  @Post('production-steps/:id/entries')
  addEntry(@Param('id') id: string, @Body() dto: StepEntryDto, @CurrentUser() user: AuthUser) {
    return this.svc.addEntry(id, dto, user);
  }

  @RequirePermissions('production.update_progress')
  @Delete('production-step-entries/:id')
  removeEntry(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.removeEntry(id, user);
  }

  @RequirePermissions('production.view')
  @Get('production-board')
  board() {
    return this.svc.board();
  }

  @RequirePermissions('production.view')
  @Get('production-output')
  output(@Query('from') from = '', @Query('to') to = '', @CurrentUser() user: AuthUser) {
    return this.svc.output(from, to, user);
  }

  @RequirePermissions('production.update_progress')
  @Get('production-workers')
  workers() {
    return this.svc.workers();
  }
}
