import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { toDay, vnDay } from '../../common/text.js';
import { addDays, dayMs } from '../../common/settle.js';
import { DebtCharge, DebtRow, DebtSettlement, chargesOfOrder, debtRow } from '../../common/debt-rows.js';
import { Prisma } from '@prisma/client';
import { fxEntries } from '../fx/fx-debts.js';
import { receivedValueOf } from './purchase-order.rules.js';

export const PURCHASE_CHARGE_INCLUDE = {
  lines: true, receipts: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] }, returns: { where: { isCancelled: false } },
} as const satisfies Prisma.PurchaseOrderInclude;
type ChargedOrder = Prisma.PurchaseOrderGetPayload<{ include: typeof PURCHASE_CHARGE_INCLUDE }>;

/** Các khoản phải trả của một đơn nhập: một khoản mỗi lần nhận hàng, hạn "ngày nhập kho + số ngày được nợ". */
export function purchaseCharges(o: ChargedOrder, creditDays: number, warehouseCodes: string[] = []): DebtCharge[] {
  const amount = receivedValueOf(o.lines.map((l) => ({
    quantity: l.quantity.toNumber(), unitPrice: l.unitPrice.toNumber(), receivedQuantity: l.receivedQuantity.toNumber(), vatRate: l.vatRate.toNumber(),
  })));
  const rounds = o.receipts.map((r) => ({ date: toDay(r.date)!, amount: r.amount.toNumber() }));
  // Before the lần nhận were recorded: the đơn's ngày nhận, or its ngày đặt when later lần nhận were recorded since.
  const legacy = toDay(rounds.length ? o.date : (o.receivedDate ?? o.date))!;
  const description = `Nhận hàng đơn nhập ${o.code}` + (warehouseCodes.length ? ` (${warehouseCodes.join(', ')})` : '');
  return chargesOfOrder({ code: o.code, sourceId: o.id, typeLabel: 'Nhập kho', description }, amount, rounds, legacy, (date) => addDays(date, creditDays));
}

/**
 * Công nợ phải trả, computed the way the frontend's DebtService.payables does: each đơn nhập owes
 * the value of the goods ĐÃ NHẬN (VAT included), due "ngày nhập kho + số ngày được nợ"; phiếu chi
 * to the supplier settle it (Chọn tay first, then FIFO); phiếu thu from the supplier (hoàn tiền)
 * count as a charge. Suppliers with no activity are left out.
 */
@Injectable()
export class PayablesService {
  constructor(private readonly prisma: PrismaService) {}

  async rows(today = vnDay()): Promise<DebtRow[]> {
    const [suppliers, orders, vouchers, receipts, bills, fx] = await Promise.all([
      this.prisma.supplier.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.purchaseOrder.findMany({
        where: { status: { not: 'HUY' } },
        include: PURCHASE_CHARGE_INCLUDE,
      }),
      this.prisma.cashVoucher.findMany({ where: { isCancelled: false, partnerType: 'NHA_CUNG_CAP' }, include: { allocations: true } }),
      this.prisma.warehouseVoucher.findMany({
        where: { isCancelled: false, type: 'NHAP' }, select: { code: true, purchaseOrderId: true, reason: true }, orderBy: { code: 'asc' },
      }),
      // Hoá đơn mua hàng/dịch vụ không qua kho (HM…): mỗi hoá đơn một khoản phải trả, hạn tính từ ngày hoá đơn.
      this.prisma.purchaseBill.findMany({ where: { isCancelled: false, isImport: false }, // thuế nhập khẩu nợ ngân sách, không nợ NCC
        orderBy: [{ date: 'asc' }, { code: 'asc' }] }),
      this.prisma.fxDifference.findMany({ where: { isCancelled: false, amount: { not: 0 }, partnerType: 'NHA_CUNG_CAP' }, orderBy: { code: 'asc' } }),
    ]);
    const now = dayMs(today);

    return suppliers.flatMap((s) => {
      const charges: DebtCharge[] = orders
        .filter((o) => o.supplierId === s.id)
        // The phiếu nhập kho of this order (older ones only name it in their lý do).
        .flatMap((o) => purchaseCharges(o, s.creditDays, receipts.filter((w) => w.purchaseOrderId === o.id || (w.reason ?? '').includes(o.code)).map((w) => w.code)));
      for (const b of bills.filter((x) => x.supplierId === s.id)) {
        const date = toDay(b.date)!;
        charges.push({
          ref: b.code, date, dueDate: addDays(date, s.creditDays), amount: b.total.toNumber(), typeLabel: 'Mua hàng không qua kho',
          description: b.description || `Hoá đơn mua hàng ${b.code}`,
        });
      }
      const payments: DebtSettlement[] = [];
      for (const o of orders.filter((x) => x.supplierId === s.id)) {
        for (const r of o.returns) {
          payments.push({
            id: r.id, code: r.code, date: toDay(r.date)!, amount: r.amount.toNumber(), typeLabel: 'Trả lại hàng mua',
            description: `Trả lại hàng đơn nhập ${o.code}: ${r.reason}`, allocations: [{ ref: o.code, amount: r.amount.toNumber() }],
          });
        }
      }
      for (const v of vouchers.filter((x) => x.supplierId === s.id)) {
        const date = v.date.toISOString().slice(0, 10);
        if (v.kind === 'CHI') {
          payments.push({
            id: v.id, code: v.code, date, amount: v.amount.toNumber(), typeLabel: 'Phiếu chi', description: v.description || v.category,
            allocations: v.allocations.map((a) => ({ ref: a.ref, amount: a.amount.toNumber() })),
          });
        } else {
          charges.push({ ref: v.code, date, dueDate: date, amount: v.amount.toNumber(), typeLabel: 'Phiếu thu hoàn tiền', description: v.description || v.category });
        }
      }
      const rate = fxEntries(fx.filter((x) => x.partnerId === s.id), charges);
      charges.push(...rate.charges);
      payments.push(...rate.payments);
      const row = debtRow({ partnerId: s.id, code: s.code, name: s.name, creditDays: s.creditDays }, charges, payments, now);
      return row ? [row] : [];
    });
  }
}
