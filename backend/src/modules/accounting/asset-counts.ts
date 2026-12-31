import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEnum, IsOptional, Matches, ValidateNested } from 'class-validator';
import { AssetCondition, Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { valueOn } from './asset-book.rules.js';
import { TRANSFER_ORDER, placeAt } from './asset-place.js';
import { CancelRecordDto } from './asset-transfers.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class AssetCountLineDto {
  @Text(60) assetId!: string;
  @IsEnum(AssetCondition) condition!: AssetCondition;
  @OptionalText(300) note?: string;
}

/** Tài sản thấy khi kiểm kê mà sổ chưa có. */
export class AssetExtraDto {
  @Text(200) name!: string;
  @OptionalText(120) department?: string;
  @OptionalText(300) note?: string;
}

export class AssetCountDto {
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @OptionalText(300) members?: string;
  @OptionalText(500) note?: string;
  @IsArray() @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => AssetCountLineDto) lines!: AssetCountLineDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => AssetExtraDto) extras?: AssetExtraDto[];
}

const INCLUDE = { lines: { include: { asset: { select: { code: true, status: true } } }, orderBy: { sortOrder: 'asc' } } } as const satisfies Prisma.AssetCountInclude;
type Row = Prisma.AssetCountGetPayload<{ include: typeof INCLUDE }>;
const toApi = (c: Row) => ({
  id: c.id, code: c.code, date: toDay(c.date)!, members: c.members, note: c.note, isCancelled: c.isCancelled, cancelReason: c.cancelReason, createdBy: c.createdByName,
  lines: c.lines.map((l) => ({
    assetId: l.assetId, code: l.asset?.code ?? null, name: l.name, department: l.department, cost: l.cost.toNumber(), accumulated: l.accumulated.toNumber(),
    remaining: l.cost.toNumber() - l.accumulated.toNumber(), condition: l.condition, note: l.note, disposed: l.asset?.status === 'DA_THANH_LY',
  })),
});

/** Kiểm kê tài sản cố định: số sổ sách tại ngày kiểm kê do máy chủ tính, người kiểm kê ghi tình trạng. Chỉ là biên bản, không ghi sổ. */
@Injectable()
export class AssetCountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    return (await this.prisma.assetCount.findMany({ include: INCLUDE, orderBy: [{ date: 'desc' }, { code: 'desc' }], take: 100 })).map(toApi);
  }

  /** Tài sản có trên sổ vào cuối ngày `date`, kèm bộ phận và hao mòn tại ngày đó. */
  async book(date: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    if (!DAY.test(date) || date > vnDay()) throw new BadRequestException('Chọn ngày kiểm kê không sau hôm nay.');
    const on = fromDay(date)!;
    const assets = await db.fixedAsset.findMany({
      where: { usageStartDate: { lte: on }, OR: [{ status: 'DANG_DUNG' }, { disposedDate: { gt: on } }] }, orderBy: { code: 'asc' },
      include: { transfers: { where: { isCancelled: false }, orderBy: TRANSFER_ORDER }, depreciations: { where: { period: { gte: date.slice(0, 7) } }, select: { period: true, amount: true } }, adjustments: { where: { isCancelled: false, date: { gt: on } } } },
    });
    return assets.map((a) => {
      // Khấu hao, nâng cấp, đánh giá lại sau ngày kiểm kê thì chưa có trên sổ ngày đó.
      const { cost, accumulated } = valueOn(
        { cost: a.cost.toNumber(), accumulated: a.accumulated.toNumber() },
        a.adjustments.map((x) => ({ date: toDay(x.date)!, fromCost: x.fromCost.toNumber(), toCost: x.toCost.toNumber(), fromAccumulated: x.fromAccumulated.toNumber(), toAccumulated: x.toAccumulated.toNumber() })),
        a.depreciations.map((d) => ({ period: d.period, amount: d.amount.toNumber() })), date,
      );
      return { assetId: a.id, code: a.code, name: a.name, department: placeAt(a, a.transfers, date).department, cost, accumulated, remaining: cost - accumulated };
    });
  }

  async create(dto: AssetCountDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const book = await this.book(dto.date, tx);
      const seen = new Map(dto.lines.map((l) => [l.assetId, l]));
      if (seen.size < dto.lines.length) throw new BadRequestException('Mỗi tài sản chỉ có một dòng trong biên bản.');
      const missing = book.find((b) => !seen.has(b.assetId));
      if (missing) throw new BadRequestException(`Chưa ghi tình trạng của ${missing.code} ${missing.name}.`);
      if (seen.size > book.length) throw new BadRequestException('Danh sách có tài sản không thuộc sổ vào ngày kiểm kê. Tải lại danh sách.');
      const extras = dto.extras ?? [];
      if (!book.length && !extras.length) throw new BadRequestException('Chưa có tài sản nào để kiểm kê vào ngày này.');
      const lines: Prisma.AssetCountLineUncheckedCreateWithoutCountInput[] = [
        ...book.map((b) => ({ assetId: b.assetId, name: b.name, department: b.department, cost: b.cost, accumulated: b.accumulated, condition: seen.get(b.assetId)!.condition, note: seen.get(b.assetId)!.note ?? null })),
        ...extras.map((x) => ({ assetId: null, name: x.name, department: x.department ?? null, condition: 'TOT' as const, note: x.note ?? null })),
      ].map((l, sortOrder) => ({ ...l, sortOrder }));
      const c = await tx.assetCount.create({
        data: { code: await this.sequences.nextCode('KTS', tx), date: fromDay(dto.date)!, members: dto.members ?? null, note: dto.note ?? null, createdById: user.id, createdByName: user.name, lines: { create: lines } },
        include: INCLUDE,
      });
      const lost = lines.filter((l) => l.condition === 'MAT').length, broken = lines.filter((l) => l.condition === 'HONG').length;
      await this.audit.log(tx, {
        action: 'asset_count.create', entityType: 'AssetCount', entityId: c.id, entityCode: c.code,
        summary: `Kiểm kê tài sản cố định ${c.code} ngày ${dto.date.split('-').reverse().join('/')}: ${book.length} tài sản, mất ${lost}, hỏng ${broken}, thừa ${extras.length}`,
      });
      return toApi(c);
    });
  }

  async cancel(id: string, reason: string | undefined) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "AssetCount" WHERE "id" = ${id} FOR UPDATE`;
      const old = await tx.assetCount.findUnique({ where: { id } });
      if (!old) throw new NotFoundException('Không tìm thấy biên bản kiểm kê.');
      if (old.isCancelled) throw new BadRequestException(`${old.code} đã huỷ.`);
      const c = await tx.assetCount.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, { action: 'asset_count.cancel', entityType: 'AssetCount', entityId: id, entityCode: old.code, summary: `Huỷ biên bản kiểm kê ${old.code}${reason ? `: ${reason}` : ''}` });
      return toApi(c);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/asset-counts')
export class AssetCountsController {
  constructor(private readonly svc: AssetCountsService) {}

  @RequirePermissions('accounting.view')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions('accounting.view')
  @Get('book')
  book(@Query('date') date?: string) {
    return this.svc.book(date?.trim() || vnDay());
  }

  @RequirePermissions('accounting.manual')
  @Post()
  create(@Body() dto: AssetCountDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelRecordDto) {
    return this.svc.cancel(id, dto.reason);
  }
}
