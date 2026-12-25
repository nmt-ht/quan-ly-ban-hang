import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsNumber, IsPositive, Matches, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { ReceivablesService } from '../sales/receivables.service.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MESSAGE = { message: 'Ngày phải có dạng YYYY-MM-DD' };

export class CollectionLineDto {
  @Text(60) customerId!: string;
  @IsNumber() @IsPositive({ message: 'Số cần thu phải lớn hơn 0' }) amount!: number;
  @Matches(DAY, DAY_MESSAGE) planDate!: string;
  @OptionalText(60) assigneeId?: string;
  @OptionalText(300) note?: string;
}

export class CollectionPlanDto {
  @Matches(DAY, DAY_MESSAGE) fromDate!: string;
  @Matches(DAY, DAY_MESSAGE) toDate!: string;
  @OptionalText(300) note?: string;
  @IsArray() @ArrayMinSize(1, { message: 'Chọn ít nhất một khách cần thu.' }) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => CollectionLineDto) lines!: CollectionLineDto[];
}

export class CancelPlanDto {
  @OptionalText(300) reason?: string;
}

const INCLUDE = { lines: { include: { customer: { select: { code: true, name: true, phone: true } } }, orderBy: { sortOrder: 'asc' } } } as const satisfies Prisma.CollectionPlanInclude;
type Row = Prisma.CollectionPlanGetPayload<{ include: typeof INCLUDE }>;

/** Kế hoạch thu nợ (as MISA): chọn khách cần thu, số tiền, ngày và người phụ trách; số đã thu là các phiếu thu của khách trong khoảng ngày của kế hoạch, lập sau khi đưa khách vào kế hoạch. */
@Injectable()
export class CollectionPlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly receivables: ReceivablesService,
  ) {}

  private async toApi(plans: Row[]) {
    if (!plans.length) return [];
    const from = plans.reduce((m, p) => (p.fromDate < m ? p.fromDate : m), plans[0].fromDate);
    const to = plans.reduce((m, p) => (p.toDate > m ? p.toDate : m), plans[0].toDate);
    const receipts = await this.prisma.cashVoucher.findMany({
      where: { kind: 'THU', partnerType: 'KHACH_HANG', isCancelled: false, customerId: { in: [...new Set(plans.flatMap((p) => p.lines.map((l) => l.customerId)))] }, date: { gte: from, lte: to } },
      select: { customerId: true, date: true, amount: true, createdAt: true },
    });
    const byCustomer = new Map<string, typeof receipts>();
    for (const r of receipts) byCustomer.set(r.customerId!, [...(byCustomer.get(r.customerId!) ?? []), r]);
    return plans.map((p) => ({
      id: p.id, code: p.code, fromDate: toDay(p.fromDate)!, toDate: toDay(p.toDate)!, note: p.note, isCancelled: p.isCancelled, cancelReason: p.cancelReason, createdBy: p.createdByName,
      lines: p.lines.map((l) => ({
        customerId: l.customerId, code: l.customer.code, name: l.customer.name, phone: l.customer.phone, amount: l.amount.toNumber(), planDate: toDay(l.planDate)!,
        assigneeId: l.assigneeId, assigneeName: l.assigneeName, note: l.note,
        collected: (byCustomer.get(l.customerId) ?? []).filter((r) => r.date >= p.fromDate && r.date <= p.toDate && r.createdAt > l.createdAt).reduce((s, r) => s + r.amount.toNumber(), 0),
      })),
    }));
  }

  async list() {
    return this.toApi(await this.prisma.collectionPlan.findMany({ include: INCLUDE, orderBy: [{ fromDate: 'desc' }, { code: 'desc' }], take: 200 }));
  }

  private async one(tx: Prisma.TransactionClient, id: string): Promise<Row> {
    await tx.$queryRaw`SELECT "id" FROM "CollectionPlan" WHERE "id" = ${id} FOR UPDATE`;
    const p = await tx.collectionPlan.findUnique({ where: { id }, include: INCLUDE });
    if (!p) throw new NotFoundException('Không tìm thấy kế hoạch thu nợ.');
    if (p.isCancelled) throw new BadRequestException(`${p.code} đã huỷ.`);
    return p;
  }

  /** Khách có nợ quá hạn hoặc đến hạn đến hết ngày `to`, để đưa vào kế hoạch. */
  async suggest(to?: string) {
    const until = to || vnDay();
    if (!DAY.test(until)) throw new BadRequestException('Ngày phải có dạng YYYY-MM-DD');
    const today = vnDay();
    return (await this.receivables.rows(today)).flatMap((r) => {
      const due = r.items.filter((i) => i.dueDate <= until);
      const amount = due.reduce((s, i) => s + i.amount, 0);
      return amount > 0 ? [{ customerId: r.partnerId, code: r.code, name: r.name, balance: r.balance, overdue: r.overdue, due: amount, oldestDue: due[0].dueDate }] : [];
    }).sort((a, b) => a.oldestDue.localeCompare(b.oldestDue) || b.due - a.due);
  }

  private async lines(tx: Prisma.TransactionClient, dto: CollectionPlanDto) {
    if (dto.toDate < dto.fromDate) throw new BadRequestException('Đến ngày không được trước từ ngày.');
    if (new Set(dto.lines.map((l) => l.customerId)).size < dto.lines.length) throw new BadRequestException('Mỗi khách chỉ có một dòng trong kế hoạch.');
    const customers = new Map((await tx.customer.findMany({ where: { id: { in: dto.lines.map((l) => l.customerId) } }, select: { id: true, code: true } })).map((c) => [c.id, c.code]));
    const users = new Map((await tx.user.findMany({ where: { id: { in: dto.lines.flatMap((l) => l.assigneeId ?? []) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    return dto.lines.map((l, sortOrder) => {
      const code = customers.get(l.customerId);
      if (!code) throw new BadRequestException(`Dòng ${sortOrder + 1}: khách hàng không tồn tại.`);
      if (l.planDate < dto.fromDate || l.planDate > dto.toDate) throw new BadRequestException(`${code}: ngày thu phải nằm trong khoảng ngày của kế hoạch.`);
      if (l.assigneeId && !users.has(l.assigneeId)) throw new BadRequestException(`${code}: người phụ trách không tồn tại.`);
      return { sortOrder, customerId: l.customerId, amount: Math.round(l.amount), planDate: fromDay(l.planDate)!, assigneeId: l.assigneeId ?? null, assigneeName: l.assigneeId ? users.get(l.assigneeId)! : null, note: l.note ?? null };
    });
  }

  /** Lập mới, hoặc sửa cả kế hoạch (thay toàn bộ các dòng; khách đã có giữ mốc tính số đã thu). */
  async save(dto: CollectionPlanDto, user: AuthUser, id?: string) {
    const saved = await this.prisma.$transaction(async (tx) => {
      const old = id ? await this.one(tx, id) : null;
      const since = new Map(old?.lines.map((l) => [l.customerId, l.createdAt]));
      const lines = (await this.lines(tx, dto)).map((l) => ({ ...l, createdAt: since.get(l.customerId) }));
      const head = { fromDate: fromDay(dto.fromDate)!, toDate: fromDay(dto.toDate)!, note: dto.note ?? null };
      if (old) await tx.collectionPlanLine.deleteMany({ where: { planId: old.id } });
      const p = old
        ? await tx.collectionPlan.update({ where: { id: old.id }, data: { ...head, lines: { create: lines } }, include: INCLUDE })
        : await tx.collectionPlan.create({ data: { ...head, code: await this.sequences.nextCode('KTN', tx), createdById: user.id, createdByName: user.name, lines: { create: lines } }, include: INCLUDE });
      const dmy = (d: string) => d.split('-').reverse().join('/');
      await this.audit.log(tx, {
        action: old ? 'collection_plan.update' : 'collection_plan.create', entityType: 'CollectionPlan', entityId: p.id, entityCode: p.code, related: p.lines.map((l) => l.customer.code),
        summary: `${old ? 'Sửa' : 'Lập'} kế hoạch thu nợ ${p.code} (${dmy(dto.fromDate)} – ${dmy(dto.toDate)}): ${lines.length} khách, ${vnd(lines.reduce((s, l) => s + l.amount, 0))}`,
      });
      return p;
    });
    return (await this.toApi([saved]))[0];
  }

  async cancel(id: string, reason: string | undefined) {
    const p = await this.prisma.$transaction(async (tx) => {
      const old = await this.one(tx, id);
      const row = await tx.collectionPlan.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, { action: 'collection_plan.cancel', entityType: 'CollectionPlan', entityId: id, entityCode: old.code, summary: `Huỷ kế hoạch thu nợ ${old.code}${reason ? `: ${reason}` : ''}` });
      return row;
    });
    return (await this.toApi([p]))[0];
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('collection-plans')
export class CollectionPlansController {
  constructor(private readonly svc: CollectionPlansService) {}

  @RequirePermissions('debt.view')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions('debt.view')
  @Get('suggest')
  suggest(@Query('to') to?: string) {
    return this.svc.suggest(to?.trim() || undefined);
  }

  @RequirePermissions('debt.view', 'debt.remind')
  @Post()
  create(@Body() dto: CollectionPlanDto, @CurrentUser() user: AuthUser) {
    return this.svc.save(dto, user);
  }

  @RequirePermissions('debt.view', 'debt.remind')
  @Put(':id')
  update(@Param('id') id: string, @Body() dto: CollectionPlanDto, @CurrentUser() user: AuthUser) {
    return this.svc.save(dto, user, id);
  }

  @RequirePermissions('debt.view', 'debt.remind')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelPlanDto) {
    return this.svc.cancel(id, dto.reason);
  }
}
