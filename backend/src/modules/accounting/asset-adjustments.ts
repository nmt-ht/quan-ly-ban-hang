import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { AssetAdjustmentKind, Prisma } from '@prisma/client';
import { IsEnum, IsInt, IsNumber, IsOptional, IsPositive, Matches, Max, Min } from 'class-validator';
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
import { vnd } from '../../audit/audit.diff.js';
import { LedgerService } from './ledger.service.js';
import { AssetValue, adjustmentLines, monthsLeft } from './asset-adjustment.rules.js';
import { CancelRecordDto } from './asset-transfers.js';

export class AssetAdjustmentDto {
  @Text(60) assetId!: string;
  @IsEnum(AssetAdjustmentKind) kind!: AssetAdjustmentKind;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(300) reason!: string;
  /** Nâng cấp: chi phí cộng vào nguyên giá. */
  @IsOptional() @IsNumber() @IsPositive({ message: 'Chi phí nâng cấp phải lớn hơn 0' }) amount?: number;
  /** Đánh giá lại: nguyên giá và hao mòn luỹ kế mới; không gửi = giữ nguyên. */
  @IsOptional() @IsNumber() @IsPositive({ message: 'Nguyên giá phải lớn hơn 0' }) cost?: number;
  @IsOptional() @IsNumber() @Min(0) accumulated?: number;
  /** Số tháng trích tiếp từ tháng điều chỉnh; không gửi = giữ số tháng còn lại. */
  @IsOptional() @IsInt() @Min(1) @Max(1200) remainingMonths?: number;
  /** TK đối ứng. Nâng cấp để trống = chi phí đã ghi thẳng vào 211 từ hoá đơn mua, không ghi bút toán nữa. */
  @OptionalText(10) counterAccount?: string;
}

const INCLUDE = { asset: { select: { code: true, name: true } } } as const satisfies Prisma.AssetAdjustmentInclude;
type Row = Prisma.AssetAdjustmentGetPayload<{ include: typeof INCLUDE }>;
const toApi = (a: Row) => ({
  id: a.id, code: a.code, assetId: a.assetId, assetCode: a.asset.code, assetName: a.asset.name, kind: a.kind, date: toDay(a.date)!, reason: a.reason,
  fromCost: a.fromCost.toNumber(), toCost: a.toCost.toNumber(), fromAccumulated: a.fromAccumulated.toNumber(), toAccumulated: a.toAccumulated.toNumber(),
  fromMonths: a.fromMonths, toMonths: a.toMonths, counterAccount: a.counterAccount, isCancelled: a.isCancelled, cancelReason: a.cancelReason, createdBy: a.createdByName,
});
const dmy = (p: string) => p.split('-').reverse().join('/');
const KIND_TEXT: Record<AssetAdjustmentKind, string> = { NANG_CAP: 'Nâng cấp', DANH_GIA_LAI: 'Đánh giá lại' };

export const valueOf = (a: { cost: Prisma.Decimal; accumulated: Prisma.Decimal; usefulLifeMonths: number; depreciationBase: Prisma.Decimal | null; depreciationMonths: number | null }): AssetValue => ({
  cost: a.cost.toNumber(), accumulated: a.accumulated.toNumber(), usefulLifeMonths: a.usefulLifeMonths, depreciationBase: a.depreciationBase?.toNumber() ?? null, depreciationMonths: a.depreciationMonths,
});

/**
 * Nâng cấp (cộng chi phí vào nguyên giá) và đánh giá lại (đổi nguyên giá, hao mòn hoặc thời gian khấu hao) tài sản cố định. Từ tháng điều chỉnh, giá trị
 * còn lại mới chia đều cho số tháng còn lại. Vì vậy tháng trước đó phải trích xong, và tháng điều chỉnh chưa trích.
 */
@Injectable()
export class AssetAdjustmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    return (await this.prisma.assetAdjustment.findMany({ include: INCLUDE, orderBy: [{ date: 'desc' }, { code: 'desc' }], take: 500 })).map(toApi);
  }

  private async assertNotDepreciated(tx: Prisma.TransactionClient, assetId: string, code: string, day: string) {
    const last = await tx.depreciationEntry.findFirst({ where: { assetId, period: { gte: day.slice(0, 7) } }, orderBy: { period: 'desc' }, select: { period: true } });
    if (last) throw new BadRequestException(`${code} đã trích khấu hao tháng ${dmy(last.period)}: huỷ khấu hao tháng đó trước, hoặc chọn ngày ở tháng sau.`);
  }

  /** Còn tháng chưa trích trước tháng điều chỉnh thì giá trị còn lại đang cao hơn thực tế. */
  private async assertDepreciatedBefore(tx: Prisma.TransactionClient, a: { id: string; code: string; usageStartDate: Date }, value: AssetValue, day: string) {
    const month = day.slice(0, 7), [y, m] = month.split('-').map(Number);
    const previous = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    if (value.cost <= value.accumulated || toDay(a.usageStartDate)!.slice(0, 7) > previous) return;
    const last = await tx.depreciationEntry.findFirst({ where: { assetId: a.id }, orderBy: { period: 'desc' }, select: { period: true } });
    // Chưa trích tháng nào trên phần mềm nhưng đã khai hao mòn từ trước: số đó coi như tính đến tháng trước.
    if (last ? last.period < previous : !value.accumulated) {
      throw new BadRequestException(`${a.code} chưa trích khấu hao đến tháng ${dmy(previous)}: trích đủ các tháng trước rồi mới điều chỉnh.`);
    }
  }

  async create(dto: AssetAdjustmentDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "FixedAsset" WHERE "id" = ${dto.assetId} FOR UPDATE`;
      const a = await tx.fixedAsset.findUnique({ where: { id: dto.assetId }, include: { adjustments: { where: { isCancelled: false }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 1 } } });
      if (!a) throw new NotFoundException('Không tìm thấy tài sản.');
      if (a.status === 'DA_THANH_LY') throw new BadRequestException(`${a.code} đã thanh lý.`);
      const what = KIND_TEXT[dto.kind];
      const day = await documentDay(tx, dto.date, `${what} ${a.code}`, [['ngày đưa vào sử dụng', toDay(a.usageStartDate)], ['lần điều chỉnh trước', toDay(a.adjustments[0]?.date ?? null)]]);
      const now = valueOf(a), left = monthsLeft(now);
      if (dto.kind === 'NANG_CAP' && !dto.amount) throw new BadRequestException('Nhập chi phí nâng cấp.');
      const cost = dto.kind === 'NANG_CAP' ? now.cost + Math.round(dto.amount!) : Math.round(dto.cost ?? now.cost);
      const accumulated = dto.kind === 'NANG_CAP' ? now.accumulated : Math.round(dto.accumulated ?? now.accumulated);
      const months = dto.remainingMonths ?? left;
      if (cost <= accumulated) throw new BadRequestException('Giá trị còn lại sau điều chỉnh phải lớn hơn 0; tài sản không còn giá trị thì dùng Thanh lý.');
      if (!months) throw new BadRequestException(`${a.code} đã khấu hao hết: nhập số tháng khấu hao tiếp.`);
      if (cost === now.cost && accumulated === now.accumulated && months === left) throw new BadRequestException('Không có gì thay đổi so với hiện tại.');
      await this.assertNotDepreciated(tx, a.id, a.code, day);
      await this.assertDepreciatedBefore(tx, a, now, day);

      const costChange = cost - now.cost, accumulatedChange = accumulated - now.accumulated;
      const moved = costChange !== 0 || accumulatedChange !== 0;
      // Đánh giá lại: giá trị còn lại tăng vào thu nhập khác, giảm vào chi phí khác, trừ khi kế toán chọn TK khác.
      const counter = !moved ? null : dto.counterAccount || (dto.kind === 'NANG_CAP' ? null : costChange > accumulatedChange ? '711' : '811');
      if (counter) {
        if (counter === '211' || counter === '214') throw new BadRequestException('TK đối ứng phải khác 211 và 214.');
        if (/^11[123]/.test(counter)) throw new BadRequestException('Trả bằng tiền thì lập phiếu chi hoặc hoá đơn mua ghi vào TK 2412, 2413 trước, rồi chọn TK đó ở đây.');
        if (counter === '131' || counter === '331') throw new BadRequestException(`TK ${counter} theo dõi theo đối tượng: ghi hoá đơn nâng cấp ở Mua hàng › Hoá đơn mua dịch vụ rồi chọn TK 2412 hoặc 2413 ở đây.`);
        await this.ledger.assertPostable(tx, [counter]);
      }
      const row = await tx.assetAdjustment.create({
        data: {
          code: await this.sequences.nextCode('DGT', tx), assetId: a.id, kind: dto.kind, date: fromDay(day)!, reason: dto.reason, fromCost: now.cost, toCost: cost, fromAccumulated: now.accumulated, toAccumulated: accumulated,
          fromMonths: left, toMonths: months, previousBase: a.depreciationBase, previousMonths: a.depreciationMonths, counterAccount: counter, createdById: user.id, createdByName: user.name,
        },
        include: INCLUDE,
      });
      await tx.fixedAsset.update({ where: { id: a.id }, data: { cost, accumulated, depreciationBase: cost - accumulated, depreciationMonths: months } });
      if (counter && (await this.ledger.isLedgerActive(tx, day))) {
        await this.ledger.postEntry(tx, {
          date: day, source: 'ASSET', refType: 'AssetAdjustment', refId: row.id, createdById: user.id, description: `${what} tài sản cố định ${a.code} ${a.name}: ${dto.reason}`,
          lines: adjustmentLines(costChange, accumulatedChange, counter),
        });
      }
      await this.audit.log(tx, {
        action: 'fixed_asset.adjust', entityType: 'FixedAsset', entityId: a.id, entityCode: a.code, related: [row.code],
        summary: `${what} ${a.code} ${a.name} (${row.code}): nguyên giá ${vnd(now.cost)} → ${vnd(cost)}${accumulatedChange ? `, hao mòn ${vnd(now.accumulated)} → ${vnd(accumulated)}` : ''}, còn trích ${months} tháng`,
      });
      return toApi(row);
    });
  }

  /** Huỷ lần điều chỉnh gần nhất: tài sản trở lại nguyên giá, hao mòn và mức khấu hao cũ, bút toán được đảo. */
  async cancel(id: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const assetId = (await tx.assetAdjustment.findUnique({ where: { id }, select: { assetId: true } }))?.assetId;
      if (!assetId) throw new NotFoundException('Không tìm thấy lần điều chỉnh.');
      await tx.$queryRaw`SELECT "id" FROM "FixedAsset" WHERE "id" = ${assetId} FOR UPDATE`;
      const x = await tx.assetAdjustment.findUniqueOrThrow({ where: { id }, include: { asset: { select: { code: true, name: true, status: true } } } });
      if (x.isCancelled) throw new BadRequestException(`${x.code} đã huỷ.`);
      if (x.asset.status === 'DA_THANH_LY') throw new BadRequestException(`${x.asset.code} đã thanh lý theo giá trị này: huỷ thanh lý trước.`);
      const latest = await tx.assetAdjustment.findFirstOrThrow({ where: { assetId, isCancelled: false }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], select: { id: true, code: true } });
      if (latest.id !== id) throw new BadRequestException(`${x.asset.code} đã điều chỉnh tiếp ở ${latest.code}: huỷ lần đó trước.`);
      const day = await documentDay(tx, toDay(x.date)!, `Huỷ điều chỉnh ${x.asset.code}`);
      await this.assertNotDepreciated(tx, assetId, x.asset.code, day);
      const why = `Huỷ ${KIND_TEXT[x.kind].toLowerCase()} ${x.asset.code} (${x.code})${reason ? `: ${reason}` : ''}`;
      await tx.fixedAsset.update({ where: { id: assetId }, data: { cost: x.fromCost, accumulated: x.fromAccumulated, depreciationBase: x.previousBase, depreciationMonths: x.previousMonths } });
      await this.ledger.reverseEntriesFor(tx, 'AssetAdjustment', id, { date: day, createdById: user.id, description: why });
      const row = await tx.assetAdjustment.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, { action: 'fixed_asset.adjust_cancel', entityType: 'FixedAsset', entityId: assetId, entityCode: x.asset.code, related: [x.code], summary: why });
      return toApi(row);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/asset-adjustments')
export class AssetAdjustmentsController {
  constructor(private readonly svc: AssetAdjustmentsService) {}

  @RequirePermissions('accounting.view')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions('accounting.manual')
  @Post()
  create(@Body() dto: AssetAdjustmentDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelRecordDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancel(id, dto.reason, user);
  }
}
