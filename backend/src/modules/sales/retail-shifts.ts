import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsNumber, Min, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { DenominationDto, countedTotal } from '../cash/cash-counts.js';

type Tx = Prisma.TransactionClient;

export class OpenShiftDto {
  @Text(60) accountId!: string;
  /** Tiền lẻ có sẵn trong ngăn kéo lúc mở ca. */
  @IsNumber() @Min(0) openingAmount!: number;
}

export class CloseShiftDto {
  @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => DenominationDto) denominations!: DenominationDto[];
  @OptionalText(500) note?: string;
}

const INCLUDE = { account: { select: { name: true } } } as const satisfies Prisma.RetailShiftInclude;
type Row = Prisma.RetailShiftGetPayload<{ include: typeof INCLUDE }>;

const toApi = (s: Row) => ({
  id: s.id, code: s.code, accountId: s.accountId, accountName: s.account.name, openedAt: s.openedAt, openedByName: s.openedByName,
  openingAmount: s.openingAmount.toNumber(), closedAt: s.closedAt, closedByName: s.closedByName,
  expectedAmount: s.expectedAmount?.toNumber() ?? null, countedAmount: s.countedAmount?.toNumber() ?? null, difference: s.difference?.toNumber() ?? null,
  denominations: (s.denominations as { value: number; count: number }[] | null) ?? [], note: s.note,
});

/**
 * Ca bán tại quầy CA…: gắn với một quỹ tiền mặt, mỗi quỹ một ca đang mở. Tiền phải có cuối ca = tiền đầu ca + tiền mặt bán hàng của ca
 * + thu khác − chi khác của quỹ trong ca. Ca chỉ so tiền trong ngăn kéo, không ghi sổ: thừa hoặc thiếu thì lập biên bản Kiểm kê quỹ.
 */
@Injectable()
export class RetailShiftsService {
  constructor(private readonly prisma: PrismaService, private readonly sequences: SequenceService, private readonly audit: AuditService) {}

  /** Các ca đang mở, cho màn quầy. */
  async openShifts() {
    return (await this.prisma.retailShift.findMany({ where: { closedAt: null }, include: INCLUDE, orderBy: { openedAt: 'asc' } })).map(toApi);
  }

  async list() {
    return (await this.prisma.retailShift.findMany({ include: INCLUDE, orderBy: { openedAt: 'desc' }, take: 300 })).map(toApi);
  }

  async detail(id: string) {
    const s = await this.prisma.retailShift.findUnique({ where: { id }, include: INCLUDE });
    if (!s) throw new NotFoundException('Không tìm thấy ca bán');
    const [cash, orders, receipts] = await Promise.all([
      this.cash(this.prisma, s),
      this.prisma.salesOrder.count({ where: { retailShiftId: id, status: { not: 'HUY' } } }),
      this.prisma.cashVoucher.groupBy({ by: ['accountId'], where: { isCancelled: false, kind: 'THU', salesOrder: { retailShiftId: id } }, _sum: { amount: true } }),
    ]);
    const names = new Map((await this.prisma.cashAccount.findMany({ where: { id: { in: receipts.map((r) => r.accountId) } }, select: { id: true, name: true } })).map((a) => [a.id, a.name]));
    return {
      ...toApi(s), orders,
      payments: receipts.map((r) => ({ accountId: r.accountId, accountName: names.get(r.accountId) ?? '', amount: r._sum.amount?.toNumber() ?? 0 })),
      // Ca đã kết giữ số chốt lúc kết, dù sau đó có phiếu bị huỷ.
      cash: s.closedAt
        ? { sales: s.salesAmount!.toNumber(), otherIn: s.otherIn!.toNumber(), otherOut: s.otherOut!.toNumber(), expected: s.expectedAmount!.toNumber() }
        : cash,
    };
  }

  async open(dto: OpenShiftDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      // Khoá dòng quỹ: hai người cùng mở ca cho một quỹ thì người sau thấy ca của người trước.
      await tx.$queryRaw`SELECT "id" FROM "CashAccount" WHERE "id" = ${dto.accountId} FOR UPDATE`;
      const account = await tx.cashAccount.findUnique({ where: { id: dto.accountId } });
      if (!account?.isActive || account.type !== 'TIEN_MAT' || account.currency) throw new BadRequestException('Ca bán mở trên một quỹ tiền mặt VND đang dùng.');
      const busy = await tx.retailShift.findFirst({ where: { accountId: account.id, closedAt: null } });
      if (busy) throw new ConflictException(`${account.name} đang có ca ${busy.code} do ${busy.openedByName} mở, kết ca đó trước.`);
      const code = await this.sequences.nextCode('CA', tx);
      const s = await tx.retailShift.create({
        data: { code, accountId: account.id, openedAt: new Date(), openedById: user.id, openedByName: user.name, openingAmount: Math.round(dto.openingAmount) }, include: INCLUDE,
      });
      await this.audit.log(tx, {
        action: 'retail_shift.open', entityType: 'RetailShift', entityId: s.id, entityCode: code, actor: { id: user.id, name: user.name },
        summary: `Mở ca ${code} · ${account.name} · tiền đầu ca ${vnd(s.openingAmount.toNumber())}`,
      });
      return toApi(s);
    });
  }

  async close(id: string, dto: CloseShiftDto, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      // Lần bán đang chạy giữ khoá chia sẻ trên ca (attach): kết ca chờ nó xong nên không sót đơn.
      await tx.$queryRaw`SELECT "id" FROM "RetailShift" WHERE "id" = ${id} FOR UPDATE`;
      const s = await tx.retailShift.findUnique({ where: { id }, include: INCLUDE });
      if (!s) throw new NotFoundException('Không tìm thấy ca bán');
      if (s.closedAt) throw new BadRequestException(`${s.code} đã kết ca rồi.`);
      const cash = await this.cash(tx, s);
      const denominations = dto.denominations.filter((d) => d.count > 0);
      const counted = countedTotal(denominations);
      const difference = counted - cash.expected;
      if (difference && !dto.note) throw new BadRequestException(`Tiền đếm ${difference > 0 ? 'thừa' : 'thiếu'} ${vnd(Math.abs(difference))} so với sổ của ca. Ghi lý do ở ô Ghi chú rồi kết ca.`);
      await tx.retailShift.update({
        where: { id },
        data: {
          closedAt: new Date(), closedById: user.id, closedByName: user.name, salesAmount: cash.sales, otherIn: cash.otherIn, otherOut: cash.otherOut,
          expectedAmount: cash.expected, countedAmount: counted, difference, denominations: denominations.map((d) => ({ value: d.value, count: d.count })), note: dto.note ?? null,
        },
      });
      await this.audit.log(tx, {
        action: 'retail_shift.close', entityType: 'RetailShift', entityId: id, entityCode: s.code, actor: { id: user.id, name: user.name },
        summary: `Kết ca ${s.code} · ${s.account.name}: phải có ${vnd(cash.expected)}, đếm được ${vnd(counted)}`
          + (difference ? ` · ${difference > 0 ? 'thừa' : 'thiếu'} ${vnd(Math.abs(difference))} · ${dto.note}` : ' · khớp'),
      });
    });
    return this.detail(id);
  }

  /**
   * Ca mà một lần bán thuộc về, đã khoá chia sẻ đến hết transaction để không bị kết giữa chừng. Màn quầy gửi ca đang mở của nó; không gửi
   * thì lấy ca đang mở của quỹ tiền mặt nhận tiền. Không có ca nào thì vẫn bán được, đơn không thuộc ca.
   */
  async attach(tx: Tx, shiftId: string | undefined, cashAccountIds: string[]): Promise<string | null> {
    if (shiftId) {
      const [s] = await tx.$queryRaw<{ accountId: string; closedAt: Date | null }[]>`SELECT "accountId", "closedAt" FROM "RetailShift" WHERE "id" = ${shiftId} FOR SHARE`;
      if (!s || s.closedAt) throw new BadRequestException('Ca bán này đã kết. Mở ca mới rồi thanh toán lại.');
      if (cashAccountIds.some((id) => id !== s.accountId)) throw new BadRequestException('Quỹ tiền mặt nhận tiền không phải quỹ của ca đang mở.');
      return shiftId;
    }
    if (!cashAccountIds.length) return null;
    const [s] = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "RetailShift" WHERE "accountId" IN (${Prisma.join(cashAccountIds)}) AND "closedAt" IS NULL LIMIT 1 FOR SHARE`;
    return s?.id ?? null;
  }

  /**
   * Tiền mặt của ca tính đến lúc này. Ngoài các đơn của ca còn tính phiếu thu, chi khác của quỹ lập trong ca (chi tiền xăng, trả hàng, chuyển
   * tiền đi) và phiếu cũ bị huỷ trong ca. Phiếu ghi bù cho ngày trước và phiếu xử lý chênh lệch kiểm kê không phải tiền ra vào ngăn kéo.
   */
  private async cash(db: Tx | PrismaService, s: { id: string; accountId: string; openedAt: Date; openingAmount: Prisma.Decimal }) {
    const sum = async (where: Prisma.CashVoucherWhereInput) => {
      const rows = await db.cashVoucher.groupBy({ by: ['kind'], where: { accountId: s.accountId, ...where }, _sum: { amount: true } });
      const of = (kind: string) => rows.find((r) => r.kind === kind)?._sum.amount?.toNumber() ?? 0;
      return { thu: of('THU'), chi: of('CHI') };
    };
    const own = { salesOrder: { retailShiftId: s.id } };
    const others = { countResolution: null, OR: [{ salesOrderId: null }, { salesOrder: { retailShiftId: null } }, { salesOrder: { retailShiftId: { not: s.id } } }] };
    const sales = await sum({ isCancelled: false, ...own });
    const added = await sum({ isCancelled: false, createdAt: { gte: s.openedAt }, date: { gte: fromDay(vnDay(s.openedAt))! }, ...others });
    const undone = await sum({ isCancelled: true, createdAt: { lt: s.openedAt }, cancelledAt: { gte: s.openedAt }, ...others });
    const otherIn = added.thu + undone.chi, otherOut = added.chi + undone.thu;
    return { sales: sales.thu, otherIn, otherOut, expected: s.openingAmount.toNumber() + sales.thu + otherIn - otherOut };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('order.retail')
@Controller('retail-shifts')
export class RetailShiftsController {
  constructor(private readonly shifts: RetailShiftsService) {}

  @Get()
  list() {
    return this.shifts.list();
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.shifts.detail(id);
  }

  @Post()
  open(@Body() dto: OpenShiftDto, @CurrentUser() user: AuthUser) {
    return this.shifts.open(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post(':id/close')
  close(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseShiftDto, @CurrentUser() user: AuthUser) {
    return this.shifts.close(id, dto, user);
  }
}
