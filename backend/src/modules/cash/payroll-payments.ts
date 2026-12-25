import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEnum, IsNumber, IsOptional, IsPositive, Matches, Min, ValidateNested } from 'class-validator';
import { PayrollPaymentKind, Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { documentDay } from '../../common/period-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { PERIOD } from '../accounting/payroll.js';
import { CashVouchersService } from './cash-vouchers.module.js';

export class SalaryLineDto {
  @Text(60) employeeId!: string;
  @IsNumber() @IsPositive({ message: 'Số tiền chi cho từng người phải lớn hơn 0' }) amount!: number;
}

export class PayrollPaymentDto {
  @IsEnum(PayrollPaymentKind) kind!: PayrollPaymentKind;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(60) accountId!: string;
  /** LUONG: kỳ lương và từng người được chi. */
  @IsOptional() @Matches(PERIOD, { message: 'Kỳ lương phải có dạng YYYY-MM' }) period?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => SalaryLineDto) lines?: SalaryLineDto[];
  /** BAO_HIEM: tách theo từng khoản nộp. */
  @IsOptional() @IsNumber() @Min(0) bhxh?: number;
  @IsOptional() @IsNumber() @Min(0) bhyt?: number;
  @IsOptional() @IsNumber() @Min(0) bhtn?: number;
  @IsOptional() @IsNumber() @Min(0) kpcd?: number;
  /** THUE_TNCN. */
  @IsOptional() @IsNumber() @Min(0) amount?: number;
}

export class CancelPaymentDto {
  @OptionalText(300) reason?: string;
}

const INCLUDE = { voucher: { select: { code: true } }, lines: { include: { employee: { select: { code: true, name: true } } } } } as const satisfies Prisma.PayrollPaymentInclude;
const toApi = (p: Prisma.PayrollPaymentGetPayload<{ include: typeof INCLUDE }>) => ({
  id: p.id, kind: p.kind, period: p.period, date: toDay(p.date)!, amount: p.amount.toNumber(), bhxh: p.bhxh.toNumber(), bhyt: p.bhyt.toNumber(), bhtn: p.bhtn.toNumber(), kpcd: p.kpcd.toNumber(),
  voucherCode: p.voucher.code, isCancelled: p.isCancelled, cancelReason: p.cancelReason, createdBy: p.createdByName,
  lines: p.lines.map((l) => ({ employeeId: l.employeeId, code: l.employee.code, name: l.employee.name, amount: l.amount.toNumber() })).sort((a, b) => a.code.localeCompare(b.code)),
});

/**
 * Chi lương (Nợ 334), nộp bảo hiểm và kinh phí công đoàn (Nợ 3383, 3384, 3385, 3382), nộp thuế TNCN (Nợ 3335) / Có tiền, mỗi lần một phiếu chi.
 * Phiếu bảo hiểm ghi cả vào 3383 rồi một bút toán bổ sung tách sang các tài khoản kia. Nằm ở phân hệ quỹ vì phải lập phiếu chi.
 */
@Injectable()
export class PayrollPaymentsService {
  constructor(
    private readonly prisma: PrismaService, private readonly ledger: LedgerService, private readonly audit: AuditService, private readonly vouchers: CashVouchersService,
  ) {}

  /** Các lần chi, và số còn phải nộp tính từ mọi bảng lương đã chốt trừ các lần đã nộp trên phần mềm. */
  async list() {
    const [rows, owed, paid] = await Promise.all([
      this.prisma.payrollPayment.findMany({ include: INCLUDE, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 500 }),
      this.prisma.payrollLine.aggregate({ _sum: { bhxhEe: true, bhxhEr: true, bhytEe: true, bhytEr: true, bhtnEe: true, bhtnEr: true, kpcd: true, pit: true } }),
      this.prisma.payrollPayment.groupBy({ by: ['kind'], where: { isCancelled: false }, _sum: { bhxh: true, bhyt: true, bhtn: true, kpcd: true, amount: true } }),
    ]);
    const n = (d: Prisma.Decimal | null | undefined) => d?.toNumber() ?? 0;
    const o = owed._sum, ins = paid.find((p) => p.kind === 'BAO_HIEM')?._sum, tax = paid.find((p) => p.kind === 'THUE_TNCN')?._sum;
    return {
      payments: rows.map(toApi),
      due: {
        bhxh: n(o.bhxhEe) + n(o.bhxhEr) - n(ins?.bhxh), bhyt: n(o.bhytEe) + n(o.bhytEr) - n(ins?.bhyt), bhtn: n(o.bhtnEe) + n(o.bhtnEr) - n(ins?.bhtn),
        kpcd: n(o.kpcd) - n(ins?.kpcd), pit: n(o.pit) - n(tax?.amount),
      },
    };
  }

  /** Bảng lương được chi, và số còn phải trả của từng người (khoá dòng để hai lần chi cùng lúc không vượt). */
  private async salary(tx: Prisma.TransactionClient, dto: PayrollPaymentDto) {
    if (!dto.period || !dto.lines?.length) throw new BadRequestException('Chọn kỳ lương và nhân viên được chi.');
    if (new Set(dto.lines.map((l) => l.employeeId)).size !== dto.lines.length) throw new BadRequestException('Mỗi nhân viên chỉ có một dòng trong một lần chi.');
    await tx.$queryRaw`SELECT "id" FROM "PayrollRun" WHERE "period" = ${dto.period} FOR UPDATE`;
    const run = await tx.payrollRun.findUnique({ where: { period: dto.period }, include: { lines: { include: { employee: { select: { code: true, name: true } } } }, payments: { where: { isCancelled: false }, include: { lines: true } } } });
    if (!run) throw new BadRequestException(`Kỳ ${dto.period} chưa chốt bảng lương.`);
    const paid = run.payments.flatMap((p) => p.lines);
    const lines = dto.lines.map((l) => {
      const row = run.lines.find((r) => r.employeeId === l.employeeId);
      if (!row) throw new BadRequestException(`Có nhân viên không thuộc bảng lương kỳ ${dto.period}.`);
      const left = row.net.toNumber() - paid.filter((p) => p.employeeId === l.employeeId).reduce((s, p) => s + p.amount.toNumber(), 0);
      const amount = Math.round(l.amount);
      if (amount > left) throw new BadRequestException(`${row.employee.code} ${row.employee.name} chỉ còn phải trả ${vnd(left)}.`);
      return { employeeId: l.employeeId, amount };
    });
    return { runId: run.id, lines };
  }

  async create(dto: PayrollPaymentDto, user: AuthUser) {
    if (!user.permissions.includes('voucher.create_payment')) throw new ForbiddenException('Chi lương, nộp bảo hiểm và thuế thì lập phiếu chi: chức vụ của bạn chưa có quyền lập phiếu chi.');
    return this.prisma.$transaction(async (tx) => {
      const { kind } = dto;
      const day = await documentDay(tx, dto.date, kind === 'LUONG' ? 'Chi lương' : kind === 'BAO_HIEM' ? 'Nộp bảo hiểm' : 'Nộp thuế TNCN', kind === 'LUONG' && dto.period ? [['đầu kỳ lương', `${dto.period}-01`]] : []);
      const salary = kind === 'LUONG' ? await this.salary(tx, dto) : null;
      const part = (v?: number) => (kind === 'BAO_HIEM' ? Math.round(v ?? 0) : 0);
      const split = { bhxh: part(dto.bhxh), bhyt: part(dto.bhyt), bhtn: part(dto.bhtn), kpcd: part(dto.kpcd) };
      const amount = salary ? salary.lines.reduce((s, l) => s + l.amount, 0) : kind === 'BAO_HIEM' ? split.bhxh + split.bhyt + split.bhtn + split.kpcd : Math.round(dto.amount ?? 0);
      if (amount <= 0) throw new BadRequestException('Nhập số tiền nộp.');
      const what = salary ? `Chi lương kỳ ${dto.period} cho ${salary.lines.length} nhân viên` : kind === 'BAO_HIEM' ? 'Nộp bảo hiểm, kinh phí công đoàn' : 'Nộp thuế TNCN khấu trừ từ lương';
      const voucher = await this.vouchers.createIn(tx, {
        kind: 'CHI', date: day, category: await this.vouchers.systemCategory(tx, salary ? 'salary' : kind === 'BAO_HIEM' ? 'insurance' : 'incomeTax'), partnerType: 'KHAC', accountId: dto.accountId, amount, description: what,
      }, user);
      const p = await tx.payrollPayment.create({
        data: { kind, period: salary ? dto.period : null, runId: salary?.runId ?? null, date: fromDay(day)!, amount, ...split, voucherId: voucher.id, createdById: user.id, createdByName: user.name, lines: { create: salary?.lines ?? [] } },
        include: INCLUDE,
      });
      const others = split.bhyt + split.bhtn + split.kpcd;
      if (others && (await this.ledger.isLedgerActive(tx, day))) {
        await this.ledger.postEntry(tx, {
          date: day, source: 'PAYROLL', refType: 'PayrollPayment', refId: p.id, createdById: user.id, description: `Tách phiếu ${voucher.code} theo từng khoản bảo hiểm`,
          lines: [{ accountCode: '3384', debit: split.bhyt }, { accountCode: '3385', debit: split.bhtn }, { accountCode: '3382', debit: split.kpcd }, { accountCode: '3383', credit: others }],
        });
      }
      await this.audit.log(tx, { action: 'payroll.payment', entityType: 'PayrollPayment', entityId: p.id, entityCode: voucher.code, summary: `${what}: ${vnd(amount)} (phiếu ${voucher.code})`, related: [voucher.code] });
      return toApi(p);
    });
  }

  async cancel(id: string, reason: string | undefined, user: AuthUser) {
    if (!user.permissions.includes('voucher.cancel')) throw new ForbiddenException('Huỷ lần chi này sẽ huỷ phiếu chi: chức vụ của bạn chưa có quyền huỷ phiếu.');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PayrollPayment" WHERE "id" = ${id} FOR UPDATE`;
      const p = await tx.payrollPayment.findUnique({ where: { id }, include: INCLUDE });
      if (!p) throw new NotFoundException('Không tìm thấy lần chi.');
      if (p.isCancelled) throw new BadRequestException('Lần chi này đã huỷ.');
      const why = `Huỷ ${p.kind === 'LUONG' ? `chi lương kỳ ${p.period}` : p.kind === 'BAO_HIEM' ? 'nộp bảo hiểm' : 'nộp thuế TNCN'}${reason ? `: ${reason}` : ''}`;
      await this.vouchers.cancelIn(tx, p.voucherId, why, user);
      await this.ledger.reverseEntriesFor(tx, 'PayrollPayment', id, { date: toDay(p.date)!, createdById: user.id, description: why });
      const s = await tx.payrollPayment.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, { action: 'payroll.payment_cancel', entityType: 'PayrollPayment', entityId: id, entityCode: p.voucher.code, summary: `${why} (phiếu ${p.voucher.code}, ${vnd(p.amount)})`, related: [p.voucher.code] });
      return toApi(s);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/payroll-payments')
export class PayrollPaymentsController {
  constructor(private readonly svc: PayrollPaymentsService) {}

  @RequirePermissions('accounting.payroll')
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions('accounting.payroll')
  @Post()
  create(@Body() dto: PayrollPaymentDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('accounting.payroll')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelPaymentDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancel(id, dto.reason, user);
  }
}
