import {
  BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, Post, UseGuards,
} from '@nestjs/common';
import { IsInt, IsNumber, IsOptional, IsPositive, Matches, Min } from 'class-validator';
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
import { assertMonthOpen } from '../../common/period-lock.js';
import { LedgerService } from './ledger.service.js';
import { TRANSFER_ORDER, placeAt } from './asset-place.js';
import { monthlyOf, monthsLeft } from './asset-adjustment.rules.js';
import { valueOf } from './asset-adjustments.js';

const dmy = (p: string) => p.split('-').reverse().join('/');

export class FixedAssetDto {
  @Text(200) name!: string;
  @IsNumber() @IsPositive({ message: 'Nguyên giá phải lớn hơn 0' }) cost!: number;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) usageStartDate!: string;
  @IsInt() @Min(1, { message: 'Số tháng khấu hao phải ≥ 1' }) usefulLifeMonths!: number;
  /** Hao mòn luỹ kế trước khi khai báo trên phần mềm (tài sản đã dùng từ trước). */
  @IsOptional() @IsNumber() @Min(0, { message: 'Hao mòn đã trích không được âm' }) openingAccumulated?: number;
  @OptionalText(10) expenseAccount?: string;
  @OptionalText(120) department?: string;
  @OptionalText(300) note?: string;
}

export class DepreciateDto {
  @Matches(/^\d{4}-\d{2}$/, { message: 'Kỳ phải có dạng YYYY-MM' }) period!: string;
}

/** Tài sản cố định + khấu hao đường thẳng. Khấu hao: Nợ 642/627/641 / Có 214 (hao mòn). */
@Injectable()
export class FixedAssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    const assets = await this.prisma.fixedAsset.findMany({
      orderBy: { code: 'asc' },
      include: { disposals: { where: { isCancelled: false }, include: { voucher: { select: { code: true } } } }, depreciations: { orderBy: { period: 'desc' }, take: 1, select: { period: true } } },
    });
    return assets.map((a) => {
      const d = a.disposals[0];
      const cost = a.cost.toNumber(), accumulated = a.accumulated.toNumber();
      return {
        id: a.id, code: a.code, name: a.name, cost, accumulated,
        usageStartDate: toDay(a.usageStartDate), usefulLifeMonths: a.usefulLifeMonths,
        expenseAccount: a.expenseAccount, department: a.department, status: a.status,
        monthly: monthlyOf(valueOf(a)), monthsLeft: monthsLeft(valueOf(a)), remaining: a.status === 'DA_THANH_LY' ? 0 : cost - accumulated, note: a.note,
        lastPeriod: a.depreciations[0]?.period ?? null,
        disposal: d ? {
          date: toDay(d.date), reason: d.reason, remaining: d.remaining.toNumber(), proceeds: d.proceeds.toNumber(), vat: d.vat.toNumber(), voucherCode: d.voucher?.code ?? null,
        } : null,
      };
    });
  }

  async create(dto: FixedAssetDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const expenseAccount = dto.expenseAccount || '642';
      const accumulated = Math.round(dto.openingAccumulated ?? 0);
      if (accumulated > dto.cost) throw new BadRequestException('Hao mòn đã trích không được lớn hơn nguyên giá.');
      await this.ledger.assertPostable(tx, [expenseAccount]);
      const code = await this.sequences.nextCode('TS', tx);
      const a = await tx.fixedAsset.create({
        data: {
          code, name: dto.name, cost: dto.cost, usageStartDate: fromDay(dto.usageStartDate)!,
          usefulLifeMonths: dto.usefulLifeMonths, expenseAccount, accumulated, department: dto.department ?? null,
          note: dto.note ?? null, createdById: user.id,
        },
      });
      await this.audit.log(tx, { action: 'fixed_asset.create', entityType: 'FixedAsset', entityId: a.id, entityCode: a.code, summary: `Thêm TSCĐ ${a.code} ${dto.name}: nguyên giá ${vnd(dto.cost)}, khấu hao ${dto.usefulLifeMonths} tháng${accumulated ? `, đã hao mòn ${vnd(accumulated)}` : ''}` });
      return a;
    });
  }

  /** Trích khấu hao cho một tháng (YYYY-MM): một bút toán gộp, chống trích trùng. */
  async depreciate(period: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const date = await assertMonthOpen(tx, period, 'Trích khấu hao');
      await tx.$queryRaw`SELECT "id" FROM "FixedAsset" ORDER BY "id" FOR UPDATE`; // không chạy xen với thanh lý hay lần trích khác
      const assets = await tx.fixedAsset.findMany({ where: { status: 'DANG_DUNG' }, include: { transfers: { where: { isCancelled: false }, orderBy: TRANSFER_ORDER }, adjustments: { where: { isCancelled: false }, orderBy: { date: 'desc' }, take: 1, select: { code: true, date: true } } } });
      const byAccount = new Map<string, number>();
      let total = 0;
      let count = 0;
      for (const a of assets) {
        if (toDay(a.usageStartDate)!.slice(0, 7) > period) continue; // chưa đưa vào sử dụng
        const cost = a.cost.toNumber(), accumulated = a.accumulated.toNumber();
        const remaining = cost - accumulated;
        if (remaining <= 0) continue;
        const exists = await tx.depreciationEntry.findUnique({ where: { assetId_period: { assetId: a.id, period } } });
        if (exists) continue;
        const dep = Math.min(monthlyOf(valueOf(a)), remaining);
        if (dep <= 0) continue;
        const adjusted = a.adjustments[0];
        if (adjusted && toDay(adjusted.date)!.slice(0, 7) > period) {
          throw new BadRequestException(`${a.code} đã nâng cấp hoặc đánh giá lại tháng ${dmy(toDay(adjusted.date)!.slice(0, 7))} (${adjusted.code}): huỷ lần đó trước khi trích tháng ${dmy(period)}.`);
        }
        await tx.depreciationEntry.create({ data: { assetId: a.id, period, amount: dep } });
        await tx.fixedAsset.update({ where: { id: a.id }, data: { accumulated: accumulated + dep } });
        const account = placeAt(a, a.transfers, date).account;
        byAccount.set(account, (byAccount.get(account) ?? 0) + dep);
        total += dep;
        count++;
      }
      if (total > 0 && (await this.ledger.isLedgerActive(tx, date))) {
        const lines: { accountCode: string; debit?: number; credit?: number }[] = [...byAccount].map(([accountCode, debit]) => ({ accountCode, debit }));
        lines.push({ accountCode: '214', credit: total });
        await this.ledger.postEntry(tx, {
          date, source: 'MANUAL', refType: 'Depreciation', refId: period, createdById: user.id,
          description: `Khấu hao TSCĐ kỳ ${period}`, lines,
        });
      }
      if (total > 0) {
        await this.audit.log(tx, { action: 'fixed_asset.depreciate', entityType: 'FixedAsset', entityId: period, summary: `Trích khấu hao kỳ ${period}: ${count} tài sản, ${vnd(total)}` });
      }
      return { period, total, count };
    });
  }

  /** Huỷ khấu hao của một tháng (tháng trích gần nhất trước): hao mòn giảm lại, bút toán được đảo, tháng đó trích lại được. */
  async undoDepreciation(period: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const date = await assertMonthOpen(tx, period, 'Huỷ khấu hao', true);
      await tx.$queryRaw`SELECT "id" FROM "FixedAsset" ORDER BY "id" FOR UPDATE`;
      const entries = await tx.depreciationEntry.findMany({ where: { period }, include: { asset: { select: { code: true, status: true, adjustments: { where: { isCancelled: false, date: { gt: fromDay(date)! } }, select: { code: true } } } } } });
      if (!entries.length) throw new BadRequestException(`Tháng ${dmy(period)} chưa trích khấu hao.`);
      const later = await tx.depreciationEntry.findFirst({ where: { period: { gt: period } }, orderBy: { period: 'desc' }, select: { period: true } });
      if (later) throw new BadRequestException(`Đã trích khấu hao tháng ${dmy(later.period)}: huỷ tháng đó trước.`);
      const gone = entries.find((e) => e.asset.status === 'DA_THANH_LY');
      if (gone) throw new BadRequestException(`${gone.asset.code} đã thanh lý theo số hao mòn này: huỷ thanh lý trước.`);
      const adjusted = entries.find((e) => e.asset.adjustments.length);
      if (adjusted) throw new BadRequestException(`${adjusted.asset.code} đã nâng cấp hoặc đánh giá lại sau đó (${adjusted.asset.adjustments[0].code}): huỷ lần đó trước.`);
      for (const e of entries) await tx.fixedAsset.update({ where: { id: e.assetId }, data: { accumulated: { decrement: e.amount } } });
      await tx.depreciationEntry.deleteMany({ where: { period } });
      await this.ledger.clearEntriesFor(tx, 'Depreciation', period, { date, createdById: user.id, description: `Huỷ khấu hao TSCĐ kỳ ${period}` });
      const total = entries.reduce((s, e) => s + e.amount.toNumber(), 0);
      await this.audit.log(tx, { action: 'fixed_asset.depreciate_undo', entityType: 'FixedAsset', entityId: period, summary: `Huỷ khấu hao kỳ ${period}: ${entries.length} tài sản, ${vnd(total)}` });
      return { period, total, count: entries.length };
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/assets')
export class FixedAssetsController {
  constructor(private readonly svc: FixedAssetsService) {}

  @RequirePermissions('accounting.view')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions('accounting.manage_account')
  @Post()
  create(@Body() dto: FixedAssetDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post('depreciate')
  @HttpCode(HttpStatus.OK)
  depreciate(@Body() dto: DepreciateDto, @CurrentUser() user: AuthUser) {
    if (!dto?.period) throw new BadRequestException('Thiếu kỳ khấu hao.');
    return this.svc.depreciate(dto.period, user);
  }

  @RequirePermissions('accounting.manual')
  @Post('depreciate/undo')
  @HttpCode(HttpStatus.OK)
  undoDepreciation(@Body() dto: DepreciateDto, @CurrentUser() user: AuthUser) {
    return this.svc.undoDepreciation(dto.period, user);
  }
}
