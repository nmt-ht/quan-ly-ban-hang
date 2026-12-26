import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsPositive, Matches, Min, ValidateNested } from 'class-validator';
import { CashCountSettlementKind, Prisma } from '@prisma/client';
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
import { documentDay } from '../../common/period-lock.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { bookBalance } from './cash-balance.js';
import { CashVouchersService } from './cash-vouchers.module.js';
import { COUNT_RESOLUTIONS, SETTLEMENT_PLANS, resolutionPlan } from './cash-count.rules.js';
import type { CountResolution } from './cash-count.rules.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class DenominationDto {
  @IsNumber() @IsPositive() value!: number; // mệnh giá
  @IsInt() @Min(0) count!: number; // số tờ
}

export class CashCountDto {
  @Text(60) accountId!: string;
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => DenominationDto) denominations!: DenominationDto[];
  @OptionalText(100) countedBy?: string;
  @OptionalText(500) note?: string;
}

export class ResolveCountDto {
  @IsIn(COUNT_RESOLUTIONS) option!: CountResolution;
  /** Ngày phiếu xử lý; mặc định ngày kiểm kê. Không được trước ngày kiểm kê. */
  @IsOptional() @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date?: string;
}

export class SettleCountDto {
  @IsEnum(CashCountSettlementKind) kind!: CashCountSettlementKind;
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @IsNumber() @IsPositive({ message: 'Số tiền phải lớn hơn 0' }) amount!: number;
  /** Người bồi thường, hoặc người nhận lại tiền. */
  @OptionalText(120) personName?: string;
  @OptionalText(300) note?: string;
}

export class CancelCountDto {
  @OptionalText(300) reason?: string;
}

/** Tổng tiền đếm được theo mệnh giá. */
export const countedTotal = (d: { value: number; count: number }[]) => d.reduce((s, x) => s + Math.round(x.value) * x.count, 0);

const INCLUDE = {
  account: { select: { name: true } }, createdBy: { select: { email: true } }, resolutionVoucher: { select: { code: true, isCancelled: true, date: true } },
  settlements: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], include: { voucher: { select: { code: true } } } },
} as const satisfies Prisma.CashCountInclude;
type Row = Prisma.CashCountGetPayload<{ include: typeof INCLUDE }>;

/** Phần đang treo ở 1381 / 3381 chưa xử lý tiếp. */
const pendingOf = (c: Row) =>
  c.isCancelled || c.resolution !== 'CHO_XU_LY' ? 0 : Math.abs(c.difference.toNumber()) - c.settlements.reduce((s, x) => (x.isCancelled ? s : s + x.amount.toNumber()), 0);

export const countToApi = (c: Row) => ({
  id: c.id, code: c.code, date: toDay(c.date)!, accountId: c.accountId, accountName: c.account.name,
  bookAmount: c.bookAmount.toNumber(), countedAmount: c.countedAmount.toNumber(), difference: c.difference.toNumber(),
  denominations: (c.denominations as { value: number; count: number }[] | null) ?? [], countedBy: c.countedBy, note: c.note,
  isCancelled: c.isCancelled, cancelReason: c.cancelReason, createdBy: c.createdBy.email,
  resolution: c.resolution, resolutionVoucherCode: c.resolutionVoucher?.code ?? null, pending: pendingOf(c),
  settlements: c.settlements.map((x) => ({
    id: x.id, kind: x.kind, date: toDay(x.date)!, amount: x.amount.toNumber(), personName: x.personName, note: x.note, voucherCode: x.voucher?.code ?? null,
    isCancelled: x.isCancelled, cancelReason: x.cancelReason, createdBy: x.createdByName,
  })),
});

/**
 * Kiểm kê quỹ tiền mặt KQ…: đếm tiền theo mệnh giá, so với số dư sổ sách tại cuối ngày kiểm kê (chốt lúc lưu). Chênh lệch (thừa hoặc
 * thiếu quỹ) ghi trên biên bản; "Xử lý chênh lệch" lập một phiếu thu (thừa) hoặc phiếu chi (thiếu) để sổ quỹ và sổ cái khớp số đếm: chờ xử lý
 * (Nợ 1381 / Có 3381) hoặc tính ngay vào chi phí khác / thu nhập khác (811 / 711).
 * Phần chờ xử lý được xử lý tiếp một hoặc nhiều lần: thu bồi thường, trả lại người nộp thừa, hoặc tính vào 811 / 711 khi không rõ nguyên nhân.
 */
@Injectable()
export class CashCountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly vouchers: CashVouchersService,
    private readonly ledger: LedgerService,
  ) {}

  async list(accountId?: string) {
    const rows = await this.prisma.cashCount.findMany({ where: accountId ? { accountId } : {}, include: INCLUDE, orderBy: [{ date: 'desc' }, { code: 'desc' }], take: 500 });
    return rows.map(countToApi);
  }

  /** Số dư sổ sách của một tài khoản tiền mặt vào cuối ngày — để màn hình kiểm kê hiện sẵn khi đang đếm. */
  async book(accountId: string, date: string) {
    if (!DAY.test(date)) throw new BadRequestException('Ngày phải có dạng YYYY-MM-DD');
    const account = await this.prisma.cashAccount.findUnique({ where: { id: accountId } });
    if (!account) throw new NotFoundException('Không tìm thấy tài khoản tiền.');
    return { accountId, date, bookAmount: await bookBalance(this.prisma, account, date) };
  }

  async create(dto: CashCountDto, user: AuthUser) {
    if (dto.date > vnDay()) throw new BadRequestException('Ngày kiểm kê không được sau hôm nay.');
    for (const d of dto.denominations) if (d.value !== Math.round(d.value)) throw new BadRequestException('Mệnh giá phải là số nguyên đồng.');
    return this.prisma.$transaction(async (tx) => {
      const account = await tx.cashAccount.findUnique({ where: { id: dto.accountId } });
      if (!account || !account.isActive) throw new BadRequestException('Tài khoản tiền không có hoặc đã ngừng dùng.');
      if (account.type !== 'TIEN_MAT') throw new BadRequestException('Kiểm kê quỹ chỉ dùng cho tài khoản tiền mặt.');
      // Mỗi mệnh giá một dòng: hai dòng cùng mệnh giá là nhập trùng.
      if (new Set(dto.denominations.map((d) => d.value)).size !== dto.denominations.length) throw new BadRequestException('Mỗi mệnh giá chỉ nhập một dòng.');
      const counted = countedTotal(dto.denominations);
      const book = await bookBalance(tx, account, dto.date);
      const code = await this.sequences.nextCode('KQ', tx);
      const c = await tx.cashCount.create({
        data: {
          code, date: fromDay(dto.date)!, accountId: account.id, bookAmount: book, countedAmount: counted, difference: counted - book,
          denominations: dto.denominations.filter((d) => d.count > 0).map((d) => ({ value: d.value, count: d.count })),
          countedBy: dto.countedBy ?? null, note: dto.note ?? null, createdById: user.id,
        },
        include: INCLUDE,
      });
      const diff = counted - book;
      await this.audit.log(tx, {
        action: 'cash_count.create', entityType: 'CashCount', entityId: c.id, entityCode: code,
        summary: `Kiểm kê quỹ ${code} · ${account.name} ngày ${dto.date}: đếm ${vnd(counted)}, sổ ${vnd(book)}, ${diff === 0 ? 'khớp' : diff > 0 ? `thừa ${vnd(diff)}` : `thiếu ${vnd(-diff)}`}`,
      });
      return countToApi(c);
    });
  }

  /** Lập phiếu thu / chi xử lý chênh lệch của một biên bản (một lần); số tiền là chênh lệch đã chốt lúc kiểm kê. */
  async resolve(id: string, dto: ResolveCountDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CashCount" WHERE "id" = ${id} FOR UPDATE`;
      const c = await tx.cashCount.findUnique({ where: { id }, include: INCLUDE });
      if (!c) throw new NotFoundException('Không tìm thấy biên bản kiểm kê.');
      if (c.isCancelled) throw new BadRequestException(`${c.code} đã huỷ.`);
      if (c.resolutionVoucherId) throw new BadRequestException(`${c.code} đã lập phiếu xử lý chênh lệch ${c.resolutionVoucher?.code ?? ''}.`);
      const diff = c.difference.toNumber();
      const plan = resolutionPlan(diff, dto.option);
      if (!plan) throw new BadRequestException(`${c.code} không có chênh lệch để xử lý.`);
      const countDay = toDay(c.date)!;
      const date = dto.date ?? countDay;
      if (date < countDay) throw new BadRequestException(`Ngày phiếu xử lý không được trước ngày kiểm kê (${countDay}).`);
      const amount = Math.abs(diff);
      const voucher = await this.vouchers.createIn(tx, {
        kind: plan.kind, date, category: plan.category, partnerType: 'KHAC', accountId: c.accountId, amount,
        description: `Xử lý chênh lệch kiểm kê quỹ ${c.code}: ${diff < 0 ? 'thiếu' : 'thừa'} ${vnd(amount)} · ${plan.label}`,
      }, user);
      const out = await tx.cashCount.update({ where: { id }, data: { resolution: dto.option, resolutionVoucherId: voucher.id }, include: INCLUDE });
      await this.audit.log(tx, {
        action: 'cash_count.resolve', entityType: 'CashCount', entityId: id, entityCode: c.code,
        summary: `Xử lý chênh lệch kiểm kê quỹ ${c.code}: ${diff < 0 ? 'thiếu' : 'thừa'} ${vnd(amount)} → ${plan.label} (phiếu ${voucher.code})`, related: [voucher.code],
      });
      return countToApi(out);
    });
  }

  private assertNotSettled(c: Row) {
    if (c.settlements.some((x) => !x.isCancelled)) throw new BadRequestException(`${c.code} đã xử lý tiếp phần thừa, thiếu đang treo: huỷ các lần xử lý đó trước.`);
  }

  /** Xử lý tiếp phần đang treo: thiếu thì thu bồi thường hoặc tính vào chi phí khác, thừa thì trả lại hoặc tính vào thu nhập khác. */
  async settle(id: string, dto: SettleCountDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CashCount" WHERE "id" = ${id} FOR UPDATE`;
      const c = await tx.cashCount.findUnique({ where: { id }, include: INCLUDE });
      if (!c) throw new NotFoundException('Không tìm thấy biên bản kiểm kê.');
      const pending = pendingOf(c), short = c.difference.toNumber() < 0;
      if (pending <= 0) throw new BadRequestException(`${c.code} không có khoản thừa, thiếu nào đang chờ xử lý.`);
      const plan = SETTLEMENT_PLANS[dto.kind];
      if (plan.short !== short) throw new BadRequestException(`${plan.label} không dùng cho biên bản ${short ? 'thiếu' : 'thừa'} quỹ.`);
      if (plan.category && !dto.personName) throw new BadRequestException(short ? 'Nhập người bồi thường.' : 'Nhập người nhận lại tiền.');
      const amount = Math.round(dto.amount);
      if (amount > pending) throw new BadRequestException(`${c.code} chỉ còn ${vnd(pending)} chờ xử lý.`);
      const day = await documentDay(tx, dto.date, `Xử lý tiếp ${c.code}`, [['ngày phiếu xử lý chênh lệch', toDay(c.resolutionVoucher!.date)]]);
      const text = `${plan.label}, kiểm kê quỹ ${c.code}${dto.personName ? `: ${dto.personName}` : ''}`;
      const voucher = plan.category
        ? await this.vouchers.createIn(tx, { kind: short ? 'THU' : 'CHI', date: day, category: await this.vouchers.systemCategory(tx, plan.category), partnerType: 'KHAC', accountId: c.accountId, amount, description: text }, user)
        : null;
      const x = await tx.cashCountSettlement.create({
        data: { countId: id, kind: dto.kind, date: fromDay(day)!, amount, personName: dto.personName ?? null, note: dto.note ?? null, voucherId: voucher?.id ?? null, createdById: user.id, createdByName: user.name },
      });
      if (plan.entry && (await this.ledger.isLedgerActive(tx, day))) {
        await this.ledger.postEntry(tx, {
          date: day, source: 'CASH_COUNT', refType: 'CashCountSettlement', refId: x.id, createdById: user.id, description: text,
          lines: [{ accountCode: plan.entry.debit, debit: amount }, { accountCode: plan.entry.credit, credit: amount }],
        });
      }
      await this.audit.log(tx, {
        action: 'cash_count.settle', entityType: 'CashCount', entityId: id, entityCode: c.code, related: voucher ? [voucher.code] : [], summary: `${text}: ${vnd(amount)}${voucher ? ` (phiếu ${voucher.code})` : ''}`,
      });
      return countToApi(await tx.cashCount.findUniqueOrThrow({ where: { id }, include: INCLUDE }));
    });
  }

  async cancelSettlement(id: string, settlementId: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CashCount" WHERE "id" = ${id} FOR UPDATE`;
      const x = await tx.cashCountSettlement.findFirst({ where: { id: settlementId, countId: id }, include: { count: { select: { code: true } }, voucher: { select: { code: true } } } });
      if (!x) throw new NotFoundException('Không tìm thấy lần xử lý này.');
      if (x.isCancelled) throw new BadRequestException('Lần xử lý này đã huỷ rồi.');
      const why = `Huỷ ${SETTLEMENT_PLANS[x.kind].label.toLowerCase()}, kiểm kê quỹ ${x.count.code}${reason ? `: ${reason}` : ''}`;
      const day = await documentDay(tx, toDay(x.date)!, why);
      if (x.voucherId) await this.vouchers.cancelIn(tx, x.voucherId, why, user);
      await this.ledger.reverseEntriesFor(tx, 'CashCountSettlement', x.id, { date: day, createdById: user.id, description: why });
      await tx.cashCountSettlement.update({ where: { id: x.id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() } });
      await this.audit.log(tx, { action: 'cash_count.settle_cancel', entityType: 'CashCount', entityId: id, entityCode: x.count.code, related: x.voucher ? [x.voucher.code] : [], summary: `${why} (${vnd(x.amount)})` });
      return countToApi(await tx.cashCount.findUniqueOrThrow({ where: { id }, include: INCLUDE }));
    });
  }

  /** Huỷ phiếu xử lý chênh lệch (chọn nhầm cách xử lý): biên bản trở lại chưa xử lý. */
  async unresolve(id: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CashCount" WHERE "id" = ${id} FOR UPDATE`;
      const c = await tx.cashCount.findUnique({ where: { id }, include: INCLUDE });
      if (!c) throw new NotFoundException('Không tìm thấy biên bản kiểm kê.');
      if (!c.resolutionVoucherId) throw new BadRequestException(`${c.code} chưa lập phiếu xử lý chênh lệch.`);
      this.assertNotSettled(c);
      await this.vouchers.cancelIn(tx, c.resolutionVoucherId, `Huỷ xử lý chênh lệch kiểm kê quỹ ${c.code}${reason ? `: ${reason}` : ''}`, user);
      const out = await tx.cashCount.update({ where: { id }, data: { resolution: null, resolutionVoucherId: null }, include: INCLUDE });
      await this.audit.log(tx, {
        action: 'cash_count.unresolve', entityType: 'CashCount', entityId: id, entityCode: c.code,
        summary: `Huỷ phiếu xử lý chênh lệch của biên bản ${c.code}${reason ? `: ${reason}` : ''}`, related: c.resolutionVoucher ? [c.resolutionVoucher.code] : [],
      });
      return countToApi(out);
    });
  }

  async cancel(id: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CashCount" WHERE "id" = ${id} FOR UPDATE`;
      const c = await tx.cashCount.findUnique({ where: { id }, include: INCLUDE });
      if (!c) throw new NotFoundException('Không tìm thấy biên bản kiểm kê.');
      if (c.isCancelled) throw new BadRequestException(`${c.code} đã huỷ rồi.`);
      this.assertNotSettled(c);
      // Biên bản đã xử lý chênh lệch: huỷ luôn phiếu thu / chi đã lập (cùng transaction), nếu không quỹ vẫn mang chênh lệch của biên bản đã huỷ.
      if (c.resolutionVoucherId) await this.vouchers.cancelIn(tx, c.resolutionVoucherId, `Huỷ biên bản kiểm kê quỹ ${c.code}`, user);
      const out = await tx.cashCount.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date(), resolution: null, resolutionVoucherId: null }, include: INCLUDE });
      await this.audit.log(tx, { action: 'cash_count.cancel', entityType: 'CashCount', entityId: id, entityCode: c.code, summary: `Huỷ biên bản kiểm kê quỹ ${c.code}${reason ? `: ${reason}` : ''}` });
      return countToApi(out);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('cash-counts')
export class CashCountsController {
  constructor(private readonly svc: CashCountsService) {}

  @RequirePermissions('voucher.view')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions('voucher.view')
  @Get('book/:accountId/:date')
  book(@Param('accountId') accountId: string, @Param('date') date: string) {
    return this.svc.book(accountId, date);
  }

  @RequirePermissions('voucher.manage_account')
  @Post()
  create(@Body() dto: CashCountDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('voucher.manage_account')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelCountDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancel(id, dto.reason, user);
  }

  @RequirePermissions('voucher.manage_account')
  @Post(':id/resolve')
  @HttpCode(HttpStatus.OK)
  resolve(@Param('id') id: string, @Body() dto: ResolveCountDto, @CurrentUser() user: AuthUser) {
    return this.svc.resolve(id, dto, user);
  }

  @RequirePermissions('voucher.manage_account')
  @Post(':id/unresolve')
  @HttpCode(HttpStatus.OK)
  unresolve(@Param('id') id: string, @Body() dto: CancelCountDto, @CurrentUser() user: AuthUser) {
    return this.svc.unresolve(id, dto.reason, user);
  }

  @RequirePermissions('voucher.manage_account')
  @Post(':id/settle')
  @HttpCode(HttpStatus.OK)
  settle(@Param('id') id: string, @Body() dto: SettleCountDto, @CurrentUser() user: AuthUser) {
    return this.svc.settle(id, dto, user);
  }

  @RequirePermissions('voucher.manage_account')
  @Post(':id/settlements/:settlementId/cancel')
  @HttpCode(HttpStatus.OK)
  cancelSettlement(@Param('id') id: string, @Param('settlementId') settlementId: string, @Body() dto: CancelCountDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancelSettlement(id, settlementId, dto.reason, user);
  }
}
