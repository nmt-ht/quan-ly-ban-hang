import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsNumber, IsOptional, IsPositive, Matches, Max, Min, ValidateNested } from 'class-validator';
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
import { vnd } from '../../audit/audit.diff.js';
import { LedgerLineInput, LedgerService } from '../accounting/ledger.service.js';
import { CashVouchersService } from './cash-vouchers.module.js';
import { SPEND_ACCOUNTS, outstanding, settle } from './advance.rules.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MESSAGE = { message: 'Ngày phải có dạng YYYY-MM-DD' };

export class AdvanceDto {
  @Text(60) employeeId!: string;
  @Matches(DAY, DAY_MESSAGE) date!: string;
  @Text(60) accountId!: string; // quỹ hoặc tài khoản ngân hàng chi tiền
  @IsNumber() @IsPositive({ message: 'Số tiền tạm ứng phải lớn hơn 0' }) amount!: number;
  @Text(300) purpose!: string;
  @IsOptional() @Matches(DAY, DAY_MESSAGE) dueDate?: string;
}

export class SettlementLineDto {
  @Text(10) accountCode!: string;
  @OptionalText(200) description?: string;
  @IsNumber() @IsPositive({ message: 'Số tiền từng dòng phải lớn hơn 0' }) amount!: number; // chưa thuế
  @IsOptional() @IsNumber() @Min(0) @Max(100) vatRate?: number;
  @OptionalText(20) invoiceSeries?: string;
  @OptionalText(30) invoiceNo?: string;
  @IsOptional() @Matches(DAY, DAY_MESSAGE) invoiceDate?: string;
  @OptionalText(200) sellerName?: string;
  @OptionalText(20) sellerTaxCode?: string;
}

export class SettlementDto {
  @Matches(DAY, DAY_MESSAGE) date!: string;
  @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => SettlementLineDto) lines!: SettlementLineDto[];
  /** Tiền thừa nhân viên nộp lại lần này. */
  @IsOptional() @IsNumber() @Min(0) refund?: number;
  /** Quỹ nhận tiền hoàn hoặc chi thêm. */
  @OptionalText(60) accountId?: string;
  @OptionalText(300) note?: string;
}

export class CancelAdvanceDto {
  @OptionalText(300) reason?: string;
}

const INCLUDE = {
  employee: { select: { code: true, name: true } }, voucher: { select: { code: true } },
  settlements: { include: { lines: { orderBy: { sortOrder: 'asc' } }, voucher: { select: { code: true } } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] },
} as const satisfies Prisma.AdvanceInclude;
type Row = Prisma.AdvanceGetPayload<{ include: typeof INCLUDE }>;

const money = (s: { spent: Prisma.Decimal; refund: Prisma.Decimal; topUp: Prisma.Decimal }) => ({ spent: s.spent.toNumber(), refund: s.refund.toNumber(), topUp: s.topUp.toNumber() });
const remainingOf = (a: Row) => (a.isCancelled ? 0 : outstanding(a.amount.toNumber(), a.settlements.filter((s) => !s.isCancelled).map(money)));

const toApi = (a: Row) => ({
  id: a.id, code: a.code, date: toDay(a.date)!, dueDate: toDay(a.dueDate), employeeId: a.employeeId, employeeCode: a.employee.code, employeeName: a.employee.name,
  purpose: a.purpose, amount: a.amount.toNumber(), remaining: remainingOf(a), voucherCode: a.voucher.code,
  isCancelled: a.isCancelled, cancelReason: a.cancelReason, createdBy: a.createdByName,
  settlements: a.settlements.map((s) => ({
    id: s.id, date: toDay(s.date)!, ...money(s), note: s.note, voucherCode: s.voucher?.code ?? null, isCancelled: s.isCancelled, cancelReason: s.cancelReason,
    lines: s.lines.map((l) => ({
      accountCode: l.accountCode, description: l.description, amount: l.amount.toNumber(), vatRate: l.vatRate.toNumber(), vat: l.vat.toNumber(),
      invoiceSeries: l.invoiceSeries, invoiceNo: l.invoiceNo, invoiceDate: toDay(l.invoiceDate), sellerName: l.sellerName, sellerTaxCode: l.sellerTaxCode,
    })),
  })),
});

/**
 * Tạm ứng nhân viên TU… (as MISA: phiếu chi tạm ứng rồi quyết toán tạm ứng). Chi tiền: Nợ 141 / Có tiền. Quyết toán: Nợ chi phí, Nợ 133 / Có 141;
 * tiền thừa nộp lại bằng phiếu thu (Có 141), thiếu thì chi thêm bằng phiếu chi (Nợ 141). Quyết toán được nhiều lần cho đến khi hết.
 */
@Injectable()
export class AdvancesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly vouchers: CashVouchersService,
  ) {}

  async list() {
    return (await this.prisma.advance.findMany({ include: INCLUDE, orderBy: [{ date: 'desc' }, { code: 'desc' }], take: 1000 })).map(toApi);
  }

  /** Nhân viên để chọn: chỉ mã và tên, không kèm lương (người lập tạm ứng không cần quyền xem lương). */
  employees() {
    return this.prisma.employee.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true }, orderBy: { code: 'asc' } });
  }

  async create(dto: AdvanceDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const employee = await tx.employee.findUnique({ where: { id: dto.employeeId } });
      if (!employee || !employee.isActive) throw new BadRequestException('Chọn nhân viên đang làm việc.');
      const day = await documentDay(tx, dto.date, 'Tạm ứng');
      if (dto.dueDate && dto.dueDate < day) throw new BadRequestException('Hạn quyết toán không được trước ngày tạm ứng.');
      const amount = Math.round(dto.amount);
      const code = await this.sequences.nextCode('TU', tx);
      const voucher = await this.vouchers.createIn(tx, {
        kind: 'CHI', date: day, category: await this.vouchers.systemCategory(tx, 'advance'), partnerType: 'KHAC', accountId: dto.accountId, amount, description: `Tạm ứng ${code} cho ${employee.name}: ${dto.purpose}`,
      }, user);
      const a = await tx.advance.create({
        data: { code, date: fromDay(day)!, employeeId: employee.id, purpose: dto.purpose, amount, dueDate: dto.dueDate ? fromDay(dto.dueDate) : null, voucherId: voucher.id, createdById: user.id, createdByName: user.name },
        include: INCLUDE,
      });
      await this.audit.log(tx, {
        action: 'advance.create', entityType: 'Advance', entityId: a.id, entityCode: code, summary: `Tạm ứng ${code} cho ${employee.code} ${employee.name}: ${vnd(amount)} · ${dto.purpose} (phiếu ${voucher.code})`, related: [voucher.code],
      });
      return toApi(a);
    });
  }

  private async lock(tx: Prisma.TransactionClient, id: string): Promise<Row> {
    await tx.$queryRaw`SELECT "id" FROM "Advance" WHERE "id" = ${id} FOR UPDATE`;
    const a = await tx.advance.findUnique({ where: { id }, include: INCLUDE });
    if (!a) throw new NotFoundException('Không tìm thấy phiếu tạm ứng.');
    if (a.isCancelled) throw new BadRequestException(`${a.code} đã huỷ.`);
    return a;
  }

  async settle(id: string, dto: SettlementDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const a = await this.lock(tx, id);
      const day = await documentDay(tx, dto.date, `Quyết toán ${a.code}`, [['ngày tạm ứng', toDay(a.date)]]);
      const lines = dto.lines.map((l, sortOrder) => {
        const amount = Math.round(l.amount), vatRate = l.vatRate ?? 0, vat = Math.round((amount * vatRate) / 100);
        if (!SPEND_ACCOUNTS.includes(l.accountCode)) throw new BadRequestException(`Tài khoản ${l.accountCode} không dùng khi quyết toán tạm ứng (chỉ ${SPEND_ACCOUNTS.join(', ')}).`);
        if ((vat && !l.invoiceNo) || (l.invoiceNo && !l.sellerName)) throw new BadRequestException(`Dòng ${sortOrder + 1}: nhập đủ số hoá đơn và tên người bán để kê khai thuế.`);
        if (l.invoiceDate && l.invoiceDate > day) throw new BadRequestException(`Dòng ${sortOrder + 1}: ngày hoá đơn sau ngày quyết toán.`);
        return {
          sortOrder, accountCode: l.accountCode, description: l.description ?? null, amount, vatRate, vat, invoiceSeries: l.invoiceSeries ?? null, invoiceNo: l.invoiceNo ?? null,
          invoiceDate: l.invoiceDate ? fromDay(l.invoiceDate) : null, sellerName: l.sellerName ?? null, sellerTaxCode: l.sellerTaxCode ?? null,
        };
      });
      await this.assertNewInvoices(tx, lines);
      const spent = lines.reduce((s, l) => s + l.amount + l.vat, 0);
      const m = settle(remainingOf(a), spent, Math.round(dto.refund ?? 0));
      if (typeof m === 'string') throw new BadRequestException(m);
      const cash = m.refund || m.topUp;
      if (cash && !dto.accountId) throw new BadRequestException(m.refund ? 'Chọn quỹ nhận tiền hoàn lại.' : 'Chọn quỹ chi thêm phần thiếu.');
      const who = a.employee.name;
      const voucher = cash ? await this.vouchers.createIn(tx, {
        kind: m.refund ? 'THU' : 'CHI', date: day, category: await this.vouchers.systemCategory(tx, m.refund ? 'refund' : 'advance'), partnerType: 'KHAC', accountId: dto.accountId!, amount: cash,
        description: `${m.refund ? 'Hoàn tạm ứng' : 'Chi thêm tạm ứng'} ${a.code}: ${who}`,
      }, user) : null;
      const s = await tx.advanceSettlement.create({
        data: { advanceId: id, date: fromDay(day)!, ...m, note: dto.note ?? null, voucherId: voucher?.id ?? null, createdById: user.id, createdByName: user.name, lines: { create: lines } },
      });
      if (spent && (await this.ledger.isLedgerActive(tx, day))) {
        const byAccount = new Map<string, number>();
        for (const l of lines) byAccount.set(l.accountCode, (byAccount.get(l.accountCode) ?? 0) + l.amount);
        const entry: LedgerLineInput[] = [...byAccount].map(([accountCode, debit]) => ({ accountCode, debit }));
        entry.push({ accountCode: '133', debit: lines.reduce((x, l) => x + l.vat, 0) }, { accountCode: '141', credit: spent });
        await this.ledger.postEntry(tx, {
          date: day, source: 'ADVANCE', refType: 'AdvanceSettlement', refId: s.id, createdById: user.id, description: `Quyết toán tạm ứng ${a.code} ${who}${dto.note ? `: ${dto.note}` : ''}`, lines: entry,
        });
      }
      const out = toApi(await tx.advance.findUniqueOrThrow({ where: { id }, include: INCLUDE }));
      await this.audit.log(tx, {
        action: 'advance.settle', entityType: 'Advance', entityId: id, entityCode: a.code, related: voucher ? [voucher.code] : [],
        summary: `Quyết toán ${a.code} (${who}): đã chi ${vnd(spent)}${m.refund ? `, hoàn lại ${vnd(m.refund)}` : ''}${m.topUp ? `, chi thêm ${vnd(m.topUp)}` : ''}, còn ${vnd(out.remaining)}`,
      });
      return out;
    });
  }

  /** Một hoá đơn chỉ kê khai một lần: chặn hoá đơn đã nằm ở lần quyết toán khác hoặc ở hoá đơn mua của cùng người bán (theo mã số thuế). */
  private async assertNewInvoices(tx: Prisma.TransactionClient, lines: { invoiceNo: string | null; invoiceSeries: string | null; sellerTaxCode: string | null; sellerName: string | null }[]) {
    for (const l of lines.filter((x) => x.invoiceNo)) {
      const seller = l.sellerTaxCode ? { sellerTaxCode: l.sellerTaxCode } : { sellerName: l.sellerName };
      const used = await tx.advanceSettlementLine.findFirst({
        where: { invoiceNo: l.invoiceNo, invoiceSeries: l.invoiceSeries, ...seller, settlement: { isCancelled: false } }, select: { settlement: { select: { advance: { select: { code: true } } } } },
      });
      const bill = l.sellerTaxCode ? await tx.purchaseBill.findFirst({ where: { isCancelled: false, invoiceNo: l.invoiceNo, invoiceSeries: l.invoiceSeries, supplier: { taxCode: l.sellerTaxCode } }, select: { code: true } }) : null;
      const at = used?.settlement.advance.code ?? bill?.code;
      if (at) throw new BadRequestException(`Hoá đơn ${l.invoiceSeries ? `${l.invoiceSeries} ` : ''}${l.invoiceNo} đã ghi ở ${at}.`);
    }
  }

  async cancelSettlement(settlementId: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.advanceSettlement.findUnique({ where: { id: settlementId }, select: { advanceId: true } });
      if (!found) throw new NotFoundException('Không tìm thấy lần quyết toán.');
      const a = await this.lock(tx, found.advanceId);
      const s = a.settlements.find((x) => x.id === settlementId)!;
      if (s.isCancelled) throw new BadRequestException('Lần quyết toán này đã huỷ.');
      const day = await documentDay(tx, toDay(s.date)!, `Huỷ quyết toán ${a.code}`);
      const why = `Huỷ quyết toán tạm ứng ${a.code}${reason ? `: ${reason}` : ''}`;
      if (s.voucherId) await this.vouchers.cancelIn(tx, s.voucherId, why, user);
      await this.ledger.reverseEntriesFor(tx, 'AdvanceSettlement', s.id, { date: day, createdById: user.id, description: why });
      await tx.advanceSettlement.update({ where: { id: s.id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() } });
      await this.audit.log(tx, { action: 'advance.settle_cancel', entityType: 'Advance', entityId: a.id, entityCode: a.code, summary: `${why} (đã chi ${vnd(s.spent)})`, related: s.voucher ? [s.voucher.code] : [] });
      return toApi(await tx.advance.findUniqueOrThrow({ where: { id: a.id }, include: INCLUDE }));
    });
  }

  async cancel(id: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const a = await this.lock(tx, id);
      if (a.settlements.some((s) => !s.isCancelled)) throw new BadRequestException(`${a.code} đã quyết toán: huỷ các lần quyết toán trước.`);
      await this.vouchers.cancelIn(tx, a.voucherId, `Huỷ tạm ứng ${a.code}${reason ? `: ${reason}` : ''}`, user);
      const out = await tx.advance.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, { action: 'advance.cancel', entityType: 'Advance', entityId: id, entityCode: a.code, summary: `Huỷ tạm ứng ${a.code} (${vnd(a.amount)})${reason ? `: ${reason}` : ''}`, related: [a.voucher.code] });
      return toApi(out);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('advances')
export class AdvancesController {
  constructor(private readonly svc: AdvancesService) {}

  @RequirePermissions('voucher.view')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions('voucher.create_payment')
  @Get('employees')
  employees() {
    return this.svc.employees();
  }

  @RequirePermissions('voucher.create_payment')
  @Post()
  create(@Body() dto: AdvanceDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('voucher.create_payment', 'voucher.create_receipt')
  @Post(':id/settlements')
  settle(@Param('id') id: string, @Body() dto: SettlementDto, @CurrentUser() user: AuthUser) {
    return this.svc.settle(id, dto, user);
  }

  @RequirePermissions('voucher.cancel')
  @Post('settlements/:settlementId/cancel')
  @HttpCode(HttpStatus.OK)
  cancelSettlement(@Param('settlementId') id: string, @Body() dto: CancelAdvanceDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancelSettlement(id, dto.reason, user);
  }

  @RequirePermissions('voucher.cancel')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelAdvanceDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancel(id, dto.reason, user);
  }
}
