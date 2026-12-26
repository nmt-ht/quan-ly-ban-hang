import {
  BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards,
} from '@nestjs/common';
import { IsIn, IsInt, IsNumber, IsOptional, IsPositive, Matches, Min } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { assertMonthOpen, documentDay } from '../../common/period-lock.js';
import { LedgerService } from './ledger.service.js';
import { TRANSFER_ORDER, placeAt } from './asset-place.js';

const r0 = (n: number) => Math.round(n);
const FUNDING = ['153', '111', '112', '331'] as const;

const dmy = (p: string) => p.split('-').reverse().join('/');

export class PrepaidItemDto {
  @Text(200) name!: string;
  @IsNumber() @IsPositive({ message: 'Giá trị phải lớn hơn 0' }) cost!: number;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) startDate!: string;
  @IsInt() @Min(1, { message: 'Số tháng phân bổ phải ≥ 1' }) allocationMonths!: number;
  @OptionalText(10) expenseAccount?: string;
  @IsOptional() @IsIn(FUNDING as unknown as string[], { message: 'TK đối ứng phải là 153, 111, 112 hoặc 331' }) fundingAccount?: string;
  @OptionalText(120) department?: string;
  @IsOptional() @IsInt() @Min(1, { message: 'Số lượng phải từ 1' }) quantity?: number;
  @OptionalText(300) note?: string;
}

export class WriteOffDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(300) reason!: string;
  /** TK nhận phần chưa phân bổ; bỏ trống = TK chi phí của công cụ. */
  @OptionalText(10) accountCode?: string;
  /** Số lượng ghi giảm; bỏ trống = tất cả. */
  @IsOptional() @IsInt() @Min(1, { message: 'Số lượng phải từ 1' }) quantity?: number;
}

export class AllocateDto {
  @Matches(/^\d{4}-\d{2}$/, { message: 'Kỳ phải có dạng YYYY-MM' }) period!: string;
}

/**
 * Công cụ dụng cụ / chi phí trả trước. Ghi nhận: Nợ 242 / Có TK đối ứng (mặc định 153 — xuất CCDC từ kho).
 * Phân bổ hằng tháng: Nợ 642/627/641 / Có 242. Chỉ ghi sổ khi sổ cái đã bật tại ngày liên quan.
 */
@Injectable()
export class PrepaidItemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    const items = await this.prisma.prepaidItem.findMany({ orderBy: { code: 'asc' }, include: { writeOffs: { where: { isCancelled: false }, orderBy: { createdAt: 'desc' } } } });
    return items.map((i) => {
      const cost = i.cost.toNumber(), allocated = i.allocated.toNumber();
      return {
        id: i.id, code: i.code, name: i.name, cost, allocated, remaining: i.status === 'DA_GIAM' ? 0 : cost - allocated,
        startDate: toDay(i.startDate), allocationMonths: i.allocationMonths, monthly: r0(cost / i.allocationMonths),
        expenseAccount: i.expenseAccount, fundingAccount: i.fundingAccount, status: i.status, department: i.department, quantity: i.quantity, note: i.note,
        writeOffs: i.writeOffs.map((w) => ({ date: toDay(w.date), reason: w.reason, amount: w.amount.toNumber(), accountCode: w.accountCode, quantity: w.quantity })),
      };
    });
  }

  async create(dto: PrepaidItemDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const funding = dto.fundingAccount || '153';
      const expenseAccount = dto.expenseAccount || '642';
      await this.ledger.assertPostable(tx, [expenseAccount, funding]);
      const code = await this.sequences.nextCode('CC', tx);
      const item = await tx.prepaidItem.create({
        data: {
          code, name: dto.name, cost: dto.cost, startDate: fromDay(dto.startDate)!, allocationMonths: dto.allocationMonths,
          expenseAccount, fundingAccount: funding, department: dto.department ?? null, quantity: dto.quantity ?? 1, note: dto.note ?? null, createdById: user.id,
        },
      });
      // Ghi nhận vào chi phí trả trước: Nợ 242 / Có TK đối ứng.
      if (await this.ledger.isLedgerActive(tx, dto.startDate)) {
        await this.ledger.postEntry(tx, {
          date: dto.startDate, source: 'MANUAL', refType: 'PrepaidItem', refId: item.id, createdById: user.id,
          description: `Ghi nhận công cụ dụng cụ ${code} ${dto.name}`,
          lines: [{ accountCode: '242', debit: dto.cost }, { accountCode: funding, credit: dto.cost }],
        });
      }
      await this.audit.log(tx, {
        action: 'prepaid_item.create', entityType: 'PrepaidItem', entityId: item.id, entityCode: code,
        summary: `Thêm CCDC ${code} ${dto.name}: ${vnd(dto.cost)}, phân bổ ${dto.allocationMonths} tháng`,
      });
      return item;
    });
  }

  /**
   * Ghi giảm (hỏng, mất, thanh lý): phần chưa phân bổ của số lượng ghi giảm vào chi phí một lần. Ghi giảm hết thì công cụ thôi phân bổ; ghi giảm một
   * phần thì giá trị và số đã phân bổ của phần đó rời khỏi công cụ, phần còn lại phân bổ tiếp. Đã phân bổ hết thì chỉ giảm số lượng, không có bút toán.
   */
  async writeOff(id: string, dto: WriteOffDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PrepaidItem" WHERE "id" = ${id} FOR UPDATE`;
      const i = await tx.prepaidItem.findUnique({ where: { id }, include: { allocations: { orderBy: { period: 'desc' }, take: 1 } } });
      if (!i) throw new NotFoundException('Không tìm thấy công cụ dụng cụ.');
      if (i.status === 'DA_GIAM') throw new BadRequestException(`${i.code} đã ghi giảm.`);
      const quantity = dto.quantity ?? i.quantity, part = quantity < i.quantity;
      if (quantity > i.quantity) throw new BadRequestException(`${i.code} chỉ còn ${i.quantity}, không ghi giảm ${quantity} được.`);
      const day = await documentDay(tx, dto.date, `Ghi giảm ${i.code}`, [['ngày bắt đầu phân bổ', toDay(i.startDate)]]);
      const last = i.allocations[0]?.period;
      if (last && last > day.slice(0, 7)) throw new BadRequestException(`${i.code} đã phân bổ đến tháng ${last.split('-').reverse().join('/')}: chọn ngày ghi giảm từ tháng đó trở đi.`);
      const accountCode = dto.accountCode || i.expenseAccount;
      await this.ledger.assertPostable(tx, [accountCode]);
      const cost = i.cost.toNumber(), allocated = i.allocated.toNumber(), share = (value: number) => r0((value * quantity) / i.quantity);
      const costOff = part ? share(cost) : 0, allocatedOff = part ? share(allocated) : 0;
      const amount = part ? costOff - allocatedOff : cost - allocated;
      const w = await tx.prepaidWriteOff.create({
        data: { itemId: id, date: fromDay(day)!, reason: dto.reason, amount, accountCode, quantity: part ? quantity : null, costOff, allocatedOff, afterPeriod: last ?? null, createdById: user.id, createdByName: user.name },
      });
      await tx.prepaidItem.update({ where: { id }, data: part ? { quantity: i.quantity - quantity, cost: cost - costOff, allocated: allocated - allocatedOff } : { status: 'DA_GIAM' } });
      if (amount && await this.ledger.isLedgerActive(tx, day)) {
        await this.ledger.postEntry(tx, {
          date: day, source: 'ASSET', refType: 'PrepaidWriteOff', refId: w.id, createdById: user.id, description: `Ghi giảm công cụ dụng cụ ${i.code} ${i.name}: ${dto.reason}`,
          lines: [{ accountCode, debit: amount }, { accountCode: '242', credit: amount }],
        });
      }
      await this.audit.log(tx, { action: 'prepaid_item.write_off', entityType: 'PrepaidItem', entityId: id, entityCode: i.code, summary: `Ghi giảm CCDC ${i.code} ${i.name}${part ? ` ${quantity}/${i.quantity}` : ''}: ${vnd(amount)} vào TK ${accountCode} · ${dto.reason}` });
      return { id: w.id, amount };
    });
  }

  async undoWriteOff(id: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PrepaidItem" WHERE "id" = ${id} FOR UPDATE`;
      const w = await tx.prepaidWriteOff.findFirst({ where: { itemId: id, isCancelled: false }, orderBy: { createdAt: 'desc' }, include: { item: true } });
      if (!w) throw new BadRequestException('Công cụ dụng cụ này chưa ghi giảm.');
      const day = await documentDay(tx, toDay(w.date)!, `Huỷ ghi giảm ${w.item.code}`);
      await this.ledger.reverseEntriesFor(tx, 'PrepaidWriteOff', w.id, { date: day, createdById: user.id, description: `Huỷ ghi giảm công cụ dụng cụ ${w.item.code}` });
      await tx.prepaidWriteOff.update({ where: { id: w.id }, data: { isCancelled: true, cancelledAt: new Date() } });
      const cost = w.item.cost.toNumber() + w.costOff.toNumber(), allocated = w.item.allocated.toNumber() + w.allocatedOff.toNumber();
      await tx.prepaidItem.update({ where: { id }, data: { cost, allocated, quantity: { increment: w.quantity ?? 0 }, status: allocated < cost ? 'DANG_PHAN_BO' : 'HET_PHAN_BO' } });
      await this.audit.log(tx, { action: 'prepaid_item.write_off_undo', entityType: 'PrepaidItem', entityId: id, entityCode: w.item.code, summary: `Huỷ ghi giảm CCDC ${w.item.code} (${vnd(w.amount)})` });
      return { ok: true };
    });
  }

  /** Phân bổ cho một tháng (YYYY-MM): một bút toán gộp, chống phân bổ trùng, không phân bổ trước ngày bắt đầu. */
  async allocate(period: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const date = await assertMonthOpen(tx, period, 'Phân bổ công cụ');
      await tx.$queryRaw`SELECT "id" FROM "PrepaidItem" ORDER BY "id" FOR UPDATE`; // không chạy xen với ghi giảm hay lần phân bổ khác
      const items = await tx.prepaidItem.findMany({ where: { status: 'DANG_PHAN_BO' }, include: { transfers: { where: { isCancelled: false }, orderBy: TRANSFER_ORDER } } });
      const byAccount = new Map<string, number>();
      let total = 0, count = 0;
      for (const i of items) {
        if (toDay(i.startDate)!.slice(0, 7) > period) continue; // chưa tới tháng bắt đầu phân bổ
        const cost = i.cost.toNumber(), allocated = i.allocated.toNumber();
        const remaining = cost - allocated;
        if (remaining <= 0) continue;
        if (await tx.prepaidAllocation.findUnique({ where: { itemId_period: { itemId: i.id, period } } })) continue;
        const amount = Math.min(r0(cost / i.allocationMonths), remaining);
        if (amount <= 0) continue;
        await tx.prepaidAllocation.create({ data: { itemId: i.id, period, amount } });
        const done = allocated + amount >= cost;
        await tx.prepaidItem.update({ where: { id: i.id }, data: { allocated: allocated + amount, status: done ? 'HET_PHAN_BO' : 'DANG_PHAN_BO' } });
        const { account } = placeAt(i, i.transfers, date); // TK chi phí của bộ phận đang giữ công cụ vào cuối tháng đó
        byAccount.set(account, (byAccount.get(account) ?? 0) + amount);
        total += amount;
        count++;
      }
      if (total > 0 && (await this.ledger.isLedgerActive(tx, date))) {
        const lines: { accountCode: string; debit?: number; credit?: number }[] = [...byAccount].map(([accountCode, debit]) => ({ accountCode, debit }));
        lines.push({ accountCode: '242', credit: total });
        await this.ledger.postEntry(tx, {
          date, source: 'MANUAL', refType: 'PrepaidAllocation', refId: period, createdById: user.id,
          description: `Phân bổ công cụ dụng cụ kỳ ${period}`, lines,
        });
      }
      if (total > 0) {
        await this.audit.log(tx, { action: 'prepaid_item.allocate', entityType: 'PrepaidItem', entityId: period, summary: `Phân bổ CCDC kỳ ${period}: ${count} khoản, ${vnd(total)}` });
      }
      return { period, total, count };
    });
  }

  /** Huỷ phân bổ của một tháng (tháng gần nhất trước): số đã phân bổ giảm lại, bút toán được đảo, tháng đó phân bổ lại được. */
  async undoAllocation(period: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const date = await assertMonthOpen(tx, period, 'Huỷ phân bổ công cụ', true);
      await tx.$queryRaw`SELECT "id" FROM "PrepaidItem" ORDER BY "id" FOR UPDATE`;
      const rows = await tx.prepaidAllocation.findMany({ where: { period }, include: { item: { select: { code: true, writeOffs: { where: { isCancelled: false, OR: [{ afterPeriod: { gte: period } }, { quantity: null }] }, select: { id: true } } } } } });
      if (!rows.length) throw new BadRequestException(`Tháng ${dmy(period)} chưa phân bổ.`);
      const later = await tx.prepaidAllocation.findFirst({ where: { period: { gt: period } }, orderBy: { period: 'desc' }, select: { period: true } });
      if (later) throw new BadRequestException(`Đã phân bổ tháng ${dmy(later.period)}: huỷ tháng đó trước.`);
      const gone = rows.find((r) => r.item.writeOffs.length);
      if (gone) throw new BadRequestException(`${gone.item.code} đã ghi giảm theo số phân bổ này: huỷ ghi giảm trước.`);
      for (const r of rows) await tx.prepaidItem.update({ where: { id: r.itemId }, data: { allocated: { decrement: r.amount }, status: 'DANG_PHAN_BO' } });
      await tx.prepaidAllocation.deleteMany({ where: { period } });
      await this.ledger.clearEntriesFor(tx, 'PrepaidAllocation', period, { date, createdById: user.id, description: `Huỷ phân bổ công cụ dụng cụ kỳ ${period}` });
      const total = rows.reduce((s, r) => s + r.amount.toNumber(), 0);
      await this.audit.log(tx, { action: 'prepaid_item.allocate_undo', entityType: 'PrepaidItem', entityId: period, summary: `Huỷ phân bổ CCDC kỳ ${period}: ${rows.length} khoản, ${vnd(total)}` });
      return { period, total, count: rows.length };
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/prepaid')
export class PrepaidItemsController {
  constructor(private readonly svc: PrepaidItemsService) {}

  @RequirePermissions('accounting.view')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions('accounting.manage_account')
  @Post()
  create(@Body() dto: PrepaidItemDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/write-off')
  @HttpCode(HttpStatus.OK)
  writeOff(@Param('id') id: string, @Body() dto: WriteOffDto, @CurrentUser() user: AuthUser) {
    return this.svc.writeOff(id, dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/write-off/undo')
  @HttpCode(HttpStatus.OK)
  undoWriteOff(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.undoWriteOff(id, user);
  }

  @RequirePermissions('accounting.manual')
  @Post('allocate')
  @HttpCode(HttpStatus.OK)
  allocate(@Body() dto: AllocateDto, @CurrentUser() user: AuthUser) {
    if (!dto?.period) throw new BadRequestException('Thiếu kỳ phân bổ.');
    return this.svc.allocate(dto.period, user);
  }

  @RequirePermissions('accounting.manual')
  @Post('allocate/undo')
  @HttpCode(HttpStatus.OK)
  undoAllocation(@Body() dto: AllocateDto, @CurrentUser() user: AuthUser) {
    return this.svc.undoAllocation(dto.period, user);
  }
}
