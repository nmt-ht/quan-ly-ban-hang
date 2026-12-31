import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, Matches, Min, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText } from '../../common/dto.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { dmy } from '../../common/period-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { lastDay } from './asset-book.rules.js';
import { AssetCountLineDto, AssetExtraDto } from './asset-counts.js';
import { TRANSFER_ORDER, placeAt } from './asset-place.js';
import { CancelRecordDto } from './asset-transfers.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class ToolCountLineDto extends AssetCountLineDto {
  /** Số đếm được. */
  @IsInt({ message: 'Số lượng đếm được phải là số nguyên' }) @Min(0, { message: 'Số lượng đếm được không được âm' }) actualQuantity!: number;
}

export class ToolExtraDto extends AssetExtraDto {
  @IsOptional() @IsInt() @Min(1, { message: 'Số lượng thừa phải từ 1' }) actualQuantity?: number;
}

export class ToolCountDto {
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @OptionalText(300) members?: string;
  @OptionalText(500) note?: string;
  @IsArray() @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => ToolCountLineDto) lines!: ToolCountLineDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ToolExtraDto) extras?: ToolExtraDto[];
}

const INCLUDE = { lines: { include: { item: { select: { code: true, status: true } } }, orderBy: { sortOrder: 'asc' } } } as const satisfies Prisma.ToolCountInclude;
type Row = Prisma.ToolCountGetPayload<{ include: typeof INCLUDE }>;
/** Cùng dạng với biên bản kiểm kê tài sản cố định, thêm số lượng. */
const toApi = (c: Row) => ({
  id: c.id, code: c.code, date: toDay(c.date)!, members: c.members, note: c.note, isCancelled: c.isCancelled, cancelReason: c.cancelReason, createdBy: c.createdByName,
  lines: c.lines.map((l) => ({
    assetId: l.itemId, code: l.item?.code ?? null, name: l.name, department: l.department, quantity: l.quantity, actualQuantity: l.actualQuantity, cost: l.cost.toNumber(), accumulated: l.accumulated.toNumber(),
    remaining: l.cost.toNumber() - l.accumulated.toNumber(), condition: l.condition, note: l.note, disposed: l.item?.status === 'DA_GIAM',
  })),
});

/** Kiểm kê công cụ dụng cụ: số lượng và giá trị trên sổ tại ngày kiểm kê do máy chủ tính, người kiểm kê ghi số đếm được và tình trạng. Không ghi sổ. */
@Injectable()
export class ToolCountsService {
  constructor(private readonly prisma: PrismaService, private readonly sequences: SequenceService, private readonly audit: AuditService) {}

  async list() {
    return (await this.prisma.toolCount.findMany({ include: INCLUDE, orderBy: [{ date: 'desc' }, { code: 'desc' }], take: 100 })).map(toApi);
  }

  /** Công cụ còn trên sổ vào cuối ngày `date` (kể cả đã phân bổ hết mà chưa ghi giảm). */
  async book(date: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    if (!DAY.test(date) || date > vnDay()) throw new BadRequestException('Chọn ngày kiểm kê không sau hôm nay.');
    const on = fromDay(date)!;
    const items = await db.prepaidItem.findMany({
      where: { startDate: { lte: on }, NOT: { writeOffs: { some: { isCancelled: false, quantity: null, date: { lte: on } } } } }, orderBy: { code: 'asc' },
      include: { transfers: { where: { isCancelled: false }, orderBy: TRANSFER_ORDER }, allocations: { where: { period: { gte: date.slice(0, 7) } }, select: { period: true, amount: true } }, writeOffs: { where: { isCancelled: false, quantity: { not: null }, date: { gt: on } } } },
    });
    return items.map((i) => {
      // Phân bổ hạch toán vào ngày cuối tháng: tháng nào kết thúc sau ngày kiểm kê thì chưa có trên sổ ngày đó.
      const later = i.allocations.filter((a) => lastDay(a.period) > date).reduce((s, a) => s + a.amount.toNumber(), 0);
      // Ghi giảm một phần sau ngày kiểm kê thì ngày đó vẫn còn đủ: cộng lại.
      const back = (f: (w: (typeof i.writeOffs)[number]) => number) => i.writeOffs.reduce((s, w) => s + f(w), 0);
      const cost = i.cost.toNumber() + back((w) => w.costOff.toNumber()), accumulated = i.allocated.toNumber() + back((w) => w.allocatedOff.toNumber()) - later;
      return { assetId: i.id, code: i.code, name: i.name, department: placeAt(i, i.transfers, date).department, quantity: i.quantity + back((w) => w.quantity!), cost, accumulated, remaining: cost - accumulated };
    });
  }

  async create(dto: ToolCountDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const book = await this.book(dto.date, tx);
      const seen = new Map(dto.lines.map((l) => [l.assetId, l]));
      if (seen.size < dto.lines.length) throw new BadRequestException('Mỗi công cụ chỉ có một dòng trong biên bản.');
      const missing = book.find((b) => !seen.has(b.assetId));
      if (missing) throw new BadRequestException(`Chưa kiểm ${missing.code} ${missing.name}.`);
      if (seen.size > book.length) throw new BadRequestException('Danh sách có công cụ không thuộc sổ vào ngày kiểm kê. Tải lại danh sách.');
      const extras = dto.extras ?? [];
      if (!book.length && !extras.length) throw new BadRequestException('Chưa có công cụ nào để kiểm kê vào ngày này.');
      const lines: Prisma.ToolCountLineUncheckedCreateWithoutCountInput[] = [
        ...book.map((b) => {
          const s = seen.get(b.assetId)!;
          if (s.condition === 'MAT' && s.actualQuantity > 0) throw new BadRequestException(`${b.code} ghi "Không thấy" nhưng số đếm được là ${s.actualQuantity}.`);
          return { itemId: b.assetId, name: b.name, department: b.department, quantity: b.quantity, actualQuantity: s.actualQuantity, cost: b.cost, accumulated: b.accumulated, condition: s.condition, note: s.note ?? null };
        }),
        ...extras.map((x) => ({ itemId: null, name: x.name, department: x.department ?? null, actualQuantity: x.actualQuantity ?? 1, condition: 'TOT' as const, note: x.note ?? null })),
      ].map((l, sortOrder) => ({ ...l, sortOrder }));
      const c = await tx.toolCount.create({
        data: { code: await this.sequences.nextCode('KCC', tx), date: fromDay(dto.date)!, members: dto.members ?? null, note: dto.note ?? null, createdById: user.id, createdByName: user.name, lines: { create: lines } },
        include: INCLUDE,
      });
      const short = lines.filter((l) => l.itemId && l.actualQuantity! < l.quantity!).length, broken = lines.filter((l) => l.condition === 'HONG').length;
      await this.audit.log(tx, {
        action: 'tool_count.create', entityType: 'ToolCount', entityId: c.id, entityCode: c.code,
        summary: `Kiểm kê công cụ dụng cụ ${c.code} ngày ${dmy(dto.date)}: ${book.length} khoản, thiếu ${short}, hỏng ${broken}, thừa ${extras.length}`,
      });
      return toApi(c);
    });
  }

  async cancel(id: string, reason: string | undefined) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ToolCount" WHERE "id" = ${id} FOR UPDATE`;
      const old = await tx.toolCount.findUnique({ where: { id } });
      if (!old) throw new NotFoundException('Không tìm thấy biên bản kiểm kê.');
      if (old.isCancelled) throw new BadRequestException(`${old.code} đã huỷ.`);
      const c = await tx.toolCount.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, { action: 'tool_count.cancel', entityType: 'ToolCount', entityId: id, entityCode: old.code, summary: `Huỷ biên bản kiểm kê ${old.code}${reason ? `: ${reason}` : ''}` });
      return toApi(c);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/tool-counts')
export class ToolCountsController {
  constructor(private readonly svc: ToolCountsService) {}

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
  create(@Body() dto: ToolCountDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelRecordDto) {
    return this.svc.cancel(id, dto.reason);
  }
}
