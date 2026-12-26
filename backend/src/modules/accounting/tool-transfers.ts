import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { fromDay, toDay } from '../../common/text.js';
import { dmy, documentDay } from '../../common/period-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { AssetTransferDto, CancelRecordDto } from './asset-transfers.js';
import { LedgerService } from './ledger.service.js';

const INCLUDE = { item: { select: { code: true, name: true } } } as const satisfies Prisma.ToolTransferInclude;
type Row = Prisma.ToolTransferGetPayload<{ include: typeof INCLUDE }>;
/** Cùng dạng với điều chuyển tài sản cố định (assetId là công cụ), để hai trang dùng chung một màn hình. */
const toApi = (t: Row) => ({
  id: t.id, code: t.code, assetId: t.itemId, assetCode: t.item.code, assetName: t.item.name, date: toDay(t.date)!, fromDepartment: t.fromDepartment, toDepartment: t.toDepartment,
  fromAccount: t.fromAccount, toAccount: t.toAccount, reason: t.reason, isCancelled: t.isCancelled, cancelReason: t.cancelReason, createdBy: t.createdByName,
});
const LATEST = [{ date: 'desc' as const }, { createdAt: 'desc' as const }];

/** Điều chuyển công cụ dụng cụ giữa các bộ phận: không có bút toán, phân bổ từ tháng điều chuyển vào TK chi phí của bộ phận mới. */
@Injectable()
export class ToolTransfersService {
  constructor(private readonly prisma: PrismaService, private readonly sequences: SequenceService, private readonly ledger: LedgerService, private readonly audit: AuditService) {}

  async list() {
    return (await this.prisma.toolTransfer.findMany({ include: INCLUDE, orderBy: [{ date: 'desc' }, { code: 'desc' }], take: 500 })).map(toApi);
  }

  /** Đổi TK của tháng đã phân bổ thì sổ không còn khớp bộ phận: phải huỷ phân bổ tháng đó trước. */
  private async assertNotAllocated(tx: Prisma.TransactionClient, itemId: string, code: string, day: string) {
    const last = await tx.prepaidAllocation.findFirst({ where: { itemId, period: { gte: day.slice(0, 7) } }, orderBy: { period: 'desc' }, select: { period: true } });
    if (last) throw new BadRequestException(`${code} đã phân bổ tháng ${dmy(last.period)} theo TK cũ: huỷ phân bổ tháng đó trước, hoặc chọn ngày ở tháng sau.`);
  }

  async create(dto: AssetTransferDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PrepaidItem" WHERE "id" = ${dto.assetId} FOR UPDATE`;
      const i = await tx.prepaidItem.findUnique({ where: { id: dto.assetId }, include: { transfers: { where: { isCancelled: false }, orderBy: LATEST, take: 1 } } });
      if (!i) throw new NotFoundException('Không tìm thấy công cụ dụng cụ.');
      if (i.status === 'DA_GIAM') throw new BadRequestException(`${i.code} đã ghi giảm.`);
      const day = await documentDay(tx, dto.date, `Điều chuyển ${i.code}`, [['ngày bắt đầu phân bổ', toDay(i.startDate)], ['lần điều chuyển trước', toDay(i.transfers[0]?.date ?? null)]]);
      const toAccount = dto.toAccount || i.expenseAccount;
      if (dto.toDepartment === i.department && toAccount === i.expenseAccount) throw new BadRequestException(`${i.code} đang ở ${i.department}, chi phí vào ${toAccount}: không có gì thay đổi.`);
      if (toAccount !== i.expenseAccount) {
        await this.ledger.assertPostable(tx, [toAccount]);
        await this.assertNotAllocated(tx, i.id, i.code, day);
      }
      const t = await tx.toolTransfer.create({
        data: {
          code: await this.sequences.nextCode('DCC', tx), itemId: i.id, date: fromDay(day)!, fromDepartment: i.department, toDepartment: dto.toDepartment,
          fromAccount: i.expenseAccount, toAccount, reason: dto.reason ?? null, createdById: user.id, createdByName: user.name,
        },
        include: INCLUDE,
      });
      await tx.prepaidItem.update({ where: { id: i.id }, data: { department: dto.toDepartment, expenseAccount: toAccount } });
      await this.audit.log(tx, {
        action: 'prepaid_item.transfer', entityType: 'PrepaidItem', entityId: i.id, entityCode: i.code, related: [t.code],
        summary: `Điều chuyển ${i.code} ${i.name} (${t.code}): ${i.department ?? 'chưa ghi bộ phận'} → ${dto.toDepartment}${toAccount !== i.expenseAccount ? `, phân bổ vào ${toAccount}` : ''}`,
      });
      return toApi(t);
    });
  }

  /** Huỷ lần điều chuyển gần nhất: trở lại bộ phận và TK cũ. */
  async cancel(id: string, reason: string | undefined) {
    return this.prisma.$transaction(async (tx) => {
      const itemId = (await tx.toolTransfer.findUnique({ where: { id }, select: { itemId: true } }))?.itemId;
      if (!itemId) throw new NotFoundException('Không tìm thấy phiếu điều chuyển.');
      await tx.$queryRaw`SELECT "id" FROM "PrepaidItem" WHERE "id" = ${itemId} FOR UPDATE`;
      const t = await tx.toolTransfer.findUniqueOrThrow({ where: { id }, include: INCLUDE });
      if (t.isCancelled) throw new BadRequestException(`${t.code} đã huỷ.`);
      const latest = await tx.toolTransfer.findFirstOrThrow({ where: { itemId, isCancelled: false }, orderBy: LATEST, select: { id: true, code: true } });
      if (latest.id !== id) throw new BadRequestException(`${t.item.code} đã điều chuyển tiếp ở ${latest.code}: huỷ phiếu đó trước.`);
      const day = await documentDay(tx, toDay(t.date)!, `Huỷ điều chuyển ${t.item.code}`);
      if (t.fromAccount !== t.toAccount) await this.assertNotAllocated(tx, itemId, t.item.code, day);
      await tx.prepaidItem.update({ where: { id: itemId }, data: { department: t.fromDepartment, expenseAccount: t.fromAccount } });
      const row = await tx.toolTransfer.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, { action: 'prepaid_item.transfer_cancel', entityType: 'PrepaidItem', entityId: itemId, entityCode: t.item.code, related: [t.code], summary: `Huỷ điều chuyển ${t.code} của ${t.item.code}${reason ? `: ${reason}` : ''}` });
      return toApi(row);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/tool-transfers')
export class ToolTransfersController {
  constructor(private readonly svc: ToolTransfersService) {}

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
