import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEnum, IsNumber, IsOptional, IsPositive, IsString, Matches, Min, ValidateNested } from 'class-validator';
import { AllocationCriterion, Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { Text } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { assertMonthOpen } from '../../common/period-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { spread, weightOf } from './cost-allocation.rules.js';
import { monthRange } from './costing.rules.js';
import { LedgerService } from './ledger.service.js';
import { PERIOD } from './payroll.js';

type Db = Prisma.TransactionClient | PrismaService;
const n = (d: Prisma.Decimal | null | undefined) => d?.toNumber() ?? 0;
const my = (month: string) => month.split('-').reverse().join('/');
/** Bút toán 154 đã thuộc về một lệnh (hoặc là phần chuyển ra của các lệnh), không nằm trong chi phí chung. */
const ORDER_REFS = ['ProductionOrder', 'CostingRun', 'CostAllocation'];

export class CoefficientDto {
  @Text(60) productId!: string;
  @IsNumber() @IsPositive({ message: 'Hệ số phải lớn hơn 0' }) value!: number;
}

export class CostAllocationDto {
  @Matches(PERIOD, { message: 'Tháng phải có dạng YYYY-MM' }) month!: string;
  @IsNumber() @Min(0) labor!: number;
  @IsNumber() @Min(0) overhead!: number;
  @IsEnum(AllocationCriterion) criterion!: AllocationCriterion;
  @IsArray() @ArrayMaxSize(1000) @IsString({ each: true }) orderIds!: string[];
  /** HE_SO: hệ số của từng thành phẩm, lưu lại cho lần sau. */
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => CoefficientDto) coefficients?: CoefficientDto[];
}

/**
 * Phân bổ lương xưởng và chi phí sản xuất chung cho các lệnh làm trong tháng (as MISA: phân bổ chi phí chung, TT133 tập hợp thẳng ở 154).
 * Tiền đã nằm ở Nợ 154 nên phân bổ cho lệnh đang làm không có bút toán. Lệnh đã nghiệm thu: dùng giá bình quân cuối kỳ thì phần này vào giá
 * thành phẩm khi tính giá xuất kho; dùng giá tức thời thì ghi thẳng Nợ 632 / Có 154.
 */
@Injectable()
export class CostAllocationsService {
  constructor(private readonly prisma: PrismaService, private readonly ledger: LedgerService, private readonly audit: AuditService) {}

  /** Chi phí ở 154 đến hết tháng chưa thuộc lệnh nào, trừ phần đã phân bổ. */
  private async pool(db: Db, month: string) {
    const until = { lt: fromDay(monthRange(month).next)! };
    const net = async (where: Prisma.JournalEntryWhereInput) => {
      const s = await db.journalLine.aggregate({ where: { accountCode: { startsWith: '154' }, entry: { date: until, ...where } }, _sum: { debit: true, credit: true } });
      return n(s._sum.debit) - n(s._sum.credit);
    };
    const [payroll, all, spent] = await Promise.all([
      net({ refType: 'PayrollRun' }), net({ OR: [{ refType: null }, { refType: { notIn: ORDER_REFS } }] }),
      db.costAllocation.aggregate({ where: { reversedAt: null, month: { lte: month } }, _sum: { labor: true, overhead: true } }),
    ]);
    return { labor: Math.round(payroll - n(spent._sum.labor)), overhead: Math.round(all - payroll - n(spent._sum.overhead)) };
  }

  /** Các lệnh làm trong tháng: đã bắt đầu trước cuối tháng, chưa nghiệm thu trước tháng đó. */
  private async orders(db: Db, month: string) {
    const start = fromDay(monthRange(month).from)!, end = fromDay(monthRange(month).next)!;
    const rows = await db.productionOrder.findMany({
      where: { startDate: { lt: end }, OR: [{ status: 'DANG_SAN_XUAT' }, { status: 'HOAN_TAT', completeDate: { gte: start } }] }, orderBy: { code: 'asc' },
      select: {
        id: true, code: true, status: true, quantity: true, producedQuantity: true, completeDate: true, product: { select: { id: true, code: true, name: true, costCoefficient: true } },
        costs: { where: { kind: 'NHAN_CONG', allocationId: null, date: { gte: start, lt: end } }, select: { amount: true } },
        warehouseVouchers: { where: { type: 'XUAT', isCancelled: false, date: { lt: end } }, select: { lines: { select: { delta: true, unitCost: true, product: { select: { avgCost: true } } } } } },
        piecework: { where: { date: { gte: start, lt: end }, employee: { payrollLines: { some: { center: 'SAN_XUAT', run: { period: month } } } } }, select: { amount: true } },
      },
    });
    return rows.map((o) => {
      const piecework = o.piecework.reduce((s, p) => s + n(p.amount), 0);
      return {
        id: o.id, code: o.code, status: o.status, completeDate: toDay(o.completeDate), productId: o.product.id, productCode: o.product.code, productName: o.product.name,
        quantity: n(o.producedQuantity ?? o.quantity), coefficient: n(o.product.costCoefficient), piecework,
        material: Math.round(o.warehouseVouchers.flatMap((v) => v.lines).reduce((s, l) => s + n(l.delta) * n(l.unitCost ?? l.product.avgCost), 0)),
        directLabor: o.costs.reduce((s, c) => s + n(c.amount), 0) + piecework,
      };
    });
  }

  private async method(db: Db) {
    return (await db.companyInfo.findUnique({ where: { id: 1 }, select: { costingMethod: true } }))?.costingMethod ?? 'TUC_THOI';
  }

  async overview(month: string) {
    if (!PERIOD.test(month)) throw new BadRequestException('Chọn tháng cần phân bổ.');
    const [pool, orders, method, active, runs] = await Promise.all([
      this.pool(this.prisma, month), this.orders(this.prisma, month), this.method(this.prisma), this.ledger.isLedgerActive(this.prisma as Prisma.TransactionClient, monthRange(month).to),
      this.prisma.costAllocation.findMany({ where: { month }, orderBy: { createdAt: 'desc' }, include: { costs: { select: { amount: true, kind: true, toCogs: true, order: { select: { code: true } } } } } }),
    ]);
    return {
      month, method, ledgerActive: active, pool, orders,
      runs: runs.map((r) => ({
        id: r.id, labor: n(r.labor), overhead: n(r.overhead), criterion: r.criterion, createdBy: r.createdByName, isCancelled: !!r.reversedAt, toCogs: r.costs.filter((c) => c.toCogs).reduce((s, c) => s + n(c.amount), 0),
        orders: [...new Set(r.costs.map((c) => c.order.code))].sort(),
      })),
    };
  }

  /** Tháng còn mở và chưa kết chuyển lãi lỗ; trả về ngày cuối tháng. */
  private async assertOpen(tx: Prisma.TransactionClient, month: string, what: string) {
    const day = await assertMonthOpen(tx, month, what);
    const closing = await tx.periodClosing.findFirst({ where: { reversedAt: null, date: { gte: fromDay(`${month}-01`)! } }, select: { date: true } });
    if (closing) throw new BadRequestException(`${what}: đã kết chuyển lãi lỗ đến ngày ${toDay(closing.date)!.split('-').reverse().join('/')}. Huỷ kết chuyển trước.`);
    return day;
  }

  async create(dto: CostAllocationDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CompanyInfo" WHERE "id" = 1 FOR UPDATE`; // một lần phân bổ một lúc
      const { month } = dto;
      const day = await this.assertOpen(tx, month, 'Phân bổ chi phí sản xuất');
      if (!(await this.ledger.isLedgerActive(tx, day))) throw new BadRequestException('Tháng này chưa ghi sổ kế toán nên chưa có chi phí tập hợp ở TK 154 để phân bổ.');
      if (await tx.costAllocation.findFirst({ where: { month, reversedAt: null }, select: { id: true } })) throw new BadRequestException(`Tháng ${my(month)} đã phân bổ. Huỷ lần phân bổ đó để làm lại.`);
      const labor = Math.round(dto.labor), overhead = Math.round(dto.overhead);
      if (labor + overhead <= 0) throw new BadRequestException('Nhập số tiền phân bổ.');
      const pool = await this.pool(tx, month);
      if (labor > Math.max(0, pool.labor)) throw new BadRequestException(`Lương xưởng chưa phân bổ chỉ còn ${vnd(Math.max(0, pool.labor))}.`);
      if (overhead > Math.max(0, pool.overhead)) throw new BadRequestException(`Chi phí sản xuất chung chưa phân bổ chỉ còn ${vnd(Math.max(0, pool.overhead))}.`);

      const ids = [...new Set(dto.orderIds)];
      await tx.$queryRaw`SELECT "id" FROM "ProductionOrder" WHERE "id" = ANY(${ids}::text[]) ORDER BY "id" FOR UPDATE`;
      if (dto.criterion === 'HE_SO') for (const c of dto.coefficients ?? []) await tx.product.updateMany({ where: { id: c.productId }, data: { costCoefficient: c.value } });
      const orders = (await this.orders(tx, month)).filter((o) => ids.includes(o.id));
      if (!orders.length || orders.length !== ids.length) throw new BadRequestException(ids.length ? 'Có lệnh không làm trong tháng này, tải lại danh sách rồi chọn lại.' : 'Chọn ít nhất một lệnh sản xuất.');

      // Lương khoán đã gắn lệnh thì vào đúng lệnh đó; phần lương còn lại và chi phí chung chia theo tiêu thức.
      const piecework = labor ? orders.reduce((s, o) => s + o.piecework, 0) : 0;
      if (piecework > labor) throw new BadRequestException(`Lương phân bổ phải gồm ít nhất ${vnd(piecework)} lương khoán đã gắn với các lệnh này.`);
      const weights = orders.map((o) => weightOf(dto.criterion, o));
      if (labor - piecework + overhead > 0 && !weights.some((w) => w > 0)) throw new BadRequestException('Các lệnh đã chọn chưa có số liệu của tiêu thức này. Chọn tiêu thức khác.');
      const shares = [spread(labor - piecework, weights).map((x, i) => x + (labor ? orders[i].piecework : 0)), spread(overhead, weights)];

      const instant = (await this.method(tx)) === 'TUC_THOI';
      const run = await tx.costAllocation.create({ data: { month, labor, overhead, criterion: dto.criterion, createdById: user.id, createdByName: user.name } });
      const costs = (['NHAN_CONG', 'SAN_XUAT_CHUNG'] as const).flatMap((kind, k) => orders.map((o, i) => ({
        orderId: o.id, kind, amount: shares[k][i], date: fromDay(day)!, description: `Phân bổ tháng ${my(month)}`, creditAccount: '154', createdById: user.id, allocationId: run.id, toCogs: instant && o.status === 'HOAN_TAT',
      }))).filter((c) => c.amount > 0);
      await tx.productionCost.createMany({ data: costs });
      const toCogs = costs.filter((c) => c.toCogs).reduce((s, c) => s + c.amount, 0);
      if (toCogs) {
        await this.ledger.postEntry(tx, {
          date: day, source: 'PRODUCTION', refType: 'CostAllocation', refId: run.id, createdById: user.id, description: `Chi phí sản xuất tháng ${my(month)} của lệnh đã nghiệm thu tính vào giá vốn`,
          lines: [{ accountCode: '632', debit: toCogs }, { accountCode: '154', credit: toCogs }],
        });
      }
      await this.audit.log(tx, {
        action: 'cost_allocation.create', entityType: 'CostAllocation', entityId: run.id, entityCode: month, related: orders.map((o) => o.code),
        summary: `Phân bổ chi phí sản xuất tháng ${my(month)}: lương ${vnd(labor)}, sản xuất chung ${vnd(overhead)} cho ${orders.length} lệnh${toCogs ? `, ${vnd(toCogs)} vào giá vốn` : ''}`,
      });
      return { id: run.id, orders: orders.length, toCogs, needsCosting: !instant && orders.some((o) => o.status === 'HOAN_TAT') };
    });
  }

  async undo(id: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CompanyInfo" WHERE "id" = 1 FOR UPDATE`;
      const run = await tx.costAllocation.findUnique({ where: { id }, include: { costs: { select: { toCogs: true, orderId: true } } } });
      if (!run) throw new NotFoundException('Không tìm thấy lần phân bổ.');
      if (run.reversedAt) throw new BadRequestException('Lần phân bổ này đã huỷ.');
      const day = await this.assertOpen(tx, run.month, 'Huỷ phân bổ chi phí sản xuất');
      const ids = [...new Set(run.costs.filter((c) => !c.toCogs).map((c) => c.orderId))];
      await tx.$queryRaw`SELECT "id" FROM "ProductionOrder" WHERE "id" = ANY(${ids}::text[]) ORDER BY "id" FOR UPDATE`;
      if ((await this.method(tx)) === 'TUC_THOI') {
        const done = await tx.productionOrder.findFirst({ where: { id: { in: ids }, status: { in: ['HOAN_TAT', 'HUY'] } }, select: { code: true } });
        if (done) throw new BadRequestException(`${done.code} đã nghiệm thu hoặc huỷ sau khi phân bổ, chi phí đã đi vào giá thành nên không huỷ được.`);
      }
      await this.ledger.reverseEntriesFor(tx, 'CostAllocation', id, { date: day, createdById: user.id, description: `Huỷ phân bổ chi phí sản xuất tháng ${my(run.month)}` });
      await tx.productionCost.deleteMany({ where: { allocationId: id } });
      await tx.costAllocation.update({ where: { id }, data: { reversedAt: new Date(), reversedByName: user.name } });
      await this.audit.log(tx, { action: 'cost_allocation.undo', entityType: 'CostAllocation', entityId: id, entityCode: run.month, summary: `Huỷ phân bổ chi phí sản xuất tháng ${my(run.month)}` });
      return { ok: true };
    });
  }

  /** Bảng tính giá thành theo kỳ: dở dang đầu tháng, phát sinh, hoàn thành, dở dang cuối tháng của từng lệnh; đối chiếu số dư TK 154. */
  async sheet(month: string) {
    if (!PERIOD.test(month)) throw new BadRequestException('Chọn tháng cần xem.');
    const { from, next } = monthRange(month);
    const start = fromDay(from)!, end = fromDay(next)!;
    const orders = await this.prisma.productionOrder.findMany({
      where: {
        status: { not: 'HUY' }, OR: [{ completeDate: null }, { completeDate: { gte: start } }],
        AND: { OR: [{ startDate: { lt: end } }, { costs: { some: { date: { lt: end } } } }] },
      }, orderBy: { code: 'asc' },
      select: {
        id: true, code: true, completeDate: true, quantity: true, producedQuantity: true, product: { select: { code: true, name: true } }, costs: { where: { date: { lt: end } }, select: { kind: true, amount: true, date: true } },
        warehouseVouchers: { where: { type: 'XUAT', isCancelled: false, date: { lt: end } }, select: { date: true, lines: { select: { delta: true, unitCost: true, product: { select: { avgCost: true } } } } } },
      },
    });
    const rows = orders.map((o) => {
      const materials = o.warehouseVouchers.map((v) => ({ date: v.date, amount: v.lines.reduce((s, l) => s + n(l.delta) * n(l.unitCost ?? l.product.avgCost), 0) }));
      const sum = (list: { date: Date; amount: number }[], before: boolean) => Math.round(list.filter((x) => x.date < start === before).reduce((s, x) => s + x.amount, 0));
      const costs = o.costs.map((c) => ({ kind: c.kind, date: c.date, amount: n(c.amount) }));
      const opening = sum(materials, true) + sum(costs, true);
      const material = sum(materials, false), labor = sum(costs.filter((c) => c.kind === 'NHAN_CONG'), false), overhead = sum(costs.filter((c) => c.kind === 'SAN_XUAT_CHUNG'), false);
      const total = opening + material + labor + overhead;
      const done = !!o.completeDate && o.completeDate < end;
      const produced = done ? n(o.producedQuantity) : 0;
      return {
        id: o.id, code: o.code, productCode: o.product.code, productName: o.product.name, quantity: n(o.quantity), produced, done, opening, material, labor, overhead,
        finished: done ? total : 0, closing: done ? 0 : total, unitCost: produced > 0 ? Math.round(total / produced) : 0,
      };
    });
    const year = month.slice(0, 4);
    const [openings, moves, pool] = await Promise.all([
      this.prisma.openingBalance.findMany({ where: { period: year, accountCode: { startsWith: '154' } } }),
      this.prisma.journalLine.aggregate({ where: { accountCode: { startsWith: '154' }, entry: { date: { gte: fromDay(`${year}-01-01`)!, lt: end } } }, _sum: { debit: true, credit: true } }),
      this.pool(this.prisma, month),
    ]);
    const ledger = Math.round(openings.reduce((s, o) => s + n(o.debit) - n(o.credit), 0) + n(moves._sum.debit) - n(moves._sum.credit));
    const wip = rows.reduce((s, r) => s + r.closing, 0), unallocated = pool.labor + pool.overhead;
    return { month, rows, balance: { ledger, wip, unallocated, difference: ledger - wip - unallocated } };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/cost-allocations')
export class CostAllocationsController {
  constructor(private readonly svc: CostAllocationsService) {}

  @RequirePermissions('accounting.view')
  @Get()
  overview(@Query('month') month = '') {
    return this.svc.overview(month);
  }

  @RequirePermissions('accounting.view')
  @Get('sheet')
  sheet(@Query('month') month = '') {
    return this.svc.sheet(month);
  }

  @RequirePermissions('accounting.manual')
  @Post()
  create(@Body() dto: CostAllocationDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/undo')
  @HttpCode(HttpStatus.OK)
  undo(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.undo(id, user);
  }
}
