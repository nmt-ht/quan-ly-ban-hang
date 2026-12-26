import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { vnDay } from '../../common/text.js';
import { addDays, dayMs } from '../../common/settle.js';
import { cashFacts } from '../cash/cash-facts.js';
import { type OrderFacts, type OrderMoves, orderFactsWithMoves } from './order-facts.js';
import { groupBy } from '../../common/group-by.js';
import { SnapshotCache } from '../../common/snapshot-cache.js';
import { DebtCharge, DebtRow, DebtSettlement, chargesOfOrder, debtRow } from '../../common/debt-rows.js';
import { ALLOWANCE_KIND } from './allowances.js';
import { fxEntries } from '../fx/fx-debts.js';
import { SaleLine, orderTotals, receivedValueOf } from './sales-order.rules.js';

/**
 * Công nợ phải thu, computed the way the frontend's DebtService.receivables does: each đơn bán is owed
 * for what the customer THỰC NHẬN (receivedValue, VAT included, after chiết khấu), due on the order's
 * hạn or "ngày nhận + số ngày được nợ"; phiếu thu settle it (Chọn tay first, then FIFO); phiếu chi to
 * the customer (hoàn tiền) count as a charge.
 */
/** Các khoản phải thu của một đơn: một khoản mỗi đợt khách nhận hàng, hạn "ngày nhận + số ngày được nợ" (hoặc hạn riêng của đơn). */
export function saleCharges(o: Pick<OrderFacts & OrderMoves, 'id' | 'code' | 'orderDate' | 'deliveredDate' | 'dueDate' | 'discountAmount' | 'lines' | 'deliveries'>, creditDays: number): DebtCharge[] {
  // Before the đợt were recorded: the đơn's ngày nhận, or its ngày đặt when later đợt were recorded since.
  const legacy = o.deliveries.length ? o.orderDate : (o.deliveredDate ?? o.orderDate);
  return chargesOfOrder({ code: o.code, sourceId: o.id, typeLabel: 'Giao hàng', description: `Khách nhận hàng đơn ${o.code}` },
    receivedValueOf(o.lines, o.discountAmount), o.deliveries, legacy, (date) => o.dueDate ?? addDays(date, creditDays));
}

@Injectable()
export class ReceivablesService {
  private readonly cache = new SnapshotCache<DebtRow[]>();

  constructor(private readonly prisma: PrismaService) {}

  /** `db`: a transaction, so a check made inside one reads what it has locked (hạn mức công nợ). */
  async rows(today = vnDay(), onlyCustomerId?: string, db?: Prisma.TransactionClient | PrismaService): Promise<DebtRow[]> {
    if (!onlyCustomerId && !db) return this.cache.get(this.prisma, today, () => this.compute(today, undefined, this.prisma));
    return this.compute(today, onlyCustomerId, db ?? this.prisma);
  }

  private async compute(today: string, onlyCustomerId: string | undefined, db: Prisma.TransactionClient | PrismaService): Promise<DebtRow[]> {
    const [customers, orders, vouchers, fx] = await Promise.all([
      db.customer.findMany({ where: onlyCustomerId ? { id: onlyCustomerId } : {}, orderBy: { name: 'asc' } }),
      orderFactsWithMoves(db, { customerId: onlyCustomerId }),
      cashFacts(db, { partnerType: 'KHACH_HANG', partnerId: onlyCustomerId }),
      db.fxDifference.findMany({ where: { isCancelled: false, amount: { not: 0 }, partnerType: 'KHACH_HANG', ...(onlyCustomerId ? { partnerId: onlyCustomerId } : {}) }, orderBy: { code: 'asc' } }),
    ]);
    const now = dayMs(today);
    // Gom theo khách một lần: dò lại mọi đơn cho từng khách thì 500 khách × 15.000 đơn mất nhiều giây.
    const [ordersOf, vouchersOf, fxOf] = [groupBy(orders, (o) => o.customerId), groupBy(vouchers, (v) => v.partnerId), groupBy(fx, (x) => x.partnerId)];

    return customers.flatMap((c) => {
      const mine = ordersOf.get(c.id) ?? [];
      // One khoản per đợt khách nhận hàng, each due "ngày nhận + số ngày được nợ" (or the đơn's own hạn).
      const charges: DebtCharge[] = mine.flatMap((o) => saleCharges(o, c.creditDays));
      const payments: DebtSettlement[] = [];
      // Trả hàng (Pha 1.5) settles the đơn it belongs to, like a payment on that đơn; beyond what is owed it is the
      // customer's credit (số dư âm), refunded with a phiếu chi.
      for (const o of mine) {
        for (const r of o.returns) {
          payments.push({
            id: r.id, code: r.code, date: r.date, amount: r.amount, typeLabel: 'Trả hàng',
            description: `Khách trả hàng đơn ${o.code}: ${r.reason}`, allocations: [{ ref: o.code, amount: r.amount }],
          });
        }
      }
      // Giảm giá hàng bán, chiết khấu thương mại the same way: they lower what the đơn owes, no goods back.
      for (const o of mine) {
        for (const a of o.allowances) {
          payments.push({
            id: a.id, code: a.code, date: a.date, amount: a.amount, typeLabel: ALLOWANCE_KIND[a.kind].label,
            description: `${ALLOWANCE_KIND[a.kind].label} đơn ${o.code}: ${a.reason}`, allocations: [{ ref: o.code, amount: a.amount }],
          });
        }
        for (const d of o.paymentDiscounts) {
          payments.push({
            id: d.id, code: d.code, date: d.date, amount: d.amount, typeLabel: 'Chiết khấu thanh toán',
            description: `Chiết khấu thanh toán đơn ${o.code}: ${d.reason}`, allocations: [{ ref: o.code, amount: d.amount }],
          });
        }
      }
      for (const v of vouchersOf.get(c.id) ?? []) {
        if (v.kind === 'THU') {
          payments.push({
            id: v.id, code: v.code, date: v.date, amount: v.amount, typeLabel: 'Phiếu thu', description: v.description || v.category,
            allocations: v.allocations,
          });
        } else {
          charges.push({ ref: v.code, date: v.date, dueDate: v.date, amount: v.amount, typeLabel: 'Phiếu chi hoàn tiền', description: v.description || v.category });
        }
      }
      const rate = fxEntries(fxOf.get(c.id) ?? [], charges);
      charges.push(...rate.charges);
      payments.push(...rate.payments);
      const row = debtRow({ partnerId: c.id, code: c.code, name: c.name, creditDays: c.creditDays }, charges, payments, now);
      return row ? [row] : [];
    });
  }

  /** Số còn nợ của một đơn (mọi đợt giao), sau khi đối trừ phiếu thu, trả hàng, giảm giá và chiết khấu. */
  async owedOn(order: { code: string; customerId: string }, db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<number> {
    const [row] = await this.rows(undefined, order.customerId, db);
    return (row?.items ?? []).filter((i) => i.ref === order.code || i.ref.startsWith(`${order.code}·`)).reduce((s, i) => s + i.amount, 0);
  }

  /**
   * What a customer owes or is about to owe, for the hạn mức công nợ check: `owed` = số dư phải thu hiện tại
   * (đã trừ phiếu thu; trả trước thì âm), `open` = giá trị phần chưa giao của các đơn còn mở — đơn đã đặt
   * nhưng chưa thành công nợ. `excludeOrderId` leaves out the đơn being edited.
   */
  async exposure(
    customerId: string, excludeOrderId?: string, db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<{ owed: number; open: number }> {
    const [rows, orders] = await Promise.all([
      this.rows(undefined, customerId, db),
      db.salesOrder.findMany({
        where: { customerId, status: { notIn: ['HUY', 'HOAN_THANH', 'TRA_TOAN_BO'] }, closedDate: null, ...(excludeOrderId ? { id: { not: excludeOrderId } } : {}) },
        include: { lines: true },
      }),
    ]);
    const open = orders.reduce((sum, o) => {
      const lines: SaleLine[] = o.lines.map((l) => ({
        productId: l.productId, quantity: l.quantity.toNumber(), unitPrice: l.unitPrice.toNumber(), discountRate: l.discountRate?.toNumber() ?? null,
        discountAmount: l.discountAmount.toNumber(), vatRate: l.vatRate.toNumber(), receivedQuantity: l.receivedQuantity.toNumber(), ratioToBase: l.ratioToBase.toNumber(),
      }));
      const discount = o.discountAmount.toNumber();
      return sum + Math.max(0, orderTotals(lines, discount).total - receivedValueOf(lines, discount));
    }, 0);
    return { owed: rows[0]?.balance ?? 0, open };
  }
}
