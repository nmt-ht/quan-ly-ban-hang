import { BadRequestException, Body, Controller, Delete, Get, Injectable, NotFoundException, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { IsBoolean, IsEnum, IsNumber, IsOptional, IsPositive, Matches } from 'class-validator';
import { CashForecastItem, VoucherKind } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalDay, Text } from '../../common/dto.js';
import { addDays } from '../../common/settle.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { ReceivablesService } from '../sales/receivables.service.js';
import { PayablesService } from '../purchasing/payables.service.js';
import { orderFacts, withTotals } from '../sales/order-facts.js';
import { receivedValueOf, totalValueOf } from '../purchasing/purchase-order.rules.js';
import { groupBy } from '../../common/group-by.js';
import { cashBalances } from './cash-catalog.module.js';
import { loanShape, principalAt, principalMoves } from '../accounting/loan.rules.js';
import { ForecastItem, ForecastStep, buildForecast, interestPlan, occurrences, openOrderItems, payableItems, receivableItems } from './cash-forecast.rules.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STEPS: ForecastStep[] = ['day', 'week', 'month'];
const MAX_DAYS = 366;

export class ForecastItemDto {
  @IsEnum(VoucherKind) kind!: VoucherKind;
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @IsNumber() @IsPositive({ message: 'Số tiền phải lớn hơn 0' }) amount!: number;
  @Text(200) description!: string;
  @IsOptional() @IsBoolean() monthly?: boolean;
  @OptionalDay() untilDate?: string;
}

const toApi = (i: CashForecastItem) => ({
  id: i.id, kind: i.kind, date: toDay(i.date)!, amount: i.amount.toNumber(), description: i.description, monthly: i.monthly, untilDate: toDay(i.untilDate), createdBy: i.createdByName,
});

/**
 * Dự báo dòng tiền (as MISA): số dư các quỹ và tài khoản hôm nay, cộng nợ phải thu, trừ nợ phải trả theo ngày đến hạn (và đơn hàng chưa giao, chưa nhận nếu chọn), cộng trừ các khoản tự nhập
 * (lương, tiền thuê…). Chỉ đọc: không lập chứng từ, không ghi sổ.
 */
@Injectable()
export class CashForecastService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receivables: ReceivablesService,
    private readonly payables: PayablesService,
    private readonly audit: AuditService,
  ) {}

  async forecast(toQ?: string, stepQ?: string, withOrders = false) {
    const today = vnDay();
    const to = toQ || addDays(today, 30);
    if (!DAY.test(to) || to < today || to > addDays(today, MAX_DAYS)) throw new BadRequestException('Chọn ngày cuối dự báo từ hôm nay đến một năm tới.');
    const step = (stepQ || 'week') as ForecastStep;
    if (!STEPS.includes(step)) throw new BadRequestException('Kỳ dự báo phải là ngày, tuần hoặc tháng.');

    const [accounts, moved, debtors, suppliers, own, expected, loans, orders] = await Promise.all([
      this.prisma.cashAccount.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }), cashBalances(this.prisma),
      this.receivables.rows(today), this.payables.rows(today), this.prisma.cashForecastItem.findMany({ orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] }), this.expected(today),
      this.prisma.loan.findMany({ where: { isCancelled: false }, include: { entries: true } }),
      withOrders ? this.openOrders(today) : [],
    ]);
    const balances = accounts.map((a) => ({ id: a.id, name: a.name, isActive: a.isActive, balance: a.openingBalance.toNumber() + (moved.get(a.id) ?? 0) }));

    const items: ForecastItem[] = [];
    const overdue: { code: string; name: string; amount: number }[] = [];
    for (const c of debtors) {
      const r = receivableItems(c, today, expected.get(c.partnerId));
      items.push(...r.items);
      if (r.unscheduled > 0) overdue.push({ code: c.code, name: c.name, amount: r.unscheduled });
    }
    for (const s of suppliers) items.push(...payableItems(s, today));
    const prepaid = new Map([...debtors, ...suppliers].map((r) => [r.partnerId, r.prepaid]));
    for (const p of orders) items.push(...openOrderItems({ ...p, prepaid: prepaid.get(p.partnerId) ?? 0 }, p.sign, today));
    for (const o of own) {
      const amount = (o.kind === 'THU' ? 1 : -1) * o.amount.toNumber();
      for (const date of occurrences({ date: toDay(o.date)!, monthly: o.monthly, untilDate: toDay(o.untilDate) }, today, to)) {
        items.push({ date, group: 'KHAC', amount, basis: 'TU_NHAP', ref: '', name: o.description });
      }
    }
    // Gốc vay còn nợ phải trả vào ngày đáo hạn; đã quá hạn thì coi như phải trả hôm nay. Lãi theo ngày trả lãi của khế ước.
    for (const l of loans) {
      const shape = loanShape(l), balance = principalAt(principalMoves(shape), today);
      if (balance > 0) items.push({ date: shape.dueDate < today ? today : shape.dueDate, group: 'KHAC', amount: -balance, basis: shape.dueDate < today ? 'QUA_HAN' : 'HAN', ref: l.code, name: `Trả gốc vay ${l.lender}` });
      const terms = { rate: l.annualRate.toNumber(), basis: l.dayBasis, interestDay: l.interestDay };
      for (const i of interestPlan(shape, terms, today, to)) items.push({ date: i.date, group: 'KHAC', amount: -i.amount, basis: shape.dueDate < today ? 'QUA_HAN' : 'HAN', ref: l.code, name: `Trả lãi vay ${l.lender}` });
    }
    const opening = balances.reduce((s, a) => s + a.balance, 0);
    return {
      today, to, step, orders: withOrders, opening, accounts: balances.filter((a) => a.isActive || a.balance).map(({ isActive: _a, ...a }) => a), ...buildForecast(opening, items, today, to, step),
      unscheduled: { total: overdue.reduce((s, o) => s + o.amount, 0), customers: overdue.sort((a, b) => b.amount - a.amount) },
      planned: own.map(toApi),
    };
  }

  /**
   * Phần chưa giao của đơn bán và chưa nhận của đơn mua đã gửi, theo từng khách và nhà cung cấp. Ngày thu: ngày khách cần hàng (không có thì hôm nay) cộng số
   * ngày được nợ, hoặc hạn ghi trên đơn. Đơn mua không ghi ngày hẹn giao nên coi như nhận hôm nay.
   */
  private async openOrders(today: string) {
    const later = (d: string | null) => (d && d > today ? d : today);
    const open = await this.prisma.salesOrder.findMany({ where: { status: { notIn: ['HUY', 'HOAN_THANH', 'TRA_TOAN_BO'] }, closedDate: null }, select: { id: true } });
    const [sales, purchases] = await Promise.all([
      open.length ? orderFacts(this.prisma, open.map((o) => o.id)) : [],
      this.prisma.purchaseOrder.findMany({ where: { status: { in: ['DA_GUI_NCC', 'NHAN_MOT_PHAN'] } }, include: { lines: true, supplier: { select: { code: true, name: true, creditDays: true } } } }),
    ]);
    const customers = new Map((await this.prisma.customer.findMany({ where: { id: { in: [...new Set(sales.map((o) => o.customerId))] } }, select: { id: true, code: true, name: true, creditDays: true } })).map((c) => [c.id, c]));
    const out: { partnerId: string; code: string; name: string; sign: 1 | -1; orders: { ref: string; date: string; amount: number }[] }[] = [];
    for (const [partnerId, mine] of groupBy(sales.map(withTotals), (o) => o.customerId)) {
      const c = customers.get(partnerId)!;
      out.push({ partnerId, code: c.code, name: c.name, sign: 1, orders: mine.map((o) => ({ ref: o.code, date: o.dueDate ?? addDays(later(o.neededByDate), c.creditDays), amount: Math.max(0, o.totalOrder - o.receivedValue) })) });
    }
    for (const [partnerId, mine] of groupBy(purchases, (o) => o.supplierId)) {
      const s = mine[0].supplier;
      out.push({
        partnerId, code: s.code, name: s.name, sign: -1, orders: mine.map((o) => {
          const lines = o.lines.map((l) => ({ quantity: l.quantity.toNumber(), unitPrice: l.unitPrice.toNumber(), receivedQuantity: l.receivedQuantity.toNumber(), vatRate: l.vatRate.toNumber() }));
          return { ref: o.code, date: addDays(later(toDay(o.date)), s.creditDays), amount: Math.max(0, totalValueOf(lines) - receivedValueOf(lines)) };
        }),
      });
    }
    return out;
  }

  /**
   * Ngày dự kiến thu nợ quá hạn của từng khách: lời hẹn ở lần nhắc nợ gần nhất, không có thì kế hoạch thu nợ còn hiệu lực gần nhất. Số tiền là phần
   * chưa thu: trừ phiếu thu lập sau lời hẹn, hoặc phiếu thu trong khoảng ngày của kế hoạch và lập sau khi đưa khách vào kế hoạch.
   */
  private async expected(today: string) {
    const [reminders, lines] = await Promise.all([
      this.prisma.debtReminder.findMany({ distinct: ['customerId'], orderBy: { createdAt: 'desc' }, select: { customerId: true, promisedDate: true, promisedAmount: true, createdAt: true } }),
      this.prisma.collectionPlanLine.findMany({ where: { planDate: { gte: fromDay(today)! }, plan: { isCancelled: false } }, orderBy: { planDate: 'asc' }, select: { customerId: true, planDate: true, amount: true, createdAt: true, plan: { select: { fromDate: true, toDate: true } } } }),
    ]);
    const receipts = await this.prisma.cashVoucher.findMany({
      where: { kind: 'THU', partnerType: 'KHACH_HANG', isCancelled: false, customerId: { in: [...new Set([...reminders, ...lines].map((x) => x.customerId))] } }, select: { customerId: true, date: true, amount: true, createdAt: true },
    });
    const paid = (customerId: string, test: (r: (typeof receipts)[number]) => boolean) => receipts.reduce((s, r) => (r.customerId === customerId && test(r) ? s + r.amount.toNumber() : s), 0);
    const out = new Map<string, { date: string; amount: number | null; basis: 'HEN' | 'KE_HOACH' }>();
    for (const r of reminders) {
      const date = toDay(r.promisedDate);
      if (!date || date < today) continue;
      const amount = r.promisedAmount ? Math.max(0, r.promisedAmount.toNumber() - paid(r.customerId, (v) => v.createdAt > r.createdAt)) : null;
      out.set(r.customerId, { date, amount, basis: 'HEN' });
    }
    for (const l of lines) {
      const amount = l.amount.toNumber() - paid(l.customerId, (v) => v.date >= l.plan.fromDate && v.date <= l.plan.toDate && v.createdAt > l.createdAt);
      if (amount > 0 && !out.has(l.customerId)) out.set(l.customerId, { date: toDay(l.planDate)!, amount, basis: 'KE_HOACH' });
    }
    return out;
  }

  /** Thêm hoặc sửa một khoản tự nhập. */
  async save(dto: ForecastItemDto, user: AuthUser, id?: string) {
    if (dto.monthly && dto.untilDate && dto.untilDate < dto.date) throw new BadRequestException('Ngày lặp cuối không được trước ngày đầu.');
    const data = { kind: dto.kind, date: fromDay(dto.date)!, amount: Math.round(dto.amount), description: dto.description, monthly: !!dto.monthly, untilDate: dto.monthly && dto.untilDate ? fromDay(dto.untilDate) : null };
    return this.prisma.$transaction(async (tx) => {
      if (id && !(await tx.cashForecastItem.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException('Không tìm thấy khoản dự kiến.');
      const i = id ? await tx.cashForecastItem.update({ where: { id }, data }) : await tx.cashForecastItem.create({ data: { ...data, createdById: user.id, createdByName: user.name } });
      await this.audit.log(tx, {
        action: id ? 'cash_forecast.update' : 'cash_forecast.create', entityType: 'CashForecastItem', entityId: i.id,
        summary: `${id ? 'Sửa' : 'Thêm'} khoản ${dto.kind === 'THU' ? 'thu' : 'chi'} dự kiến ${dto.description}: ${vnd(i.amount)}${i.monthly ? ' mỗi tháng' : ''}, từ ngày ${dto.date.split('-').reverse().join('/')}`,
      });
      return toApi(i);
    });
  }

  async remove(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const i = await tx.cashForecastItem.findUnique({ where: { id } });
      if (!i) throw new NotFoundException('Không tìm thấy khoản dự kiến.');
      await tx.cashForecastItem.delete({ where: { id } });
      await this.audit.log(tx, { action: 'cash_forecast.delete', entityType: 'CashForecastItem', entityId: id, summary: `Xoá khoản ${i.kind === 'THU' ? 'thu' : 'chi'} dự kiến ${i.description}: ${vnd(i.amount)}` });
      return { ok: true };
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('cash-forecast')
export class CashForecastController {
  constructor(private readonly svc: CashForecastService) {}

  @RequirePermissions('voucher.view', 'debt.view')
  @Get()
  forecast(@Query('to') to?: string, @Query('step') step?: string, @Query('orders') orders?: string) {
    return this.svc.forecast(to?.trim() || undefined, step?.trim() || undefined, orders === 'true');
  }

  @RequirePermissions('voucher.create_payment')
  @Post('items')
  create(@Body() dto: ForecastItemDto, @CurrentUser() user: AuthUser) {
    return this.svc.save(dto, user);
  }

  @RequirePermissions('voucher.create_payment')
  @Put('items/:id')
  update(@Param('id') id: string, @Body() dto: ForecastItemDto, @CurrentUser() user: AuthUser) {
    return this.svc.save(dto, user, id);
  }

  @RequirePermissions('voucher.create_payment')
  @Delete('items/:id')
  remove(@Param('id') id: string) {
    return this.svc.remove(id);
  }
}
