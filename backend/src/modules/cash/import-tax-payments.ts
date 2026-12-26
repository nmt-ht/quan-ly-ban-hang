import { BadRequestException, Body, Controller, ForbiddenException, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { IsIn, Matches } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { toDay } from '../../common/text.js';
import { documentDay } from '../../common/period-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { importDutyOf } from '../purchasing/purchase-bills.js';
import { CashVouchersService } from './cash-vouchers.module.js';

const INCLUDE = { dutyVoucher: { select: { code: true } }, vatVoucher: { select: { code: true } }, exciseVoucher: { select: { code: true } }, envVoucher: { select: { code: true } } } as const satisfies Prisma.PurchaseBillInclude;
type Bill = Prisma.PurchaseBillGetPayload<{ include: typeof INCLUDE }>;

/** Các khoản thuế của tờ khai: mỗi khoản nộp bằng một phiếu chi. */
const PARTS = {
  NHAP_KHAU: { category: 'importDuty', name: 'thuế nhập khẩu', voucher: 'dutyVoucher', amount: importDutyOf },
  TTDB: { category: 'importExcise', name: 'thuế tiêu thụ đặc biệt', voucher: 'exciseVoucher', amount: (b: Bill) => b.exciseTax.toNumber() },
  BVMT: { category: 'importEnv', name: 'thuế bảo vệ môi trường', voucher: 'envVoucher', amount: (b: Bill) => b.envTax.toNumber() },
  GTGT: { category: 'importVat', name: 'thuế GTGT hàng nhập khẩu', voucher: 'vatVoucher', amount: (b: Bill) => b.vat.toNumber() },
} as const;
type Part = keyof typeof PARTS;

export class ImportTaxPaymentDto {
  @IsIn(Object.keys(PARTS), { message: 'Chọn khoản thuế nộp' }) part!: Part;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(60) accountId!: string;
}

export class ImportTaxCancelDto {
  @IsIn(Object.keys(PARTS), { message: 'Chọn khoản thuế' }) part!: Part;
  @OptionalText(300) reason?: string;
}

/** Nộp thuế của tờ khai hàng nhập khẩu (TNK…): mỗi khoản một phiếu chi, Nợ 3333, 3332, 33381 hoặc 33312. Nằm ở phân hệ quỹ vì phải lập phiếu chi. */
@Injectable()
export class ImportTaxPaymentsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly vouchers: CashVouchersService) {}

  private async locked(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "PurchaseBill" WHERE "id" = ${id} FOR UPDATE`;
    const b = await tx.purchaseBill.findUnique({ where: { id }, include: INCLUDE });
    if (!b?.isImport) throw new NotFoundException('Không tìm thấy tờ khai nhập khẩu.');
    if (b.isCancelled) throw new BadRequestException(`${b.code} đã huỷ.`);
    return b;
  }

  async pay(id: string, dto: ImportTaxPaymentDto, user: AuthUser) {
    if (!user.permissions.includes('voucher.create_payment')) throw new ForbiddenException('Nộp thuế thì lập phiếu chi: chức vụ của bạn chưa có quyền lập phiếu chi.');
    return this.prisma.$transaction(async (tx) => {
      const b = await this.locked(tx, id), { category, name, voucher, amount: amountOf } = PARTS[dto.part];
      const paid = b[voucher], amount = amountOf(b);
      if (paid) throw new BadRequestException(`${b.code} đã nộp ${name} bằng phiếu ${paid.code}.`);
      if (amount <= 0) throw new BadRequestException(`${b.code} không có ${name}.`);
      const day = await documentDay(tx, dto.date, `Nộp ${name}`, [['ngày tờ khai', toDay(b.date)]]);
      const v = await this.vouchers.createIn(tx, {
        kind: 'CHI', date: day, category: await this.vouchers.systemCategory(tx, category), partnerType: 'KHAC', accountId: dto.accountId, amount, description: `Nộp ${name}, tờ khai ${b.invoiceNo} (${b.code})`,
      }, user);
      await tx.purchaseBill.update({ where: { id }, data: { [voucher]: { connect: { id: v.id } } } });
      await this.audit.log(tx, { action: 'purchase_bill.import_tax_pay', entityType: 'PurchaseBill', entityId: id, entityCode: b.code, related: [v.code], summary: `Nộp ${name} của ${b.code} (tờ khai ${b.invoiceNo}): ${vnd(amount)} (phiếu ${v.code})` });
      return { voucherCode: v.code, amount };
    });
  }

  async cancel(id: string, dto: ImportTaxCancelDto, user: AuthUser) {
    if (!user.permissions.includes('voucher.cancel')) throw new ForbiddenException('Huỷ lần nộp này sẽ huỷ phiếu chi: chức vụ của bạn chưa có quyền huỷ phiếu.');
    return this.prisma.$transaction(async (tx) => {
      const b = await this.locked(tx, id), { name, voucher } = PARTS[dto.part];
      const voucherId = b[`${voucher}Id`];
      if (!voucherId) throw new BadRequestException(`${b.code} chưa nộp ${name}.`);
      const why = `Huỷ nộp ${name} của ${b.code}${dto.reason ? `: ${dto.reason}` : ''}`;
      const v = await this.vouchers.cancelIn(tx, voucherId, why, user);
      await tx.purchaseBill.update({ where: { id }, data: { [voucher]: { disconnect: true } } });
      await this.audit.log(tx, { action: 'purchase_bill.import_tax_cancel', entityType: 'PurchaseBill', entityId: id, entityCode: b.code, related: [v.code], summary: `${why} (phiếu ${v.code}, ${vnd(v.amount)})` });
      return { ok: true };
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('import-declarations')
export class ImportTaxPaymentsController {
  constructor(private readonly svc: ImportTaxPaymentsService) {}

  @RequirePermissions('purchase.view')
  @Post(':id/pay')
  pay(@Param('id') id: string, @Body() dto: ImportTaxPaymentDto, @CurrentUser() user: AuthUser) {
    return this.svc.pay(id, dto, user);
  }

  @RequirePermissions('purchase.view')
  @Post(':id/pay/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: ImportTaxCancelDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancel(id, dto, user);
  }
}
