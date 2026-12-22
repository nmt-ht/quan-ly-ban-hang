import { BadRequestException, Body, Controller, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { IsInt, Matches, Min } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { assertOpenPeriod, documentDay } from '../../common/period-lock.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { lockOrderFor } from './order-access.js';
import { paymentDiscountToApi } from './payment-discount.mapper.js';
import { ReceivablesService } from './receivables.service.js';

export class PaymentDiscountDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @IsInt({ message: 'Số tiền chiết khấu là số đồng nguyên.' }) @Min(1, { message: 'Số tiền chiết khấu phải lớn hơn 0.' }) amount!: number;
  @Text(300) reason!: string;
}

export class CancelPaymentDiscountDto {
  @OptionalText(300) reason?: string;
}

/**
 * Chiết khấu thanh toán (TK 635): khách trả tiền sớm được bớt một phần số còn nợ của đơn. Phiếu CK… giảm công nợ của đơn như tiền đã
 * thu, tối đa bằng số còn nợ; doanh thu, thuế GTGT và hoá đơn giữ nguyên. Bút toán: Nợ 635 / Có 131.
 */
@Injectable()
export class PaymentDiscountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly receivables: ReceivablesService,
  ) {}

  async create(orderId: string, dto: PaymentDiscountDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await lockOrderFor(tx, orderId, user);
      const o = await tx.salesOrder.findUniqueOrThrow({ where: { id: orderId }, select: { id: true, code: true, status: true, orderDate: true, customerId: true } });
      if (o.status === 'HUY') throw new BadRequestException('Đơn đã huỷ, không ghi chiết khấu thanh toán được.');
      const day = await documentDay(tx, dto.date, 'Chiết khấu thanh toán', [['ngày đặt đơn', toDay(o.orderDate)]]);
      const owed = await this.receivables.owedOn(o, tx);
      if (owed <= 0) throw new BadRequestException(`Đơn ${o.code} không còn nợ để chiết khấu thanh toán.`);
      if (dto.amount > owed) throw new BadRequestException(`Chỉ chiết khấu được tối đa ${vnd(owed)}, là số còn nợ của đơn ${o.code}.`);

      const code = await this.sequences.nextCode('CK', tx);
      const d = await tx.paymentDiscount.create({
        data: { code, orderId: o.id, date: fromDay(day)!, amount: dto.amount, reason: dto.reason, createdById: user.id, createdByName: user.name },
      });
      if (await this.ledger.isLedgerActive(tx, day)) {
        await this.ledger.postEntry(tx, {
          date: day, source: 'PAYMENT_DISCOUNT', refType: 'PaymentDiscount', refId: d.id, createdById: user.id,
          description: `Chiết khấu thanh toán - đơn ${o.code} (${code})`,
          lines: [{ accountCode: '635', debit: dto.amount }, { accountCode: '131', credit: dto.amount, partnerType: 'KHACH_HANG', customerId: o.customerId }],
        });
      }
      await this.audit.log(tx, {
        action: 'sales_order.payment_discount', entityType: 'SalesOrder', entityId: o.id, entityCode: o.code,
        summary: `Chiết khấu thanh toán ${code} · ${vnd(dto.amount)} (giảm công nợ) · ${dto.reason}`, related: [code],
      });
      return paymentDiscountToApi(d);
    });
  }

  /** Huỷ phiếu: khách nợ lại số đã chiết khấu. */
  async cancel(orderId: string, id: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await lockOrderFor(tx, orderId, user);
      const d = await tx.paymentDiscount.findUnique({ where: { id }, include: { order: { select: { code: true } } } });
      if (!d || d.orderId !== orderId) throw new NotFoundException('Không tìm thấy phiếu chiết khấu thanh toán');
      if (d.isCancelled) throw new BadRequestException(`${d.code} đã huỷ rồi.`);
      await assertOpenPeriod(tx, d.date, `Huỷ ${d.code}:`);
      await this.ledger.reverseEntriesFor(tx, 'PaymentDiscount', d.id, { date: toDay(d.date)!, createdById: user.id, description: `Huỷ chiết khấu thanh toán ${d.code}` });
      const out = await tx.paymentDiscount.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() } });
      await this.audit.log(tx, {
        action: 'sales_order.payment_discount_cancel', entityType: 'SalesOrder', entityId: orderId, entityCode: d.order.code,
        summary: `Huỷ chiết khấu thanh toán ${d.code} (${vnd(d.amount.toNumber())} tính lại vào công nợ)${reason ? `: ${reason}` : ''}`, related: [d.code],
      });
      return paymentDiscountToApi(out);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('sales-orders/:id/payment-discounts')
export class PaymentDiscountsController {
  constructor(private readonly discounts: PaymentDiscountsService) {}

  @RequirePermissions('debt.adjust')
  @Post()
  create(@Param('id') id: string, @Body() dto: PaymentDiscountDto, @CurrentUser() user: AuthUser) {
    return this.discounts.create(id, dto, user);
  }

  @RequirePermissions('debt.adjust')
  @Post(':discountId/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Param('discountId') discountId: string, @Body() dto: CancelPaymentDiscountDto, @CurrentUser() user: AuthUser) {
    return this.discounts.cancel(id, discountId, dto.reason, user);
  }
}
