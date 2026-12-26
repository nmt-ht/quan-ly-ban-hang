import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsInt, IsNumber, IsOptional, IsPositive, Matches, Max, Min } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { assertMonthOpen, dmy, documentDay } from '../../common/period-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { dueRevenue, lastPeriod } from '../accounting/deferred.rules.js';
import { CashVouchersService } from './cash-vouchers.module.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;

export class DeferredRevenueDto {
  @Text(60) customerId!: string;
  @Text(200) name!: string;
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(60) accountId!: string;
  /** Chưa thuế. */
  @IsNumber() @IsPositive({ message: 'Số tiền phải lớn hơn 0' }) amount!: number;
  @IsOptional() @IsIn([0, 5, 8, 10], { message: 'Thuế suất phải là 0, 5, 8 hoặc 10' }) vatRate?: number;
  @Matches(PERIOD, { message: 'Tháng đầu phải có dạng YYYY-MM' }) startPeriod!: string;
  @IsInt() @Min(1, { message: 'Số tháng phải từ 1' }) @Max(120, { message: 'Số tháng tối đa 120' }) months!: number;
  @IsOptional() @Matches(/^511\d*$/, { message: 'Tài khoản doanh thu phải là 511 hoặc TK chi tiết của nó' }) revenueAccount?: string;
  @OptionalText(20) invoiceSeries?: string;
  @OptionalText(20) invoiceNo?: string;
}

export class DeferredPeriodDto {
  @Matches(PERIOD, { message: 'Kỳ phải có dạng YYYY-MM' }) period!: string;
}

export class DeferredEndDto {
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(300) reason!: string;
  /** Có quỹ trả = hoàn phần còn lại cho khách; không có = phần còn lại vào doanh thu. */
  @OptionalText(60) refundAccountId?: string;
  /** Hoá đơn điều chỉnh giảm khi hoàn tiền. */
  @OptionalText(20) invoiceNo?: string;
}

export class DeferredCancelDto {
  @OptionalText(300) reason?: string;
}

const INCLUDE = {
  customer: { select: { code: true, name: true, companyName: true } }, voucher: { select: { code: true } }, refundVoucher: { select: { code: true } }, entries: { orderBy: { period: 'asc' } },
} as const satisfies Prisma.DeferredRevenueInclude;
type Row = Prisma.DeferredRevenueGetPayload<{ include: typeof INCLUDE }>;
const buyer = (d: Pick<Row, 'customer'>) => `${d.customer.code} ${d.customer.companyName || d.customer.name}`;

const toApi = (d: Row) => {
  const amount = d.amount.toNumber(), recognized = d.recognized.toNumber(), open = !d.isCancelled && d.status !== 'KET_THUC';
  return {
    id: d.id, code: d.code, customerId: d.customerId, customerName: buyer(d), name: d.name, date: toDay(d.date)!, amount, vatRate: d.vatRate.toNumber(), vat: d.vat.toNumber(),
    startPeriod: d.startPeriod, endPeriod: lastPeriod(d.startPeriod, d.months), months: d.months, revenueAccount: d.revenueAccount, recognized, remaining: open ? amount - recognized : 0,
    status: d.status, invoiceSeries: d.invoiceSeries, invoiceNo: d.invoiceNo, voucherCode: d.voucher.code, isCancelled: d.isCancelled, cancelReason: d.cancelReason, createdBy: d.createdByName,
    ended: d.endDate ? { date: toDay(d.endDate)!, reason: d.endReason, amount: d.endAmount?.toNumber() ?? 0, vat: d.endVat?.toNumber() ?? null, invoiceNo: d.endInvoiceNo, voucherCode: d.refundVoucher?.code ?? null } : null,
    entries: d.entries.map((e) => ({ period: e.period, amount: e.amount.toNumber() })),
  };
};

/**
 * Doanh thu nhận trước (TK 3387): khách trả một lần cho nhiều tháng. Tiền thu ghi Có 3387 cả thuế rồi tách phần thuế sang 3331, mỗi tháng ghi nhận
 * Nợ 3387 / Có 511. Không đi qua công nợ khách hàng (131).
 */
@Injectable()
export class DeferredRevenuesService {
  constructor(
    private readonly prisma: PrismaService, private readonly sequences: SequenceService, private readonly ledger: LedgerService, private readonly audit: AuditService,
    private readonly vouchers: CashVouchersService,
  ) {}

  async list() {
    return (await this.prisma.deferredRevenue.findMany({ include: INCLUDE, orderBy: [{ date: 'desc' }, { code: 'desc' }], take: 1000 })).map(toApi);
  }

  async create(dto: DeferredRevenueDto, user: AuthUser) {
    if (!user.permissions.includes('voucher.create_receipt')) throw new ForbiddenException('Ghi khoản nhận trước thì lập phiếu thu: chức vụ của bạn chưa có quyền lập phiếu thu.');
    return this.prisma.$transaction(async (tx) => {
      const day = await documentDay(tx, dto.date, 'Doanh thu nhận trước');
      if (dto.startPeriod < day.slice(0, 7)) throw new BadRequestException('Tháng ghi nhận đầu tiên không được trước tháng thu tiền.');
      const customer = await tx.customer.findUnique({ where: { id: dto.customerId }, select: { code: true, name: true, companyName: true } });
      if (!customer) throw new BadRequestException('Chọn khách hàng.');
      const revenueAccount = dto.revenueAccount || '511';
      await this.ledger.assertPostable(tx, [revenueAccount]);
      const amount = Math.round(dto.amount), vat = Math.round((amount * (dto.vatRate ?? 0)) / 100), code = await this.sequences.nextCode('DTN', tx);
      const v = await this.vouchers.createIn(tx, {
        kind: 'THU', date: day, category: await this.vouchers.systemCategory(tx, 'deferredIn'), partnerType: 'KHAC', accountId: dto.accountId, amount: amount + vat, description: `${code} ${buyer({ customer })}: ${dto.name}`,
      }, user);
      const d = await tx.deferredRevenue.create({
        data: {
          code, customerId: dto.customerId, name: dto.name, date: fromDay(day)!, amount, vatRate: dto.vatRate ?? 0, vat, startPeriod: dto.startPeriod, months: dto.months, revenueAccount,
          invoiceSeries: dto.invoiceSeries ?? null, invoiceNo: dto.invoiceNo ?? null, voucherId: v.id, createdById: user.id, createdByName: user.name,
        },
        include: INCLUDE,
      });
      if (vat && (await this.ledger.isLedgerActive(tx, day))) {
        await this.ledger.postEntry(tx, {
          date: day, source: 'DEFERRED', refType: 'DeferredRevenue', refId: d.id, createdById: user.id, description: `Thuế GTGT của doanh thu nhận trước ${code}`,
          lines: [{ accountCode: '3387', debit: vat }, { accountCode: '3331', credit: vat }],
        });
      }
      await this.audit.log(tx, {
        action: 'deferred_revenue.create', entityType: 'DeferredRevenue', entityId: d.id, entityCode: code, related: [customer.code, v.code],
        summary: `Doanh thu nhận trước ${code} · ${buyer(d)}: ${dto.name}, ${vnd(amount)} + thuế ${vnd(vat)}, ghi nhận trong ${dto.months} tháng từ ${dmy(dto.startPeriod)}`,
      });
      return toApi(d);
    });
  }

  private async locked(tx: Prisma.TransactionClient, id: string): Promise<Row> {
    await tx.$queryRaw`SELECT "id" FROM "DeferredRevenue" WHERE "id" = ${id} FOR UPDATE`;
    const d = await tx.deferredRevenue.findUnique({ where: { id }, include: INCLUDE });
    if (!d) throw new NotFoundException('Không tìm thấy khoản doanh thu nhận trước.');
    if (d.isCancelled) throw new BadRequestException(`${d.code} đã huỷ.`);
    return d;
  }

  async cancel(id: string, reason: string | undefined, user: AuthUser) {
    if (!user.permissions.includes('voucher.cancel')) throw new ForbiddenException('Huỷ khoản này sẽ huỷ phiếu thu: chức vụ của bạn chưa có quyền huỷ phiếu.');
    return this.prisma.$transaction(async (tx) => {
      const d = await this.locked(tx, id);
      if (d.entries.length) throw new BadRequestException(`${d.code} đã ghi nhận doanh thu đến tháng ${dmy(d.entries.at(-1)!.period)}: huỷ ghi nhận các tháng đó trước, hoặc dùng Kết thúc sớm.`);
      if (d.status === 'KET_THUC') throw new BadRequestException(`${d.code} đã kết thúc: huỷ kết thúc trước.`);
      const why = `Huỷ doanh thu nhận trước ${d.code}${reason ? `: ${reason}` : ''}`;
      await this.vouchers.cancelIn(tx, d.voucherId, why, user);
      await this.ledger.reverseEntriesFor(tx, 'DeferredRevenue', id, { date: toDay(d.date)!, createdById: user.id, description: why });
      const s = await tx.deferredRevenue.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, { action: 'deferred_revenue.cancel', entityType: 'DeferredRevenue', entityId: id, entityCode: d.code, related: [d.voucher.code], summary: `${why} (${vnd(d.amount)})` });
      return toApi(s);
    });
  }

  /** Ghi nhận doanh thu của một tháng cho mọi khoản, bù cả các tháng trước còn sót. Một bút toán cho cả tháng. */
  async recognize(period: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const date = await assertMonthOpen(tx, period, 'Ghi nhận doanh thu nhận trước');
      await tx.$queryRaw`SELECT "id" FROM "DeferredRevenue" ORDER BY "id" FOR UPDATE`; // không chạy xen với lần ghi nhận hay kết thúc khác
      const items = await tx.deferredRevenue.findMany({ where: { status: 'DANG_PHAN_BO', isCancelled: false, startPeriod: { lte: period } }, include: { entries: true } });
      const byAccount = new Map<string, number>();
      let total = 0, count = 0;
      for (const d of items) {
        if (d.entries.some((e) => e.period >= period)) continue; // tháng này hoặc tháng sau đã ghi nhận
        const amount = d.amount.toNumber(), recognized = d.recognized.toNumber(), due = dueRevenue({ amount, months: d.months, startPeriod: d.startPeriod, recognized }, period);
        if (due <= 0) continue;
        await tx.deferredRevenueEntry.create({ data: { itemId: d.id, period, amount: due } });
        await tx.deferredRevenue.update({ where: { id: d.id }, data: { recognized: recognized + due, status: recognized + due >= amount ? 'HET_PHAN_BO' : 'DANG_PHAN_BO' } });
        byAccount.set(d.revenueAccount, (byAccount.get(d.revenueAccount) ?? 0) + due);
        total += due;
        count++;
      }
      if (total > 0) {
        if (await this.ledger.isLedgerActive(tx, date)) {
          await this.ledger.postEntry(tx, {
            date, source: 'DEFERRED', refType: 'DeferredRecognition', refId: period, createdById: user.id, description: `Ghi nhận doanh thu nhận trước tháng ${dmy(period)}`,
            lines: [{ accountCode: '3387', debit: total }, ...[...byAccount].map(([accountCode, credit]) => ({ accountCode, credit }))],
          });
        }
        await this.audit.log(tx, { action: 'deferred_revenue.recognize', entityType: 'DeferredRevenue', entityId: period, summary: `Ghi nhận doanh thu nhận trước tháng ${dmy(period)}: ${count} khoản, ${vnd(total)}` });
      }
      return { period, total, count };
    });
  }

  async undoRecognition(period: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const date = await assertMonthOpen(tx, period, 'Huỷ ghi nhận doanh thu nhận trước', true);
      await tx.$queryRaw`SELECT "id" FROM "DeferredRevenue" ORDER BY "id" FOR UPDATE`;
      const rows = await tx.deferredRevenueEntry.findMany({ where: { period }, include: { item: { select: { code: true, status: true } } } });
      if (!rows.length) throw new BadRequestException(`Tháng ${dmy(period)} chưa ghi nhận.`);
      const later = await tx.deferredRevenueEntry.findFirst({ where: { period: { gt: period } }, orderBy: { period: 'desc' }, select: { period: true } });
      if (later) throw new BadRequestException(`Đã ghi nhận tháng ${dmy(later.period)}: huỷ tháng đó trước.`);
      const ended = rows.find((r) => r.item.status === 'KET_THUC');
      if (ended) throw new BadRequestException(`${ended.item.code} đã kết thúc theo số đã ghi nhận này: huỷ kết thúc trước.`);
      for (const r of rows) await tx.deferredRevenue.update({ where: { id: r.itemId }, data: { recognized: { decrement: r.amount }, status: 'DANG_PHAN_BO' } });
      await tx.deferredRevenueEntry.deleteMany({ where: { period } });
      await this.ledger.clearEntriesFor(tx, 'DeferredRecognition', period, { date, createdById: user.id, description: `Huỷ ghi nhận doanh thu nhận trước tháng ${dmy(period)}` });
      const total = rows.reduce((s, r) => s + r.amount.toNumber(), 0);
      await this.audit.log(tx, { action: 'deferred_revenue.recognize_undo', entityType: 'DeferredRevenue', entityId: period, summary: `Huỷ ghi nhận doanh thu nhận trước tháng ${dmy(period)}: ${rows.length} khoản, ${vnd(total)}` });
      return { period, total, count: rows.length };
    });
  }

  /** Kết thúc sớm: phần chưa ghi nhận vào doanh thu, hoặc trả lại khách (cả thuế) bằng phiếu chi. */
  async end(id: string, dto: DeferredEndDto, user: AuthUser) {
    if (dto.refundAccountId && !user.permissions.includes('voucher.create_payment')) throw new ForbiddenException('Hoàn tiền thì lập phiếu chi: chức vụ của bạn chưa có quyền lập phiếu chi.');
    return this.prisma.$transaction(async (tx) => {
      const d = await this.locked(tx, id);
      if (d.status !== 'DANG_PHAN_BO') throw new BadRequestException(d.status === 'KET_THUC' ? `${d.code} đã kết thúc.` : `${d.code} đã ghi nhận hết doanh thu.`);
      const day = await documentDay(tx, dto.date, `Kết thúc ${d.code}`, [['ngày thu tiền', toDay(d.date)]]);
      const last = d.entries.at(-1)?.period;
      if (last && last > day.slice(0, 7)) throw new BadRequestException(`${d.code} đã ghi nhận đến tháng ${dmy(last)}: chọn ngày từ tháng đó trở đi.`);
      const rest = d.amount.toNumber() - d.recognized.toNumber();
      // Thuế hoàn theo tỷ lệ phần còn lại, để khoản chưa ghi nhận đồng nào hoàn đúng số thuế đã thu.
      const vatBack = dto.refundAccountId ? Math.round((d.vat.toNumber() * rest) / d.amount.toNumber()) : 0;
      const v = dto.refundAccountId ? await this.vouchers.createIn(tx, {
        kind: 'CHI', date: day, category: await this.vouchers.systemCategory(tx, 'deferredBack'), partnerType: 'KHAC', accountId: dto.refundAccountId, amount: rest + vatBack, description: `Hoàn ${d.code} ${buyer(d)}: ${dto.reason}`,
      }, user) : null;
      if ((!v || vatBack) && (await this.ledger.isLedgerActive(tx, day))) {
        await this.ledger.postEntry(tx, {
          date: day, source: 'DEFERRED', refType: 'DeferredRevenueEnd', refId: id, createdById: user.id, description: `Kết thúc doanh thu nhận trước ${d.code}: ${dto.reason}`,
          lines: v ? [{ accountCode: '3331', debit: vatBack }, { accountCode: '3387', credit: vatBack }] : [{ accountCode: '3387', debit: rest }, { accountCode: d.revenueAccount, credit: rest }],
        });
      }
      const s = await tx.deferredRevenue.update({
        where: { id }, include: INCLUDE,
        data: { status: 'KET_THUC', endDate: fromDay(day), endReason: dto.reason, endAmount: rest, endVat: v ? vatBack : null, endInvoiceNo: v ? (dto.invoiceNo ?? null) : null, refundVoucherId: v?.id ?? null },
      });
      await this.audit.log(tx, {
        action: 'deferred_revenue.end', entityType: 'DeferredRevenue', entityId: id, entityCode: d.code, related: v ? [v.code] : [],
        summary: `Kết thúc doanh thu nhận trước ${d.code} · ${buyer(d)}: ${v ? `hoàn khách ${vnd(rest + vatBack)} (phiếu ${v.code})` : `${vnd(rest)} còn lại vào doanh thu`} · ${dto.reason}`,
      });
      return toApi(s);
    });
  }

  async undoEnd(id: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const d = await this.locked(tx, id);
      if (d.status !== 'KET_THUC') throw new BadRequestException(`${d.code} chưa kết thúc.`);
      if (d.refundVoucherId && !user.permissions.includes('voucher.cancel')) throw new ForbiddenException('Huỷ kết thúc sẽ huỷ phiếu chi hoàn tiền: chức vụ của bạn chưa có quyền huỷ phiếu.');
      const day = await documentDay(tx, toDay(d.endDate)!, `Huỷ kết thúc ${d.code}`), why = `Huỷ kết thúc doanh thu nhận trước ${d.code}`;
      if (d.refundVoucherId) await this.vouchers.cancelIn(tx, d.refundVoucherId, why, user);
      await this.ledger.clearEntriesFor(tx, 'DeferredRevenueEnd', id, { date: day, createdById: user.id, description: why });
      const s = await tx.deferredRevenue.update({
        where: { id }, include: INCLUDE, data: { status: 'DANG_PHAN_BO', endDate: null, endReason: null, endAmount: null, endVat: null, endInvoiceNo: null, refundVoucherId: null },
      });
      await this.audit.log(tx, { action: 'deferred_revenue.end_undo', entityType: 'DeferredRevenue', entityId: id, entityCode: d.code, related: d.refundVoucher ? [d.refundVoucher.code] : [], summary: `${why}, tiếp tục ghi nhận hằng tháng` });
      return toApi(s);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/deferred-revenues')
export class DeferredRevenuesController {
  constructor(private readonly svc: DeferredRevenuesService) {}

  @RequirePermissions('accounting.view')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions('accounting.manual')
  @Post()
  create(@Body() dto: DeferredRevenueDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post('recognize')
  @HttpCode(HttpStatus.OK)
  recognize(@Body() dto: DeferredPeriodDto, @CurrentUser() user: AuthUser) {
    return this.svc.recognize(dto.period, user);
  }

  @RequirePermissions('accounting.manual')
  @Post('recognize/undo')
  @HttpCode(HttpStatus.OK)
  undoRecognition(@Body() dto: DeferredPeriodDto, @CurrentUser() user: AuthUser) {
    return this.svc.undoRecognition(dto.period, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: DeferredCancelDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancel(id, dto.reason, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/end')
  @HttpCode(HttpStatus.OK)
  end(@Param('id') id: string, @Body() dto: DeferredEndDto, @CurrentUser() user: AuthUser) {
    return this.svc.end(id, dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/end/undo')
  @HttpCode(HttpStatus.OK)
  undoEnd(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.undoEnd(id, user);
  }
}
