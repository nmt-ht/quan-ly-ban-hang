// Đơn bán as the danh sách, công nợ and báo cáo compute from it: only the columns they use, as plain numbers and days.
import { AllowanceKind, Prisma, SalesOrderStatus } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { groupBy } from '../../common/group-by.js';
import { jsonRows } from '../../common/json-rows.js';
import { SaleLine, orderTotals, receivedValueOf } from './sales-order.rules.js';

export interface OrderFacts {
  id: string;
  code: string;
  customerId: string;
  status: SalesOrderStatus;
  recipientName: string | null;
  recipientPhone: string | null;
  description: string | null;
  source: string | null;
  orderDate: string;
  neededByDate: string | null;
  dueDate: string | null;
  deliveredDate: string | null;
  closedDate: string | null;
  discountAmount: number;
  promotionId: string | null; // khuyến mãi cả đơn
  salesRep: string; // e-mail
  lines: (SaleLine & { id: string; discountRate: number | null; discountAmount: number; promotionId: string | null; isGift: boolean })[];
}

/** What changes an order's công nợ and doanh thu after it was made; phiếu đã huỷ left out. */
export interface OrderMoves {
  deliveries: { date: string; amount: number }[];
  returns: { id: string; code: string; date: string; amount: number; reason: string; lines: { orderLineId: string; quantity: number; amount: number }[] }[];
  allowances: { id: string; code: string; kind: AllowanceKind; date: string; amount: number; reason: string; lines: { orderLineId: string; taxable: number; vat: number }[] }[];
  paymentDiscounts: { id: string; code: string; date: string; amount: number; reason: string }[];
}

type Db = Prisma.TransactionClient | PrismaService;
type OfOrder<T> = T & { orderId: string };

/** Each table on its own and put together here: far quicker than one subquery per order when every order is read. */
async function orders(db: Db, where: Prisma.Sql): Promise<OrderFacts[]> {
  const [heads, lines] = await Promise.all([
    jsonRows<Omit<OrderFacts, 'lines'>>(db, Prisma.sql`
      SELECT o."id", o."code", o."customerId", o."status", o."recipientName", o."recipientPhone", o."description", o."source", o."orderDate", o."neededByDate",
        o."dueDate", o."deliveredDate", o."closedDate", o."discountAmount", o."promotionId", coalesce(u."email", '') AS "salesRep"
      FROM "SalesOrder" o LEFT JOIN "User" u ON u."id" = o."salesRepId" WHERE ${where} ORDER BY o."orderDate" DESC, o."code" DESC`),
    jsonRows<OfOrder<OrderFacts['lines'][number]>>(db, Prisma.sql`
      SELECT l."orderId", l."id", l."productId", l."quantity", l."unitPrice", l."discountRate", l."discountAmount", l."vatRate", l."receivedQuantity", l."ratioToBase", l."promotionId", l."isGift"
      FROM "SalesOrderLine" l JOIN "SalesOrder" o ON o."id" = l."orderId" WHERE ${where} ORDER BY l."sortOrder"`),
  ]);
  const linesOf = groupBy(lines, (l) => l.orderId);
  return heads.map((o) => ({ ...o, lines: linesOf.get(o.id) ?? [] }));
}

/** `ids` undefined = every order. */
export const orderFacts = (db: Db, ids?: string[]) => orders(db, ids ? Prisma.sql`o."id" = ANY(${ids}::text[])` : Prisma.sql`true`);

/** Đơn chưa huỷ with what moved since: công nợ and doanh thu. */
export async function orderFactsWithMoves(db: Db, pick: { customerId?: string; ids?: string[]; cancelledToo?: boolean } = {}): Promise<(OrderFacts & OrderMoves)[]> {
  const where = Prisma.sql`true
    ${pick.cancelledToo ? Prisma.empty : Prisma.sql`AND o."status" <> 'HUY'`}
    ${pick.customerId ? Prisma.sql`AND o."customerId" = ${pick.customerId}` : Prisma.empty}
    ${pick.ids ? Prisma.sql`AND o."id" = ANY(${pick.ids}::text[])` : Prisma.empty}`;
  const [heads, deliveries, returns, allowances, discounts] = await Promise.all([
    orders(db, where),
    jsonRows<OfOrder<OrderMoves['deliveries'][number]>>(db, Prisma.sql`
      SELECT d."orderId", d."date", d."amount" FROM "SalesOrderDelivery" d JOIN "SalesOrder" o ON o."id" = d."orderId" WHERE ${where} ORDER BY d."date", d."createdAt"`),
    jsonRows<OfOrder<OrderMoves['returns'][number]>>(db, Prisma.sql`
      SELECT r."orderId", r."id", r."code", r."date", r."amount", r."reason", coalesce((SELECT json_agg(json_build_object('orderLineId', x."orderLineId", 'quantity', x."quantity", 'amount', x."amount")
        ORDER BY x."sortOrder") FROM "SalesReturnLine" x WHERE x."returnId" = r."id"), '[]') AS "lines"
      FROM "SalesReturn" r JOIN "SalesOrder" o ON o."id" = r."orderId" WHERE NOT r."isCancelled" AND ${where} ORDER BY r."createdAt"`),
    jsonRows<OfOrder<OrderMoves['allowances'][number]>>(db, Prisma.sql`
      SELECT a."orderId", a."id", a."code", a."kind", a."date", a."amount", a."reason", coalesce((SELECT json_agg(json_build_object('orderLineId', x."orderLineId", 'taxable', x."taxable", 'vat', x."vat")
        ORDER BY x."sortOrder") FROM "SalesAllowanceLine" x WHERE x."allowanceId" = a."id"), '[]') AS "lines"
      FROM "SalesAllowance" a JOIN "SalesOrder" o ON o."id" = a."orderId" WHERE NOT a."isCancelled" AND ${where} ORDER BY a."createdAt"`),
    jsonRows<OfOrder<OrderMoves['paymentDiscounts'][number]>>(db, Prisma.sql`
      SELECT p."orderId", p."id", p."code", p."date", p."amount", p."reason" FROM "PaymentDiscount" p JOIN "SalesOrder" o ON o."id" = p."orderId" WHERE NOT p."isCancelled" AND ${where} ORDER BY p."createdAt"`),
  ]);
  const by = <T extends { orderId: string }>(rows: T[]) => groupBy(rows, (r) => r.orderId);
  const [d, r, a, p] = [by(deliveries), by(returns), by(allowances), by(discounts)];
  return heads.map((o) => ({ ...o, deliveries: d.get(o.id) ?? [], returns: r.get(o.id) ?? [], allowances: a.get(o.id) ?? [], paymentDiscounts: p.get(o.id) ?? [] }));
}

/** Tổng thanh toán and giá trị khách thực nhận, computed as everywhere else (sales-order.rules). */
export const withTotals = <O extends OrderFacts>(o: O) => ({ ...o, totalOrder: orderTotals(o.lines, o.discountAmount).total, receivedValue: receivedValueOf(o.lines, o.discountAmount) });
