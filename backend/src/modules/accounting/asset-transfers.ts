import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { Matches } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { documentDay } from '../../common/period-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { LedgerService } from './ledger.service.js';

export class AssetTransferDto {
  @Text(60) assetId!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(120) toDepartment!: string;
  /** TK chi phí khấu hao ở bộ phận mới; không gửi = giữ nguyên. */
  @OptionalText(10) toAccount?: string;
  @OptionalText(300) reason?: string;
}

export class CancelRecordDto {
  @OptionalText(300) reason?: string;
}

const INCLUDE = { asset: { select: { code: true, name: true } } } as const satisfies Prisma.AssetTransferInclude;
type Row = Prisma.AssetTransferGetPayload<{ include: typeof INCLUDE }>;
const toApi = (t: Row) => ({
  id: t.id, code: t.code, assetId: t.assetId, assetCode: t.asset.code, assetName: t.asset.name, date: toDay(t.date)!, fromDepartment: t.fromDepartment, toDepartment: t.toDepartment,
  fromAccount: t.fromAccount, toAccount: t.toAccount, reason: t.reason, isCancelled: t.isCancelled, cancelReason: t.cancelReason, createdBy: t.createdByName,
});
const dmy = (p: string) => p.split('-').reverse().join('/');

/**
 * Điều chuyển tài sản cố định giữa các bộ phận. Không có bút toán: nguyên giá và hao mòn giữ nguyên, khấu hao từ tháng điều chuyển vào TK chi phí
 * của bộ phận mới. Vì vậy tháng đã trích khấu hao thì không đổi TK được nữa.
 */
@Injectable()
export class AssetTransfersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    return (await this.prisma.assetTransfer.findMany({ include: INCLUDE, orderBy: [{ date: 'desc' }, { code: 'desc' }], take: 500 })).map(toApi);
  }

  /** Đổi TK của tháng đã trích khấu hao thì sổ không còn khớp bộ phận: phải huỷ khấu hao tháng đó trước. */
  private async assertNotDepreciated(tx: Prisma.TransactionClient, assetId: string, code: string, day: string) {
    const last = await tx.depreciationEntry.findFirst({ where: { assetId, period: { gte: day.slice(0, 7) } }, orderBy: { period: 'desc' }, select: { period: true } });
    if (last) throw new BadRequestException(`${code} đã trích khấu hao tháng ${dmy(last.period)} theo TK cũ: huỷ khấu hao tháng đó trước, hoặc chọn ngày ở tháng sau.`);
  }

  async create(dto: AssetTransferDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "FixedAsset" WHERE "id" = ${dto.assetId} FOR UPDATE`;
      const a = await tx.fixedAsset.findUnique({ where: { id: dto.assetId }, include: { transfers: { where: { isCancelled: false }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 1 } } });
      if (!a) throw new NotFoundException('Không tìm thấy tài sản.');
      if (a.status === 'DA_THANH_LY') throw new BadRequestException(`${a.code} đã thanh lý.`);
      const day = await documentDay(tx, dto.date, `Điều chuyển ${a.code}`, [['ngày đưa vào sử dụng', toDay(a.usageStartDate)], ['lần điều chuyển trước', toDay(a.transfers[0]?.date ?? null)]]);
      const toAccount = dto.toAccount || a.expenseAccount;
      if (dto.toDepartment === a.department && toAccount === a.expenseAccount) throw new BadRequestException(`${a.code} đang ở ${a.department}, chi phí khấu hao vào ${toAccount}: không có gì thay đổi.`);
      if (toAccount !== a.expenseAccount) {
        await this.ledger.assertPostable(tx, [toAccount]);
        await this.assertNotDepreciated(tx, a.id, a.code, day);
      }
      const t = await tx.assetTransfer.create({
        data: {
          code: await this.sequences.nextCode('DTS', tx), assetId: a.id, date: fromDay(day)!, fromDepartment: a.department, toDepartment: dto.toDepartment,
          fromAccount: a.expenseAccount, toAccount, reason: dto.reason ?? null, createdById: user.id, createdByName: user.name,
        },
        include: INCLUDE,
      });
      await tx.fixedAsset.update({ where: { id: a.id }, data: { department: dto.toDepartment, expenseAccount: toAccount } });
      await this.audit.log(tx, {
        action: 'fixed_asset.transfer', entityType: 'FixedAsset', entityId: a.id, entityCode: a.code, related: [t.code],
        summary: `Điều chuyển ${a.code} ${a.name} (${t.code}): ${a.department ?? 'chưa ghi bộ phận'} → ${dto.toDepartment}${toAccount !== a.expenseAccount ? `, khấu hao vào ${toAccount}` : ''}`,
      });
      return toApi(t);
    });
  }

  /** Huỷ lần điều chuyển gần nhất của tài sản: trở lại bộ phận và TK cũ. */
  async cancel(id: string, reason: string | undefined) {
    return this.prisma.$transaction(async (tx) => {
      const assetId = (await tx.assetTransfer.findUnique({ where: { id }, select: { assetId: true } }))?.assetId;
      if (!assetId) throw new NotFoundException('Không tìm thấy phiếu điều chuyển.');
      await tx.$queryRaw`SELECT "id" FROM "FixedAsset" WHERE "id" = ${assetId} FOR UPDATE`;
      const t = await tx.assetTransfer.findUniqueOrThrow({ where: { id }, include: INCLUDE });
      if (t.isCancelled) throw new BadRequestException(`${t.code} đã huỷ.`);
      const latest = await tx.assetTransfer.findFirstOrThrow({ where: { assetId, isCancelled: false }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], select: { id: true, code: true } });
      if (latest.id !== id) throw new BadRequestException(`${t.asset.code} đã điều chuyển tiếp ở ${latest.code}: huỷ phiếu đó trước.`);
      const day = await documentDay(tx, toDay(t.date)!, `Huỷ điều chuyển ${t.asset.code}`);
      if (t.fromAccount !== t.toAccount) await this.assertNotDepreciated(tx, assetId, t.asset.code, day);
      await tx.fixedAsset.update({ where: { id: assetId }, data: { department: t.fromDepartment, expenseAccount: t.fromAccount } });
      const row = await tx.assetTransfer.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, { action: 'fixed_asset.transfer_cancel', entityType: 'FixedAsset', entityId: assetId, entityCode: t.asset.code, related: [t.code], summary: `Huỷ điều chuyển ${t.code} của ${t.asset.code}${reason ? `: ${reason}` : ''}` });
      return toApi(row);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/asset-transfers')
export class AssetTransfersController {
  constructor(private readonly svc: AssetTransfersService) {}

  @RequirePermissions('accounting.view')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions('accounting.manual')
  @Post()
  create(@Body() dto: AssetTransferDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelRecordDto) {
    return this.svc.cancel(id, dto.reason);
  }
}
