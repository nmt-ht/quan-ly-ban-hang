import { BadRequestException, Body, Controller, Get, Injectable, NotFoundException, Param, Patch, Put, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsInt, IsNumber, IsPositive, Matches, Max, Min, ValidateNested } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { RequirePermissions } from '../../auth/permissions.decorator.js';
import { AuditService } from '../../audit/audit.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { allocate, type MaterialDemand } from './material-needs.rules.js';
import { linesNeedingLsx, round4 } from './sales-order.rules.js';
import { HORIZON, byPriority, planJobs, remainingOf, teamKey, workingDays, type PlanJob } from './production-schedule.rules.js';

const DEFAULT_WORKDAYS = [1, 2, 3, 4, 5, 6];
/** Số ngày làm việc hiện trên lịch của tổ. */
const BOARD_DAYS = 12;
const round1 = (n: number) => Math.round(n * 10) / 10;

export class TeamDto {
  @Text(80) name!: string;
  @IsInt({ message: 'Số người phải là số nguyên' }) @Min(1, { message: 'Số người ít nhất là 1' }) @Max(10_000) workers!: number;
  @IsNumber() @IsPositive({ message: 'Giờ làm mỗi ngày phải lớn hơn 0' }) @Max(24, { message: 'Giờ làm mỗi ngày tối đa 24' }) hours!: number;
}
export class HolidayDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @OptionalText(120) name?: string;
}
export class CapacityDto {
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => TeamDto) teams!: TeamDto[];
  @IsArray() @ArrayMinSize(1, { message: 'Chọn ít nhất một ngày làm việc trong tuần' }) @ArrayUnique() @IsInt({ each: true }) @Min(1, { each: true }) @Max(7, { each: true }) workdays!: number[];
  @IsArray() @ArrayMaxSize(400) @ValidateNested({ each: true }) @Type(() => HolidayDto) holidays!: HolidayDto[];
}
export class UrgentDto {
  @IsBoolean() urgent!: boolean;
}

/** Lịch sản xuất: lệnh đang mở bao giờ xong theo năng lực từng tổ, tổ nào kín việc, và hẹn ngày cho đơn mới. */
@Injectable()
export class ProductionScheduleService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async capacity() {
    const [teams, cal, holidays, routed, open] = await Promise.all([
      this.prisma.productionTeam.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.workshopCalendar.findUnique({ where: { id: 1 } }),
      this.prisma.workshopHoliday.findMany({ orderBy: { date: 'asc' } }),
      this.prisma.productStep.findMany({ where: { team: { not: null } }, distinct: ['team'], select: { team: true } }),
      this.prisma.productionStep.findMany({ where: { team: { not: null }, order: { status: { in: ['NHAP', 'DANG_SAN_XUAT'] } } }, distinct: ['team'], select: { team: true } }),
    ]);
    const known = new Set(teams.map((t) => teamKey(t.name)));
    const missing = new Map([...routed, ...open].flatMap(({ team }) => (team && teamKey(team) && !known.has(teamKey(team)) ? [[teamKey(team), team.trim()] as const] : [])));
    return {
      teams: teams.map((t) => ({ name: t.name, workers: t.workers, hours: t.hours.toNumber() })),
      /** Tổ có tên trong công đoạn mà chưa khai năng lực. */
      missing: [...missing.values()].sort((a, b) => a.localeCompare(b, 'vi')),
      workdays: cal?.workdays ?? DEFAULT_WORKDAYS,
      holidays: holidays.map((h) => ({ date: toDay(h.date)!, name: h.name })),
    };
  }

  async saveCapacity(dto: CapacityDto) {
    const twice = <T>(l: T[]) => l.find((x, i) => l.indexOf(x) !== i);
    const team = twice(dto.teams.map((t) => teamKey(t.name)));
    if (team) throw new BadRequestException(`Tổ "${dto.teams.find((t) => teamKey(t.name) === team)!.name}" khai hai lần.`);
    if (dto.holidays.some((h) => toDay(fromDay(h.date)) !== h.date)) throw new BadRequestException('Ngày nghỉ không hợp lệ.');
    const day = twice(dto.holidays.map((h) => h.date));
    if (day) throw new BadRequestException(`Ngày nghỉ ${day.split('-').reverse().join('/')} khai hai lần.`);
    const workdays = [...dto.workdays].sort((a, b) => a - b);
    await this.prisma.$transaction(async (tx) => {
      // Khoá dòng lịch: hai người lưu cùng lúc thì lần lượt, không trộn hai danh sách tổ.
      await tx.workshopCalendar.upsert({ where: { id: 1 }, create: { id: 1, workdays }, update: { workdays } });
      await tx.productionTeam.deleteMany();
      await tx.productionTeam.createMany({ data: dto.teams });
      await tx.workshopHoliday.deleteMany();
      await tx.workshopHoliday.createMany({ data: dto.holidays.map((h) => ({ date: fromDay(h.date)!, name: h.name ?? '' })) });
      await this.audit.log(tx, {
        action: 'production.capacity', entityType: 'ProductionTeam', entityId: '1', entityCode: 'NANG-LUC',
        summary: `Năng lực xưởng: ${dto.teams.map((t) => `${t.name} ${t.workers} người × ${t.hours} giờ`).join(', ') || 'chưa khai tổ'}; ${workdays.length} ngày/tuần, ${dto.holidays.length} ngày nghỉ`,
      });
    });
    return this.capacity();
  }

  async setUrgent(id: string, urgent: boolean) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ProductionOrder" WHERE "id" = ${id} FOR UPDATE`;
      const x = await tx.productionOrder.findUnique({ where: { id }, select: { code: true, status: true, urgent: true } });
      if (!x) throw new NotFoundException('Không tìm thấy lệnh sản xuất');
      if (x.status !== 'NHAP' && x.status !== 'DANG_SAN_XUAT') throw new BadRequestException('Lệnh này đã xong hoặc đã huỷ.');
      if (x.urgent === urgent) return;
      await tx.productionOrder.update({ where: { id }, data: { urgent } });
      await this.audit.log(tx, { action: 'production_order.urgent', entityType: 'ProductionOrder', entityId: id, entityCode: x.code, summary: `${x.code}: ${urgent ? 'đánh dấu làm gấp' : 'bỏ làm gấp'}` });
    });
    return this.schedule();
  }

  async schedule() {
    const { rows, jobs, days, capacity, teams, materials, products } = await this.load();
    const plan = planJobs(jobs, capacity, days);
    const planned = new Map(plan.jobs.map((p) => [p.id, p]));
    const shown = days.slice(0, BOARD_DAYS);
    const codeOf = new Map(rows.map((x) => [x.id, x]));
    // Tổ chưa khai năng lực không có trong lịch của tổ; màn hình nhắc riêng.
    const teamRows = teams.map((t) => {
      const slots = plan.slots.filter((s) => teamKey(s.team) === teamKey(t.name));
      return {
        name: t.name, capacity: round1(t.workers * t.hours.toNumber()), backlog: round1(slots.reduce((n, s) => n + s.hours, 0)),
        busyUntil: slots.reduce<string | null>((m, s) => (!m || s.day > m ? s.day : m), null),
        days: shown.map((day) => {
          const list = slots.filter((s) => s.day === day);
          return { hours: round1(list.reduce((n, s) => n + s.hours, 0)), jobs: list.map((s) => ({ orderId: s.jobId, code: codeOf.get(s.jobId)!.code, productName: codeOf.get(s.jobId)!.product.name, step: s.step, hours: round1(s.hours) })) };
        }),
      };
    });
    // Lệnh đang làm đã xuất vật tư lúc bắt đầu nên không còn trong danh sách.
    const materialOf = (id: string) => {
      const m = materials.find((r) => r.id === id);
      return m && { status: m.status, ready: m.ready, missing: m.lines.filter((l) => l.short > 0 || l.undated > 0).map((l) => ({ code: products.get(l.productId)!.code, name: products.get(l.productId)!.name, unit: products.get(l.productId)!.baseUnit, short: l.short, undated: l.undated })) };
    };
    const info = (x: (typeof rows)[number]) => ({
      id: x.id, code: x.code, status: x.status, urgent: x.urgent, productName: x.product.name, unit: x.product.baseUnit, quantity: x.quantity.toNumber(),
      customerName: x.sourceOrder.customer.name, neededByDate: toDay(x.sourceOrder.neededByDate),
      material: materialOf(x.id),
    });
    return {
      today: vnDay(), days: shown, teams: teamRows,
      orders: [...jobs].sort(byPriority).map((j) => { const { id: _i, ...p } = planned.get(j.id)!; return { ...info(codeOf.get(j.id)!), ...p, steps: p.steps.map((s) => ({ ...s, hours: round1(s.hours) })) }; }),
      withoutSteps: rows.filter((x) => !x.steps.length).map(info),
    };
  }

  /** Nhận thêm một đơn hôm nay thì bao giờ làm xong: xếp sau việc đang có, hoặc chen lên trước. */
  async estimate(productId: string, quantity: number) {
    if (!(Number.isFinite(quantity) && quantity > 0)) throw new BadRequestException('Nhập số lượng lớn hơn 0.');
    const product = await this.prisma.product.findUnique({ where: { id: productId }, select: { name: true, baseUnit: true, steps: { orderBy: { sortOrder: 'asc' } } } });
    if (!product) throw new NotFoundException('Không tìm thấy mặt hàng');
    if (!product.steps.length) throw new BadRequestException(`${product.name} chưa khai quy trình sản xuất nên chưa tính được ngày xong.`);
    const { rows, jobs, days, capacity } = await this.load();
    const extra: PlanJob = {
      id: 'new', code: '', quantity, urgent: false, needed: null,
      steps: product.steps.map((s) => ({ name: s.name, team: s.team, remaining: quantity, minutes: s.minutes.toNumber(), days: s.days })),
    };
    // Không hẹn ngày thì xếp sau cùng; làm gấp thì đứng đầu cả các lệnh gấp khác.
    const before = planJobs([...jobs, { ...extra, code: '\uffff' }], capacity, days).jobs;
    const after = planJobs([...jobs, { ...extra, urgent: true, needed: '0000-01-01' }], capacity, days).jobs;
    const pick = (l: typeof before) => { const p = l.find((x) => x.id === 'new')!; return { finish: p.finish, gaps: p.gaps, heldBy: p.heldBy, steps: p.steps.map((s) => ({ ...s, hours: round1(s.hours) })) }; };
    const was = new Map(before.map((p) => [p.id, p]));
    return {
      productName: product.name, unit: product.baseUnit, quantity, openOrders: jobs.length, withoutSteps: rows.filter((x) => !x.steps.length).length,
      normal: pick(before),
      urgent: {
        ...pick(after),
        /** Lệnh đang kịp hẹn mà chen vào thì thành trễ. */
        madeLate: after.filter((p) => p.id !== 'new' && p.late && !was.get(p.id)!.late).map((p) => {
          const x = rows.find((r) => r.id === p.id)!;
          return { id: x.id, code: x.code, customerName: x.sourceOrder.customer.name, neededByDate: toDay(x.sourceOrder.neededByDate), finish: p.finish };
        }),
      },
    };
  }

  /**
   * Lệnh đang mở, năng lực, và vật tư chia cho từng lệnh chưa bắt đầu theo thứ tự ưu tiên. `withOrders`: tính thêm các dòng thành phẩm của đơn bán
   * chưa lập lệnh như thể đã lập, theo định mức và quy trình hiện tại.
   */
  async load(withOrders = false) {
    const [rows, teams, cal, holidays, waiting] = await Promise.all([
      this.prisma.productionOrder.findMany({
        where: { status: { in: ['NHAP', 'DANG_SAN_XUAT'] } }, orderBy: { code: 'asc' },
        include: {
          steps: { orderBy: { sortOrder: 'asc' }, include: { entries: { select: { quantity: true, scrap: true } } } },
          product: { select: { name: true, baseUnit: true, steps: { select: { name: true, minutes: true } } } },
          sourceOrder: { select: { neededByDate: true, customer: { select: { name: true } } } },
        },
      }),
      this.prisma.productionTeam.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.workshopCalendar.findUnique({ where: { id: 1 } }),
      this.prisma.workshopHoliday.findMany(),
      withOrders
        ? this.prisma.salesOrder.findMany({
            where: { status: { in: ['CHO_SAN_XUAT', 'DANG_SAN_XUAT'] }, closedDate: null }, orderBy: { code: 'asc' },
            include: { customer: { select: { name: true } }, lines: { orderBy: { sortOrder: 'asc' }, include: { product: { select: { name: true, type: true, steps: { orderBy: { sortOrder: 'asc' } } } } } }, productionOrders: { select: { productId: true, status: true } } },
          })
        : [],
    ]);
    const orderJobs = rows.map((x): PlanJob => {
      const quantity = x.quantity.toNumber();
      const left = remainingOf(quantity, x.steps.map((s) => ({ done: s.entries.reduce((n, e) => n + e.quantity.toNumber(), 0), scrap: s.entries.reduce((n, e) => n + e.scrap.toNumber(), 0) })));
      // Lệnh lập trước khi có định mức: lấy phút công của công đoạn cùng tên trong quy trình hiện tại.
      const routed = new Map(x.product.steps.map((s) => [s.name, s.minutes.toNumber()]));
      return {
        id: x.id, code: x.code, quantity, urgent: x.urgent, needed: toDay(x.sourceOrder.neededByDate),
        steps: x.steps.map((s, i) => ({ name: s.name, team: s.team, remaining: left[i], minutes: s.minutes.toNumber() || (routed.get(s.name) ?? 0), days: s.days })),
      };
    });
    // Dòng bán chưa có lệnh: việc tạm, chỉ để tính vật tư và chỗ trong lịch.
    const pending = waiting.flatMap((o) => linesNeedingLsx(
      { status: o.status, receivedValue: 0, lines: o.lines.map((l) => ({ productId: l.productId, receivedQuantity: l.receivedQuantity.toNumber() })) }, o.productionOrders, (id) => o.lines.some((l) => l.productId === id && l.product.type === 'THANH_PHAM'),
    ).map((i) => {
      const l = o.lines[i], quantity = round4(l.quantity.toNumber() * l.ratioToBase.toNumber());
      return {
        orderId: o.id, productId: l.productId, productName: l.product.name, customerName: o.customer.name,
        job: { id: l.id, code: o.code, quantity, urgent: false, needed: toDay(o.neededByDate), steps: l.product.steps.map((s) => ({ name: s.name, team: s.team, remaining: quantity, minutes: s.minutes.toNumber(), days: s.days })) } satisfies PlanJob,
      };
    }));

    // Lệnh đã bắt đầu thì vật tư đã xuất kho; chỉ lệnh Nháp và dòng chưa lập lệnh còn cần.
    const drafts = rows.flatMap((x, i) => (x.status === 'NHAP' ? [{ job: orderJobs[i], productId: x.productId, snapshot: x.bomSnapshot }] : []));
    const needing = [...drafts, ...pending.map((p) => ({ job: p.job, productId: p.productId, snapshot: null }))].sort((a, b) => byPriority(a.job, b.job));
    const boms = await this.prisma.bomLine.findMany({ where: { finishedProductId: { in: [...new Set(needing.map((n) => n.productId))] } } });
    const bomOf = (n: (typeof needing)[number]) => {
      const snap = Array.isArray(n.snapshot) ? (n.snapshot as { componentId: string; quantityPerUnit: number }[]) : [];
      return snap.length ? snap.map((b) => ({ id: b.componentId, per: Number(b.quantityPerUnit) })) : boms.filter((b) => b.finishedProductId === n.productId).map((b) => ({ id: b.componentId, per: b.quantityPerUnit.toNumber() }));
    };
    const parts = needing.map((n) => ({ id: n.job.id, quantity: n.job.quantity, bom: bomOf(n) }));
    const ids = [...new Set(parts.flatMap((p) => p.bom.map((b) => b.id)))];
    const [components, levels, buying] = await Promise.all([
      this.prisma.product.findMany({ where: { id: { in: ids }, type: { not: 'DICH_VU' } }, select: { id: true, code: true, name: true, type: true, baseUnit: true, minStock: true, defaultWarehouseId: true } }),
      this.prisma.stockLevel.findMany({ where: { productId: { in: ids } } }),
      this.prisma.purchaseOrderLine.findMany({
        where: { productId: { in: ids }, order: { status: { in: ['NHAP', 'DA_GUI_NCC', 'NHAN_MOT_PHAN'] } } },
        select: { productId: true, quantity: true, receivedQuantity: true, ratioToBase: true, order: { select: { id: true, code: true, status: true, expectedDate: true } } },
      }),
    ]);
    const products = new Map(components.map((p) => [p.id, p]));
    const demands = parts.map((p): MaterialDemand => {
      const needs = new Map<string, number>();
      for (const b of p.bom) if (products.has(b.id) && b.per > 0) needs.set(b.id, round4((needs.get(b.id) ?? 0) + b.per * p.quantity));
      return { id: p.id, needs };
    });
    const today = vnDay();
    const incoming = buying.map((l) => {
      const expected = toDay(l.order.expectedDate);
      return {
        productId: l.productId, quantity: round4(Math.max(0, l.quantity.toNumber() - l.receivedQuantity.toNumber()) * l.ratioToBase.toNumber()),
        orderId: l.order.id, code: l.order.code, draft: l.order.status === 'NHAP', expectedDate: expected,
        // Đơn nháp chưa gửi hoặc đã quá hẹn mà chưa về: không dựa vào ngày đó được.
        date: l.order.status !== 'NHAP' && expected && expected >= today ? expected : null,
      };
    }).filter((i) => i.quantity > 0);
    const stock = new Map<string, number>();
    for (const l of levels) stock.set(l.productId, round4((stock.get(l.productId) ?? 0) + l.quantity.toNumber()));
    const materials = allocate(demands, stock, incoming);
    const ready = new Map(materials.map((m) => [m.id, m.ready]));
    const jobs = [...orderJobs, ...pending.map((p) => p.job)].filter((j) => j.steps.length).map((j): PlanJob => ({ ...j, notBefore: ready.get(j.id) ?? null }));
    return {
      rows, pending, materials, products, levels, stock, incoming, jobs, teams, capacity: new Map(teams.map((t) => [teamKey(t.name), t.workers * t.hours.toNumber()])),
      days: workingDays(vnDay(), HORIZON, { workdays: cal?.workdays ?? DEFAULT_WORKDAYS, holidays: new Set(holidays.map((h) => toDay(h.date)!)) }),
    };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller()
export class ProductionScheduleController {
  constructor(private readonly svc: ProductionScheduleService) {}

  @RequirePermissions('production.view')
  @Get('production-schedule')
  schedule() {
    return this.svc.schedule();
  }

  @RequirePermissions('production.view')
  @Get('production-schedule/estimate')
  estimate(@Query('productId') productId = '', @Query('quantity') quantity = '') {
    return this.svc.estimate(productId, Number(quantity));
  }

  @RequirePermissions('production.view')
  @Get('production-capacity')
  capacity() {
    return this.svc.capacity();
  }

  @RequirePermissions('bom.manage')
  @Put('production-capacity')
  saveCapacity(@Body() dto: CapacityDto) {
    return this.svc.saveCapacity(dto);
  }

  @RequirePermissions('production.approve')
  @Patch('production-orders/:id/urgent')
  setUrgent(@Param('id') id: string, @Body() dto: UrgentDto) {
    return this.svc.setUrgent(id, dto.urgent);
  }
}
