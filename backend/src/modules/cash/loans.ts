import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { IsIn, IsInt, IsNumber, IsOptional, IsPositive, Matches, Max, Min } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalDay, OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { assertMonthOpen, dmy, documentDay } from '../../common/period-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { accrualFrom, extremes, interestDue, interestFrom, loanShape, loanState, principalAt, principalMoves } from '../accounting/loan.rules.js';
import { CashVouchersService } from './cash-vouchers.module.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MESSAGE = { message: 'Ngày phải có dạng YYYY-MM-DD' };

export class LoanDto {
  @Text(200) lender!: string;
  @OptionalText(60) contractNo?: string;
  @Matches(DAY, DAY_MESSAGE) startDate!: string;
  @Matches(DAY, DAY_MESSAGE) dueDate!: string;
  @IsNumber() @IsPositive({ message: 'Hạn mức vay phải lớn hơn 0' }) limitAmount!: number;
  @IsNumber() @Min(0, { message: 'Lãi suất không được âm' }) @Max(100, { message: 'Lãi suất tính theo %/năm, tối đa 100' }) annualRate!: number;
  @IsOptional() @IsIn([360, 365], { message: 'Số ngày tính lãi của một năm là 365 hoặc 360' }) dayBasis?: number;
  /** Dư gốc của khoản vay có từ trước khi dùng phần mềm, và ngày đã trả lãi đến. */
  @IsOptional() @IsNumber() @Min(0, { message: 'Dư gốc không được âm' }) openingPrincipal?: number;
  @OptionalDay() openingDate?: string;
  /** Ngày trả lãi hằng tháng; bỏ trống = trả lãi cùng gốc khi đáo hạn. */
  @IsOptional() @IsInt() @Min(1, { message: 'Ngày trả lãi từ 1 đến 31' }) @Max(31, { message: 'Ngày trả lãi từ 1 đến 31' }) interestDay?: number;
  @OptionalText(500) note?: string;
}

export class LoanAccrueDto {
  @Matches(/^\d{4}-\d{2}$/, { message: 'Tháng phải có dạng YYYY-MM' }) period!: string;
}

export class LoanDrawDto {
  @Matches(DAY, DAY_MESSAGE) date!: string;
  @Text(60) accountId!: string;
  @IsNumber() @IsPositive({ message: 'Số tiền giải ngân phải lớn hơn 0' }) amount!: number;
  @OptionalText(300) note?: string;
}

export class LoanPaymentDto {
  @Matches(DAY, DAY_MESSAGE) date!: string;
  @Text(60) accountId!: string;
  @IsOptional() @IsNumber() @Min(0, { message: 'Tiền gốc không được âm' }) principal?: number;
  @IsOptional() @IsNumber() @Min(0, { message: 'Tiền lãi không được âm' }) interest?: number;
  @OptionalText(300) note?: string;
}

export class LoanCancelDto {
  @OptionalText(300) reason?: string;
}

const CODE = { select: { code: true } } as const;
const INCLUDE = { entries: { include: { voucher: CODE, interestVoucher: CODE }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] }, accruals: { orderBy: { period: 'asc' } } } as const satisfies Prisma.LoanInclude;
type Row = Prisma.LoanGetPayload<{ include: typeof INCLUDE }>;

/** Lãi đã trích vào chi phí mà chưa trả (số dư TK 335 của khế ước). */
const unpaidAccrual = (l: Row) => l.accruals.reduce((s, a) => s + a.amount.toNumber(), 0) - l.entries.reduce((s, e) => (e.isCancelled ? s : s + e.accrued.toNumber()), 0);
const accruedTo = (l: Row) => toDay(l.accruals.at(-1)?.date);

function toApi(l: Row, today = vnDay()) {
  const shape = loanShape(l), moves = principalMoves(shape), from = interestFrom(shape), live = l.entries.filter((e) => !e.isCancelled);
  const sum = (kind: 'GIAI_NGAN' | 'TRA_NO', key: 'principal' | 'interest') => live.reduce((s, e) => (e.kind === kind ? s + e[key].toNumber() : s), 0);
  const rate = l.annualRate.toNumber(), balance = principalAt(moves, today), state = l.isCancelled ? 'DA_HUY' as const : loanState(shape, today);
  return {
    id: l.id, code: l.code, lender: l.lender, contractNo: l.contractNo, startDate: shape.startDate, dueDate: shape.dueDate, limitAmount: l.limitAmount.toNumber(),
    openingPrincipal: shape.openingPrincipal, openingDate: shape.openingDate, annualRate: rate, dayBasis: l.dayBasis, interestDay: l.interestDay, note: l.note, state, cancelReason: l.cancelReason, createdBy: l.createdByName,
    drawn: sum('GIAI_NGAN', 'principal') + shape.openingPrincipal, repaid: sum('TRA_NO', 'principal'), interestPaid: sum('TRA_NO', 'interest'), balance,
    interestFrom: from, accrued: from && !l.isCancelled ? interestDue(moves, from, today, rate, l.dayBasis) : 0, accruedUnpaid: unpaidAccrual(l),
    accruals: l.accruals.map((a) => ({ period: a.period, from: toDay(a.fromDate)!, to: toDay(a.date)!, amount: a.amount.toNumber() })),
    entries: l.entries.map((e) => ({
      id: e.id, kind: e.kind, date: toDay(e.date)!, principal: e.principal.toNumber(), interest: e.interest.toNumber(), balance: e.isCancelled ? null : principalAt(moves, toDay(e.date)!), note: e.note,
      voucherCode: e.voucher?.code ?? null, interestVoucherCode: e.interestVoucher?.code ?? null, isCancelled: e.isCancelled, cancelReason: e.cancelReason, createdBy: e.createdByName,
    })),
  };
}

/**
 * Khế ước vay: giải ngân (phiếu thu, Có 341), trả gốc (phiếu chi, Nợ 341), trả lãi (phiếu chi, Nợ 635). Có thể trích lãi cuối tháng (Nợ 635 / Có 335);
 * lần trả lãi sau đó xoá số đã trích (Nợ 335 / Có 635), nên chi phí của tháng trả chỉ còn phần chênh lệch. Khoản vay có từ trước thì dư gốc lấy theo số dư đầu kỳ TK 341 đã nhập, ở đây chỉ để tính dư nợ và lãi.
 */
@Injectable()
export class LoansService {
  constructor(
    private readonly prisma: PrismaService, private readonly sequences: SequenceService, private readonly audit: AuditService, private readonly vouchers: CashVouchersService, private readonly ledger: LedgerService,
  ) {}

  async list() {
    const rows = await this.prisma.loan.findMany({ include: INCLUDE, orderBy: [{ startDate: 'desc' }, { code: 'desc' }], take: 500 });
    return rows.map((l) => toApi(l));
  }

  /** Lãi gợi ý đến ngày `to`: từ ngày đã trả lãi, trên dư gốc từng ngày. */
  async interest(id: string, to: string | undefined) {
    if (!to || !DAY.test(to)) throw new BadRequestException('Chọn ngày trả.');
    const l = await this.prisma.loan.findUnique({ where: { id }, include: INCLUDE });
    if (!l) throw new NotFoundException('Không tìm thấy khế ước vay.');
    const shape = loanShape(l), moves = principalMoves(shape), from = interestFrom(shape);
    return { from, to, balance: principalAt(moves, to), amount: from ? interestDue(moves, from, to, l.annualRate.toNumber(), l.dayBasis) : 0 };
  }

  private async locked(tx: Prisma.TransactionClient, id: string): Promise<Row> {
    await tx.$queryRaw`SELECT "id" FROM "Loan" WHERE "id" = ${id} FOR UPDATE`;
    const l = await tx.loan.findUnique({ where: { id }, include: INCLUDE });
    if (!l) throw new NotFoundException('Không tìm thấy khế ước vay.');
    if (l.isCancelled) throw new BadRequestException(`${l.code} đã huỷ.`);
    return l;
  }

  private data(dto: LoanDto) {
    if (dto.dueDate < dto.startDate) throw new BadRequestException('Ngày đáo hạn không được trước ngày vay.');
    const openingPrincipal = Math.round(dto.openingPrincipal ?? 0), limitAmount = Math.round(dto.limitAmount);
    if (openingPrincipal) {
      if (!dto.openingDate) throw new BadRequestException('Nhập ngày đã trả lãi đến của khoản vay có từ trước.');
      if (dto.openingDate < dto.startDate || dto.openingDate > vnDay()) throw new BadRequestException('Ngày đã trả lãi đến phải từ ngày vay đến hôm nay.');
      if (openingPrincipal > limitAmount) throw new BadRequestException('Dư gốc vượt hạn mức vay.');
    }
    return {
      lender: dto.lender, contractNo: dto.contractNo ?? null, startDate: fromDay(dto.startDate)!, dueDate: fromDay(dto.dueDate)!, limitAmount, openingPrincipal,
      openingDate: openingPrincipal ? fromDay(dto.openingDate!) : null, annualRate: dto.annualRate, dayBasis: dto.dayBasis ?? 365, interestDay: dto.interestDay ?? null, note: dto.note ?? null,
    };
  }

  async create(dto: LoanDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const data = this.data(dto);
      const l = await tx.loan.create({ data: { ...data, code: await this.sequences.nextCode('KU', tx), createdById: user.id, createdByName: user.name }, include: INCLUDE });
      await this.audit.log(tx, {
        action: 'loan.create', entityType: 'Loan', entityId: l.id, entityCode: l.code,
        summary: `Thêm khế ước vay ${l.code} · ${l.lender}: hạn mức ${vnd(l.limitAmount)}, lãi ${l.annualRate}%/năm, đáo hạn ${dmy(dto.dueDate)}${data.openingPrincipal ? `, dư gốc từ trước ${vnd(data.openingPrincipal)}` : ''}`,
      });
      return toApi(l);
    });
  }

  /** Sửa điều khoản. Lãi suất mới áp dụng cho phần lãi chưa trả. Đã có giải ngân hoặc trả nợ thì ngày vay và dư gốc ban đầu giữ nguyên. */
  async update(id: string, dto: LoanDto) {
    return this.prisma.$transaction(async (tx) => {
      const old = await this.locked(tx, id);
      const data = this.data(dto), live = old.entries.some((e) => !e.isCancelled) || old.accruals.length > 0;
      if (live && (dto.startDate !== toDay(old.startDate) || data.openingPrincipal !== old.openingPrincipal.toNumber() || toDay(data.openingDate) !== toDay(old.openingDate))) {
        throw new BadRequestException(`${old.code} đã có giải ngân, trả nợ hoặc trích lãi: không đổi được ngày vay và dư gốc ban đầu.`);
      }
      const { high } = extremes(principalMoves(loanShape(old)));
      if (data.limitAmount < high) throw new BadRequestException(`Hạn mức không được thấp hơn dư nợ đã có (${vnd(high)}).`);
      const l = await tx.loan.update({ where: { id }, data, include: INCLUDE });
      await this.audit.log(tx, {
        action: 'loan.update', entityType: 'Loan', entityId: id, entityCode: l.code,
        summary: `Sửa khế ước vay ${l.code} · ${l.lender}: hạn mức ${vnd(l.limitAmount)}, lãi ${l.annualRate}%/năm, đáo hạn ${dmy(dto.dueDate)}`,
      });
      return toApi(l);
    });
  }

  async cancel(id: string, reason: string | undefined) {
    return this.prisma.$transaction(async (tx) => {
      const old = await this.locked(tx, id);
      if (old.entries.some((e) => !e.isCancelled)) throw new BadRequestException(`${old.code} đã có giải ngân hoặc trả nợ: huỷ các lần đó trước.`);
      if (old.accruals.length) throw new BadRequestException(`${old.code} đã trích lãi tháng ${dmy(old.accruals.at(-1)!.period)}: huỷ trích lãi trước.`);
      const l = await tx.loan.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, { action: 'loan.cancel', entityType: 'Loan', entityId: id, entityCode: l.code, summary: `Huỷ khế ước vay ${l.code} · ${l.lender}${reason ? `: ${reason}` : ''}` });
      return toApi(l);
    });
  }

  /** Ngày của một lần ghi: không trước ngày vay, và không chen vào khoảng đã trả hoặc đã trích lãi (lãi khoảng đó tính trên dư gốc lúc ấy). */
  private entryDay(tx: Prisma.TransactionClient, l: Row, date: string, what: string) {
    const shape = loanShape(l);
    const paidTo = shape.entries.map((e) => e.interestTo).filter((d): d is string => !!d).sort().at(-1);
    return documentDay(tx, date, what, [['ngày vay', shape.startDate], ['ngày ghi dư gốc ban đầu', shape.openingDate], ['ngày đã trả lãi đến', paidTo], ['ngày đã trích lãi đến', accruedTo(l)]]);
  }

  async draw(id: string, dto: LoanDrawDto, user: AuthUser) {
    if (!user.permissions.includes('voucher.create_receipt')) throw new ForbiddenException('Giải ngân thì lập phiếu thu: chức vụ của bạn chưa có quyền lập phiếu thu.');
    return this.prisma.$transaction(async (tx) => {
      const l = await this.locked(tx, id), amount = Math.round(dto.amount);
      const day = await this.entryDay(tx, l, dto.date, `Giải ngân ${l.code}`);
      const shape = loanShape(l), limit = l.limitAmount.toNumber();
      const { high } = extremes(principalMoves({ ...shape, entries: [...shape.entries, { kind: 'GIAI_NGAN', date: day, principal: amount, interestTo: null }] }));
      if (high > limit) throw new BadRequestException(`Dư nợ sau giải ngân (${vnd(high)}) vượt hạn mức ${vnd(limit)} của ${l.code}.`);
      const v = await this.vouchers.createIn(tx, {
        kind: 'THU', date: day, category: await this.vouchers.systemCategory(tx, 'loanIn'), partnerType: 'KHAC', accountId: dto.accountId, amount, description: `Nhận tiền vay ${l.code} · ${l.lender}`,
      }, user);
      await tx.loanEntry.create({ data: { loanId: id, kind: 'GIAI_NGAN', date: fromDay(day)!, principal: amount, note: dto.note ?? null, voucherId: v.id, createdById: user.id, createdByName: user.name } });
      await this.audit.log(tx, { action: 'loan.draw', entityType: 'Loan', entityId: id, entityCode: l.code, related: [v.code], summary: `Giải ngân ${l.code} · ${l.lender}: ${vnd(amount)} (phiếu ${v.code})` });
      return toApi(await tx.loan.findUniqueOrThrow({ where: { id }, include: INCLUDE }));
    });
  }

  async pay(id: string, dto: LoanPaymentDto, user: AuthUser) {
    if (!user.permissions.includes('voucher.create_payment')) throw new ForbiddenException('Trả nợ vay thì lập phiếu chi: chức vụ của bạn chưa có quyền lập phiếu chi.');
    return this.prisma.$transaction(async (tx) => {
      const l = await this.locked(tx, id), principal = Math.round(dto.principal ?? 0), interest = Math.round(dto.interest ?? 0);
      if (!principal && !interest) throw new BadRequestException('Nhập tiền gốc hoặc tiền lãi.');
      const day = await this.entryDay(tx, l, dto.date, `Trả nợ ${l.code}`);
      const shape = loanShape(l), balance = principalAt(principalMoves(shape), day);
      if (principal > balance) throw new BadRequestException(`${l.code} chỉ còn nợ gốc ${vnd(balance)} vào ngày ${dmy(day)}.`);
      const { low } = extremes(principalMoves({ ...shape, entries: [...shape.entries, { kind: 'TRA_NO', date: day, principal, interestTo: null }] }));
      if (low < 0) throw new BadRequestException(`Trả ${vnd(principal)} vào ngày ${dmy(day)} thì các lần trả sau vượt số nợ gốc của ${l.code}.`);
      const chi = async (key: 'loanPrincipal' | 'loanInterest', amount: number, what: string) => (amount ? this.vouchers.createIn(tx, {
        kind: 'CHI', date: day, category: await this.vouchers.systemCategory(tx, key), partnerType: 'KHAC', accountId: dto.accountId, amount, description: `${what} ${l.code} · ${l.lender}`,
      }, user) : null);
      const v = await chi('loanPrincipal', principal, 'Trả gốc vay'), i = await chi('loanInterest', interest, 'Trả lãi vay');
      // Trả lãi đến ngày này là xong phần đã trích trước: xoá hết số trích, phiếu chi ghi đủ số lãi vào 635.
      const accrued = interest ? unpaidAccrual(l) : 0;
      const entry = await tx.loanEntry.create({
        data: {
          loanId: id, kind: 'TRA_NO', date: fromDay(day)!, principal, interest, interestTo: interest ? fromDay(day) : null, accrued, note: dto.note ?? null,
          voucherId: v?.id ?? null, interestVoucherId: i?.id ?? null, createdById: user.id, createdByName: user.name,
        },
      });
      if (accrued) {
        await this.ledger.postEntry(tx, {
          date: day, source: 'LOAN', refType: 'LoanEntry', refId: entry.id, createdById: user.id, description: `Trả lãi đã trích trước của ${l.code} · ${l.lender}`,
          lines: [{ accountCode: '335', debit: accrued }, { accountCode: '635', credit: accrued }],
        });
      }
      const codes = [v?.code, i?.code].filter((c): c is string => !!c);
      await this.audit.log(tx, {
        action: 'loan.pay', entityType: 'Loan', entityId: id, entityCode: l.code, related: codes,
        summary: `Trả nợ vay ${l.code} · ${l.lender}: gốc ${vnd(principal)}, lãi ${vnd(interest)} (phiếu ${codes.join(', ')})`,
      });
      return toApi(await tx.loan.findUniqueOrThrow({ where: { id }, include: INCLUDE }));
    });
  }

  async cancelEntry(entryId: string, reason: string | undefined, user: AuthUser) {
    if (!user.permissions.includes('voucher.cancel')) throw new ForbiddenException('Huỷ lần này sẽ huỷ phiếu thu chi: chức vụ của bạn chưa có quyền huỷ phiếu.');
    return this.prisma.$transaction(async (tx) => {
      const loanId = (await tx.loanEntry.findUnique({ where: { id: entryId }, select: { loanId: true } }))?.loanId;
      if (!loanId) throw new NotFoundException('Không tìm thấy lần giải ngân hoặc trả nợ.');
      const l = await this.locked(tx, loanId), e = l.entries.find((x) => x.id === entryId)!;
      if (e.isCancelled) throw new BadRequestException('Lần này đã huỷ.');
      const day = toDay(e.date)!, rest = { ...l, entries: l.entries.filter((x) => x.id !== entryId) };
      const later = rest.entries.find((x) => !x.isCancelled && x.interestTo && toDay(x.interestTo)! > day);
      if (later) throw new BadRequestException(`Đã trả lãi đến ngày ${dmy(toDay(later.interestTo)!)} tính theo lần này: huỷ lần trả lãi đó trước.`);
      if ((accruedTo(l) ?? '') > day) throw new BadRequestException(`Đã trích lãi tháng ${dmy(l.accruals.at(-1)!.period)} tính theo lần này: huỷ trích lãi trước.`);
      if (extremes(principalMoves(loanShape(rest))).low < 0) throw new BadRequestException('Đã trả gốc bằng khoản giải ngân này: huỷ lần trả nợ trước.');
      const what = e.kind === 'GIAI_NGAN' ? `Huỷ giải ngân ${l.code}` : `Huỷ trả nợ vay ${l.code}`, why = `${what}${reason ? `: ${reason}` : ''}`;
      for (const id of [e.voucherId, e.interestVoucherId]) if (id) await this.vouchers.cancelIn(tx, id, why, user);
      await this.ledger.reverseEntriesFor(tx, 'LoanEntry', entryId, { date: day, createdById: user.id, description: why });
      await tx.loanEntry.update({ where: { id: entryId }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() } });
      await this.audit.log(tx, {
        action: 'loan.entry_cancel', entityType: 'Loan', entityId: loanId, entityCode: l.code, related: [e.voucher?.code, e.interestVoucher?.code].filter((c): c is string => !!c),
        summary: `${why} (gốc ${vnd(e.principal)}, lãi ${vnd(e.interest)}, ngày ${dmy(day)})`,
      });
      return toApi(await tx.loan.findUniqueOrThrow({ where: { id: loanId }, include: INCLUDE }));
    });
  }

  /** Trích lãi vay của mọi khế ước đến ngày cuối tháng `period`: Nợ 635 / Có 335. Khế ước đã trích tháng đó thì bỏ qua. */
  async accrue(period: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const date = await assertMonthOpen(tx, period, 'Trích lãi vay');
      if (!(await this.ledger.isLedgerActive(tx, date))) throw new BadRequestException(`Tháng ${dmy(period)} trước ngày bắt đầu ghi sổ cái: không trích lãi được.`);
      await tx.$queryRaw`SELECT "id" FROM "Loan" ORDER BY "id" FOR UPDATE`;
      const later = await tx.loanAccrual.findFirst({ where: { period: { gt: period } }, orderBy: { period: 'desc' }, select: { period: true } });
      if (later) throw new BadRequestException(`Đã trích lãi tháng ${dmy(later.period)}: huỷ tháng đó trước.`);
      const loans = await tx.loan.findMany({ where: { isCancelled: false }, include: INCLUDE });
      let total = 0, count = 0;
      for (const l of loans) {
        if (l.accruals.some((a) => a.period === period)) continue;
        const shape = loanShape(l), from = accrualFrom(shape, accruedTo(l));
        const amount = from ? interestDue(principalMoves(shape), from, date, l.annualRate.toNumber(), l.dayBasis) : 0;
        if (amount <= 0) continue;
        await tx.loanAccrual.create({ data: { loanId: l.id, period, fromDate: fromDay(from!)!, date: fromDay(date)!, amount } });
        total += amount;
        count++;
      }
      if (!count) throw new BadRequestException(`Tháng ${dmy(period)} không có lãi vay nào cần trích.`);
      await this.ledger.postEntry(tx, {
        date, source: 'LOAN', refType: 'LoanAccrual', refId: period, createdById: user.id, description: `Trích lãi vay tháng ${dmy(period)}`,
        lines: [{ accountCode: '635', debit: total }, { accountCode: '335', credit: total }],
      });
      await this.audit.log(tx, { action: 'loan.accrue', entityType: 'Loan', entityId: period, summary: `Trích lãi vay tháng ${dmy(period)}: ${count} khế ước, ${vnd(total)}` });
      return { period, total, count };
    });
  }

  async undoAccrual(period: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const date = await assertMonthOpen(tx, period, 'Huỷ trích lãi vay', true);
      await tx.$queryRaw`SELECT "id" FROM "Loan" ORDER BY "id" FOR UPDATE`;
      const rows = await tx.loanAccrual.findMany({ where: { period }, include: { loan: { select: { code: true, entries: { where: { isCancelled: false, accrued: { gt: 0 }, date: { gte: fromDay(date)! } }, select: { id: true } } } } } });
      if (!rows.length) throw new BadRequestException(`Tháng ${dmy(period)} chưa trích lãi vay.`);
      const later = await tx.loanAccrual.findFirst({ where: { period: { gt: period } }, orderBy: { period: 'desc' }, select: { period: true } });
      if (later) throw new BadRequestException(`Đã trích lãi tháng ${dmy(later.period)}: huỷ tháng đó trước.`);
      const paid = rows.find((r) => r.loan.entries.length);
      if (paid) throw new BadRequestException(`${paid.loan.code} đã trả phần lãi trích này: huỷ lần trả nợ đó trước.`);
      await tx.loanAccrual.deleteMany({ where: { period } });
      await this.ledger.clearEntriesFor(tx, 'LoanAccrual', period, { date, createdById: user.id, description: `Huỷ trích lãi vay tháng ${dmy(period)}` });
      const total = rows.reduce((s, r) => s + r.amount.toNumber(), 0);
      await this.audit.log(tx, { action: 'loan.accrue_undo', entityType: 'Loan', entityId: period, summary: `Huỷ trích lãi vay tháng ${dmy(period)}: ${rows.length} khế ước, ${vnd(total)}` });
      return { period, total, count: rows.length };
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/loans')
export class LoansController {
  constructor(private readonly svc: LoansService) {}

  @RequirePermissions('accounting.view')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions('accounting.view')
  @Get(':id/interest')
  interest(@Param('id') id: string, @Query('to') to?: string) {
    return this.svc.interest(id, to?.trim());
  }

  @RequirePermissions('accounting.manual')
  @Post()
  create(@Body() dto: LoanDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post('accrue')
  @HttpCode(HttpStatus.OK)
  accrue(@Body() dto: LoanAccrueDto, @CurrentUser() user: AuthUser) {
    return this.svc.accrue(dto.period, user);
  }

  @RequirePermissions('accounting.manual')
  @Post('accrue/undo')
  @HttpCode(HttpStatus.OK)
  undoAccrual(@Body() dto: LoanAccrueDto, @CurrentUser() user: AuthUser) {
    return this.svc.undoAccrual(dto.period, user);
  }

  @RequirePermissions('accounting.manual')
  @Put(':id')
  update(@Param('id') id: string, @Body() dto: LoanDto) {
    return this.svc.update(id, dto);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: LoanCancelDto) {
    return this.svc.cancel(id, dto.reason);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/draws')
  draw(@Param('id') id: string, @Body() dto: LoanDrawDto, @CurrentUser() user: AuthUser) {
    return this.svc.draw(id, dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/payments')
  pay(@Param('id') id: string, @Body() dto: LoanPaymentDto, @CurrentUser() user: AuthUser) {
    return this.svc.pay(id, dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post('entries/:id/cancel')
  @HttpCode(HttpStatus.OK)
  cancelEntry(@Param('id') id: string, @Body() dto: LoanCancelDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancelEntry(id, dto.reason, user);
  }
}
