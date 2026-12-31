import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CustomerType, Prisma, SaleType, SalesOrderStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { checkContractLink } from '../contracts/contract-link.js';
import { InventoryService, VoucherLineInput } from '../inventory/inventory.service.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { CASH_INCLUDE, cashToApi } from '../cash/cash-voucher.mapper.js';
import { overdraw } from '../cash/cash-balance.js';
import { AuditService } from '../../audit/audit.service.js';
import { ReceivablesService } from './receivables.service.js';
import { paymentDiscountToApi } from './payment-discount.mapper.js';
import { RETURN_INCLUDE, returnToApi } from './returns.js';
import { ALLOWANCE_INCLUDE, allowanceToApi } from './allowances.js';
import { diff, vnd } from '../../audit/audit.diff.js';
import {
  ListPrice, LsxState, PriceSource, SALE_TYPE_LABEL, belowMinPrice, STATUS_LABEL, SaleLine, canCancel, canClose, canDeliver, canEdit, deriveStatus, lineDiscount, lineRemaining,
  foreignCurrency, linesNeedingLsx, orderTotals, priceFor, receivedValueOf, round4, saleTypeIssue,
} from './sales-order.rules.js';
import { SnapshotCache } from '../../common/snapshot-cache.js';
import { type PageOrder, SalesOrderPageQuery, orderWhere, pageOf } from './sales-order-page.js';
import { orderFacts, orderFactsWithMoves, withTotals } from './order-facts.js';
import { ProductionOrderPageQuery, productionPageOf } from './production-order-page.js';
import { lockOrderFor, orderVisibleTo } from './order-access.js';
import { inOrderOf } from '../../common/paging.js';
import { assertOpenPeriod, documentDay } from '../../common/period-lock.js';
import { byStockAccount } from '../../common/stock-account.js';
import { activeWhere, forCustomer, giftsFor, lineDiscountFor, orderDiscountFor, toRule } from '../pricing/promotion.rules.js';
import { sliceCalc } from './invoice.rules.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { ProductionAccountingService } from '../accounting/production-accounting.js';

type Tx = Prisma.TransactionClient;

const FINISHED_GOODS_WAREHOUSE = 'wh-thanhpham';

export interface SaleLineInput {
  id?: string;
  productId: string;
  unit: string;
  unitName?: string;
  ratioToBase?: number;
  quantity: number;
  unitPrice: number;
  /** Đơn giá nguyên tệ (đơn thu bằng ngoại tệ); unitPrice is then its quy đổi ra VND. */
  unitPriceFx?: number;
  discountRate?: number;
  discountAmount?: number;
  vatRate?: number;
  warehouseId?: string;
  length?: number;
  width?: number;
  note?: string;
  /** Khuyến mãi đã áp vào dòng; hàng tặng = chiết khấu 100% (Pha 1.6). */
  promotionId?: string;
  isGift?: boolean;
}

export interface SalesOrderInput {
  customerId: string;
  recipientName?: string;
  recipientPhone?: string;
  deliveryAddress?: string;
  description?: string;
  source?: string;
  tagIds: string[];
  orderDate: string;
  neededByDate?: string;
  /** Loại chứng từ bán hàng (MISA): trong nước (mặc định) / xuất khẩu. */
  saleType?: SaleType;
  /** Xuất khẩu thu bằng ngoại tệ: mã tiền và tỷ giá quy đổi ra VND. */
  currency?: string;
  exchangeRate?: number;
  salesRep?: string; // e-mail of the người bán, as the frontend keeps it
  discountAmount: number;
  payNowAccountId?: string;
  /** Khuyến mãi theo tổng đơn đã áp vào Chiết khấu cả đơn. */
  promotionId?: string;
  overrideCreditLimit?: boolean;
  /** Lập đơn từ báo giá (Pha 1.4): the báo giá is marked Đã chốt and linked to the new order. */
  quotationId?: string;
  /** Hợp đồng bán mà đơn này thực hiện; phải của đúng khách và còn đang thực hiện. */
  contractId?: string;
  lines: SaleLineInput[];
  updatedAt?: string;
}

/** A line already on a chứng từ: an order's own line, or the báo giá it comes from — its giá and chiết khấu are kept. */
type PricedLine = {
  productId: string; unitName: string | null; unitPrice: Prisma.Decimal; discountAmount: Prisma.Decimal; isGift: boolean;
  quantity: Prisma.Decimal; ratioToBase: Prisma.Decimal;
};

/** Đơn đang nằm trên một chuyến chưa xong (gom đơn / đã xuất kho): mã chuyến, or null. */
export async function activeTripOf(tx: Tx, orderId: string): Promise<{ code: string; status: string } | null> {
  const link = await tx.deliveryTripOrder.findFirst({
    where: { orderId, trip: { status: { in: ['GOM_DON', 'DA_XUAT_KHO'] } } }, select: { trip: { select: { code: true, status: true } } },
  });
  return link?.trip ?? null;
}

export interface DeliveryInput {
  date: string;
  note?: string;
  items: { lineIndex: number; quantity: number; warehouseId?: string }[];
}

/** Thu tiền ngay vào hai quỹ: phần `amount` vào quỹ thứ hai này, phần còn lại vào quỹ của đơn (payNowAccountId). */
export interface PaySplit {
  accountId: string;
  amount: number;
}

const ORDER_INCLUDE = {
  lines: { orderBy: { sortOrder: 'asc' } },
  tags: { select: { tagId: true } },
  createdBy: { select: { email: true } },
  salesRep: { select: { email: true } },
  deliveryTripOrders: { select: { tripId: true, trip: { select: { date: true } } } },
  returns: { include: RETURN_INCLUDE, orderBy: { createdAt: 'asc' } },
  allowances: { include: ALLOWANCE_INCLUDE, orderBy: { createdAt: 'asc' } },
  paymentDiscounts: { orderBy: { createdAt: 'asc' } },
  quotation: { select: { id: true, code: true } },
  deliveries: { include: { lines: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} as const satisfies Prisma.SalesOrderInclude;

// The đơn bán a lệnh comes from, as the xưởng needs it: mã, khách, ngày cần giao and the quy cách ordered — no giá.
const LSX_INCLUDE = {
  createdBy: { select: { email: true } },
  sourceOrder: {
    select: {
      code: true, neededByDate: true, customer: { select: { name: true } },
      lines: { select: { productId: true, unit: true, unitName: true, quantity: true, length: true, width: true, note: true }, orderBy: { sortOrder: 'asc' } },
    },
  },
} as const satisfies Prisma.ProductionOrderInclude;

const ORDER_FIELDS = {
  customer: 'Khách hàng', recipientName: 'Người nhận', recipientPhone: 'Điện thoại nhận', deliveryAddress: 'Địa chỉ giao',
  description: 'Diễn giải', source: 'Nguồn đơn', saleType: 'Loại bán hàng', currency: 'Loại tiền', exchangeRate: 'Tỷ giá', orderDate: 'Ngày đặt', neededByDate: 'Ngày cần giao', salesRep: 'Người bán',
  discountAmount: 'Chiết khấu cả đơn', payNow: 'Thu tiền ngay', contract: 'Hợp đồng', tags: 'Thẻ', lines: 'Dòng hàng',
};

/** The parts of an order the Sửa đơn diff compares, before names are looked up. */
interface OrderShape {
  customerId: string; recipientName: string | null; recipientPhone: string | null; deliveryAddress: string | null;
  description: string | null; source: string | null; saleType: SaleType; currency: string | null; exchangeRate: unknown; orderDate: Date | null; neededByDate: Date | null;
  discountAmount: unknown; payNowAccountId: string | null; salesRepId: string | null; tagIds: string[]; contractId?: string | null;
  lines: { productId: string; quantity: unknown; unitName: string | null; unit: string; unitPrice: unknown; discountAmount: unknown; vatRate: unknown; length?: unknown; width?: unknown }[];
}

type OrderRow = Prisma.SalesOrderGetPayload<{ include: typeof ORDER_INCLUDE }>;
type LineRow = OrderRow['lines'][number];
type LsxRow = Prisma.ProductionOrderGetPayload<{ include: typeof LSX_INCLUDE }>;

export const saleLine = (l: LineRow): SaleLine => ({
  productId: l.productId, quantity: l.quantity.toNumber(), unitPrice: l.unitPrice.toNumber(), discountRate: l.discountRate?.toNumber() ?? null,
  discountAmount: l.discountAmount.toNumber(), vatRate: l.vatRate.toNumber(), receivedQuantity: l.receivedQuantity.toNumber(), ratioToBase: l.ratioToBase.toNumber(),
});

/** The frontend's SalesOrder: day-only dates, e-mails for people, tagIds, totals derived from the lines. */
export function orderToApi(o: OrderRow) {
  const { lines, tags, createdBy, createdById: _c, salesRep, salesRepId: _r, deliveryTripOrders, returns, allowances, paymentDiscounts, quotation, deliveries, orderDate, neededByDate, dueDate, deliveredDate, closedDate, exchangeRate, ...rest } = o;
  const nums = lines.map(saleLine);
  const discount = o.discountAmount.toNumber();
  const t = orderTotals(nums, discount);
  const lastTrip = [...deliveryTripOrders].sort((a, b) => b.trip.date.getTime() - a.trip.date.getTime())[0];
  return {
    ...rest,
    exchangeRate: exchangeRate?.toNumber() ?? null,
    orderDate: toDay(orderDate)!, neededByDate: toDay(neededByDate), dueDate: toDay(dueDate), deliveredDate: toDay(deliveredDate), closedDate: toDay(closedDate),
    tagIds: tags.map((x) => x.tagId),
    salesRep: salesRep?.email ?? '',
    createdBy: createdBy.email,
    tripId: lastTrip?.tripId ?? null,
    totalGoods: t.goods, totalOrder: t.total, vatAmount: t.vat, receivedValue: receivedValueOf(nums, discount),
    // Trả hàng (Pha 1.5): every phiếu TH…, and the value of the ones not huỷ — công nợ = receivedValue − returnedValue.
    returns: returns.map(returnToApi),
    returnedValue: returns.filter((r) => !r.isCancelled).reduce((s, r) => s + r.amount.toNumber(), 0),
    // Giảm giá hàng bán: every phiếu GG…, and the value (VAT included) of the ones not huỷ — công nợ = receivedValue − returnedValue − allowedValue.
    allowances: allowances.map(allowanceToApi),
    allowedValue: allowances.filter((a) => !a.isCancelled).reduce((s, a) => s + a.amount.toNumber(), 0),
    // Chiết khấu thanh toán: giảm số còn nợ như tiền đã thu, không đổi doanh thu.
    paymentDiscounts: paymentDiscounts.map(paymentDiscountToApi),
    discountedValue: paymentDiscounts.filter((d) => !d.isCancelled).reduce((s, d) => s + d.amount.toNumber(), 0),
    quotationId: quotation?.id ?? null,
    quotationCode: quotation?.code ?? null,
    // Đợt khách nhận hàng, in the order they were recorded (hoá đơn GTGT theo đợt); lines empty for đợt recorded before.
    deliveries: deliveries.map((d) => ({
      id: d.id, date: toDay(d.date)!, amount: d.amount.toNumber(), tripId: d.tripId,
      lines: d.lines.map((x) => ({ orderLineId: x.orderLineId, quantity: x.quantity.toNumber() })),
    })),
    lines: lines.map(({ orderId: _o, sortOrder: _s, ...l }, i) => ({ ...l, lineTotal: t.lines[i].gross })),
  };
}

/** The frontend's ProductionOrder (createdDate is the day it was made). */
export function lsxToApi({ createdBy, createdById: _c, createdAt, startDate, completeDate, sourceOrder, ...x }: LsxRow) {
  return {
    ...x, createdAt, createdDate: toDay(createdAt)!, startDate: toDay(startDate), completeDate: toDay(completeDate), createdBy: createdBy?.email ?? null,
    // Read-only, for people who may not open the đơn itself (Nhân viên xưởng): the lines of this thành phẩm only.
    sourceOrder: {
      code: sourceOrder.code, customerName: sourceOrder.customer.name, neededByDate: toDay(sourceOrder.neededByDate),
      lines: sourceOrder.lines.filter((l) => l.productId === x.productId).map((l) => ({
        unit: l.unitName ?? l.unit, quantity: l.quantity.toNumber(), length: l.length?.toNumber() ?? null, width: l.width?.toNumber() ?? null, note: l.note,
      })),
    },
  };
}

@Injectable()
export class SalesService {
  /** Đơn of the last few bộ lọc, so turning the page or typing in Tìm kiếm does not read them all again. */
  private readonly listed = new SnapshotCache<PageOrder[]>(3);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly inventory: InventoryService,
    private readonly audit: AuditService,
    private readonly receivables: ReceivablesService,
    private readonly ledger: LedgerService,
    private readonly productionAccounting: ProductionAccountingService,
  ) {}

  /** An order with names instead of ids, lines as "SP0000003 × 2 m² (120×80) @ 150.000 ₫ · CK 5.000 ₫ · VAT 8%". */
  private async described(tx: Tx, o: OrderShape) {
    const [customer, rep, account, tags, products, contract] = await Promise.all([
      tx.customer.findUnique({ where: { id: o.customerId }, select: { code: true, name: true } }),
      o.salesRepId ? tx.user.findUnique({ where: { id: o.salesRepId }, select: { name: true } }) : null,
      o.payNowAccountId ? tx.cashAccount.findUnique({ where: { id: o.payNowAccountId }, select: { name: true } }) : null,
      o.tagIds.length ? tx.tag.findMany({ where: { id: { in: o.tagIds } }, select: { name: true } }) : [],
      tx.product.findMany({ where: { id: { in: o.lines.map((l) => l.productId) } }, select: { id: true, code: true } }),
      o.contractId ? tx.contract.findUnique({ where: { id: o.contractId }, select: { code: true } }) : null,
    ]);
    const code = new Map(products.map((p) => [p.id, p.code]));
    return {
      ...o,
      contract: contract?.code ?? null,
      customer: customer ? `${customer.code} · ${customer.name}` : o.customerId,
      saleType: SALE_TYPE_LABEL[o.saleType],
      salesRep: rep?.name ?? null,
      payNow: account?.name ?? null,
      tags: tags.map((t) => t.name),
      lines: o.lines.map((l) => {
        const size = l.length && l.width ? ` (${Number(l.length)}×${Number(l.width)})` : '';
        const ck = Number(l.discountAmount) ? ` · CK ${vnd(l.discountAmount)}` : '';
        return `${code.get(l.productId) ?? l.productId} × ${Number(l.quantity)} ${l.unitName ?? l.unit}${size} @ ${vnd(l.unitPrice)}${ck} · VAT ${Number(l.vatRate)}%`;
      }),
    };
  }

  private async logLsx(tx: Tx, x: { id: string; code: string }, action: string, summary: string, orderCode: string, related: string[] = []) {
    await this.audit.log(tx, { action, entityType: 'ProductionOrder', entityId: x.id, entityCode: x.code, summary, related: [orderCode, ...related] });
  }

  // ---------- đọc ----------

  /** The orders `user` sees, see order-access.ts. */
  visibleTo(user: AuthUser): Prisma.SalesOrderWhereInput {
    return orderVisibleTo(user);
  }

  /**
   * The orders the app keeps in memory. With `recentDays` (Pha 1.1, what the app loads at sign-in): every order still
   * open plus those ordered in the last N days — older closed ones are read page by page (page()) or by id.
   */
  async orders(user: AuthUser, recentDays?: number, pick?: { ids?: string[]; codes?: string[] }) {
    const since = recentDays ? new Date(Date.now() - recentDays * 86_400_000) : null;
    // `pick`: just these orders (by id or mã), for screens that show an order the app did not load.
    const window: Prisma.SalesOrderWhereInput = pick?.ids?.length || pick?.codes?.length
      ? { OR: [...(pick.ids?.length ? [{ id: { in: pick.ids } }] : []), ...(pick.codes?.length ? [{ code: { in: pick.codes } }] : [])] }
      : since
      ? { OR: [{ status: { notIn: ['HOAN_THANH', 'HUY', 'TRA_TOAN_BO'] }, closedDate: null }, { orderDate: { gte: fromDay(vnDay(since))! } }] }
      : {};
    const rows = await this.prisma.salesOrder.findMany({
      where: { AND: [this.visibleTo(user), window] }, include: ORDER_INCLUDE, orderBy: [{ orderDate: 'desc' }, { code: 'desc' }],
    });
    return rows.map(orderToApi);
  }

  /** Danh sách đơn hàng bán theo trang (Pha 1.1), see sales-order-page.ts. */
  async page(user: AuthUser, q: SalesOrderPageQuery) {
    const filters = [this.visibleTo(user), orderWhere(q)].filter((w) => Object.keys(w).length);
    const [rows, customers, products, users] = await Promise.all([
      this.listed.get(this.prisma, JSON.stringify(filters), async () => {
        const ids = filters.length ? (await this.prisma.salesOrder.findMany({ where: { AND: filters }, select: { id: true } })).map((o) => o.id) : undefined;
        return (await orderFacts(this.prisma, ids)).map(withTotals);
      }),
      this.prisma.customer.findMany({ select: { id: true, code: true, name: true, companyName: true, phone: true } }),
      this.prisma.product.findMany({ select: { id: true, code: true, name: true, crossRefCode: true } }),
      this.prisma.user.findMany({ select: { email: true, name: true } }),
    ]);
    const page = pageOf(rows, q, {
      customers: new Map(customers.map((c) => [c.id, c])),
      products: new Map(products.map((p) => [p.id, p])),
      users: new Map(users.map((u) => [u.email, u.name])),
    }, vnDay());
    const full = await this.prisma.salesOrder.findMany({ where: { id: { in: page.rows.map((o) => o.id) } }, include: ORDER_INCLUDE });
    return { ...page, rows: inOrderOf(page.rows, full).map(orderToApi) };
  }

  /**
   * Đơn hàng and doanh số per khách over their whole history (Pha 1.1: the app no longer holds every order). Counts only
   * the orders this user may see, as the screens did.
   */
  async customerStats(user: AuthUser) {
    const rows = await this.prisma.salesOrder.findMany({ where: this.visibleTo(user), include: ORDER_INCLUDE });
    const out: Record<string, { orderCount: number; receivedOrders: number; revenue: number; lastPurchase: string | null; openOrders: number }> = {};
    for (const o of rows.map(orderToApi)) {
      const s = (out[o.customerId] ??= { orderCount: 0, receivedOrders: 0, revenue: 0, lastPurchase: null, openOrders: 0 });
      s.orderCount++;
      if (o.status === 'HUY') continue;
      if (o.receivedValue > 0) {
        s.receivedOrders++;
        s.revenue += o.receivedValue;
        const d = o.deliveredDate ?? o.orderDate;
        if (!s.lastPurchase || d > s.lastPurchase) s.lastPurchase = d;
      }
      if (!(o.status === 'HOAN_THANH' || o.status === 'TRA_TOAN_BO' || !!o.closedDate)) s.openOrders++;
    }
    return out;
  }

  /** Every order, whoever sells it — for báo cáo and tổng quan, which only show totals. */
  /** Thông báo: đơn this user may see, past the day the customer needed it, with lines still to deliver (Tổng quan's rule). */
  async lateOrderCount(user: AuthUser, today = vnDay()): Promise<number> {
    const rows = await this.prisma.salesOrder.findMany({
      where: {
        AND: [this.visibleTo(user), { neededByDate: { lt: fromDay(today)! }, closedDate: null, status: { notIn: ['HUY', 'HOAN_THANH', 'TRA_TOAN_BO'] } }],
      },
      select: { lines: { select: { quantity: true, receivedQuantity: true } } },
    });
    return rows.filter((o) => o.lines.some((l) => Math.round((Number(l.quantity) - Number(l.receivedQuantity)) * 1e4) > 0)).length;
  }

  /** Every order, whoever sells it, for báo cáo. */
  async allOrders() {
    return (await orderFactsWithMoves(this.prisma, { cancelledToo: true })).map(withTotals);
  }

  async orderFor(id: string, user: AuthUser) {
    const o = await this.prisma.salesOrder.findFirst({ where: { id, ...this.visibleTo(user) }, include: ORDER_INCLUDE });
    if (!o) throw new NotFoundException('Không tìm thấy đơn hàng');
    return orderToApi(o);
  }

  /**
   * Giá vốn đã chốt khi xuất hàng của đơn (per base unit, by mặt hàng): from its own phiếu xuất and those of the chuyến
   * that carried it. Mặt hàng chưa xuất are absent — the tab Giá vốn shows today's average for them.
   */
  async issuedCosts(id: string, user: AuthUser): Promise<Record<string, number>> {
    const o = await this.prisma.salesOrder.findFirst({ where: { id, ...this.visibleTo(user) }, select: { id: true } });
    if (!o) throw new NotFoundException('Không tìm thấy đơn hàng');
    return this.prisma.$transaction(async (tx) => {
      const trips = (await tx.deliveryTripOrder.findMany({ where: { orderId: id }, select: { tripId: true } })).map((t) => t.tripId);
      const issued = await this.inventory.issuedCost(tx, { OR: [{ salesOrderId: id }, ...(trips.length ? [{ deliveryTripId: { in: trips } }] : [])] });
      return Object.fromEntries(issued);
    });
  }

  async order(id: string, db: Tx | PrismaService = this.prisma) {
    const o = await db.salesOrder.findUnique({ where: { id }, include: ORDER_INCLUDE });
    if (!o) throw new NotFoundException('Không tìm thấy đơn hàng');
    return orderToApi(o);
  }

  /**
   * Lệnh sản xuất the app keeps in memory. With `recentDays` (Pha 1.1, what the app loads at sign-in): lệnh còn mở
   * (Nháp / Đang sản xuất) plus those made within the window. `pick`: just these by id or mã, for screens showing older ones.
   */
  async productionOrders(recentDays?: number, pick?: { ids?: string[]; codes?: string[]; sourceOrderId?: string }) {
    const since = recentDays ? fromDay(vnDay(new Date(Date.now() - recentDays * 86_400_000)))! : null;
    const where: Prisma.ProductionOrderWhereInput = pick?.sourceOrderId
      ? { sourceOrderId: pick.sourceOrderId }
      : pick?.ids?.length || pick?.codes?.length
      ? { OR: [...(pick.ids?.length ? [{ id: { in: pick.ids } }] : []), ...(pick.codes?.length ? [{ code: { in: pick.codes } }] : [])] }
      : since ? { OR: [{ status: { in: ['NHAP', 'DANG_SAN_XUAT'] } }, { createdAt: { gte: since } }] } : {};
    const rows = await this.prisma.productionOrder.findMany({ where, include: LSX_INCLUDE, orderBy: [{ createdAt: 'desc' }, { code: 'desc' }] });
    return rows.map(lsxToApi);
  }

  /** Danh sách lệnh sản xuất theo trang (Pha 1.1), see production-order-page.ts. */
  async productionPage(q: ProductionOrderPageQuery) {
    const [rows, products, waitingOrders] = await Promise.all([
      this.prisma.productionOrder.findMany({ include: LSX_INCLUDE }),
      this.prisma.product.findMany({ select: { id: true, code: true, name: true, baseUnit: true } }),
      this.prisma.salesOrder.count({ where: { status: 'CHO_SAN_XUAT' } }),
    ]);
    const page = productionPageOf(rows.map(lsxToApi), q, { products: new Map(products.map((p) => [p.id, p])) }, vnDay());
    return { ...page, waitingOrders };
  }

  private async lsx(id: string, db: Tx | PrismaService = this.prisma) {
    const x = await db.productionOrder.findUnique({ where: { id }, include: LSX_INCLUDE });
    if (!x) throw new NotFoundException('Không tìm thấy lệnh sản xuất');
    return lsxToApi(x);
  }

  // ---------- đơn hàng ----------

  create(input: SalesOrderInput, user: AuthUser) {
    return this.prisma.$transaction((tx) => this.createIn(tx, input, user));
  }

  /**
   * Lập đơn trong transaction của người gọi. Đơn bán lẻ (`retail`) bán hàng có sẵn trong kho, kể cả thành phẩm,
   * nên vào thẳng Chờ giao hàng và không xét hạn mức công nợ (thu đủ tiền ngay).
   */
  async createIn(tx: Tx, input: SalesOrderInput, user: AuthUser, opts: { retail?: boolean } = {}) {
    const quote = input.quotationId ? await this.openQuotation(tx, input.quotationId, input.customerId) : null;
    const refs = await this.checkInput(tx, input, user, quote?.lines ?? [], quote?.discountAmount.toNumber() ?? 0);
    await checkContractLink(tx, input.contractId, 'BAN', input.customerId);
    const credit = opts.retail ? '' : await this.checkCredit(tx, input, user);
    const lines = lineRows(input.lines);
    const status = deriveStatus({ status: 'CHO_SAN_XUAT', lines: lines.map(rowToSaleLine), receivedValue: 0 }, [], opts.retail ? () => false : refs.isTp);
    const o = await tx.salesOrder.create({
      data: {
        ...headerFields(input), code: await this.sequences.nextCode('DH', tx), status, salesRepId: refs.salesRepId, createdById: user.id,
        isRetail: !!opts.retail,
        tags: { create: [...new Set(input.tagIds)].map((tagId) => ({ tagId })) },
        lines: { create: lines },
      },
    });
    if (quote) await tx.quotation.update({ where: { id: quote.id }, data: { status: 'DA_CHOT', orderId: o.id } });
    const saved = await this.order(o.id, tx);
    const customer = await tx.customer.findUnique({ where: { id: input.customerId }, select: { code: true, name: true } });
    await this.audit.log(tx, {
      action: 'sales_order.create', entityType: 'SalesOrder', entityId: o.id, entityCode: o.code,
      summary: `Lập đơn hàng bán ${o.code} · ${customer?.code} ${customer?.name} · ${lines.length} dòng · ${vnd(saved.totalOrder)}`
        + (quote ? ` · từ báo giá ${quote.code}` : '') + (input.payNowAccountId ? ' · thu tiền ngay' : '') + credit,
      related: [...(customer ? [customer.code] : []), ...(quote ? [quote.code] : [])],
    });
    if (quote) {
      await this.audit.log(tx, {
        action: 'quotation.convert', entityType: 'Quotation', entityId: quote.id, entityCode: quote.code,
        summary: `Chốt báo giá ${quote.code}: đã lập đơn hàng ${o.code}`, related: [o.code],
      });
    }
    return saved;
  }

  /** Before production starts and before any delivery. Draft lệnh sản xuất follow the thành phẩm lines. */
  update(id: string, input: SalesOrderInput, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const o = await this.lockedFor(tx, id, user);
      if (input.updatedAt && new Date(input.updatedAt).getTime() !== o.updatedAt.getTime()) {
        throw new ConflictException(`${o.code} vừa được người khác lưu — tải lại để xem bản mới rồi sửa tiếp.`);
      }
      const lsx = await tx.productionOrder.findMany({ where: { sourceOrderId: id } });
      if (!canEdit(this.state(o), lsx)) throw new BadRequestException('Đơn đã sản xuất hoặc đã giao, không sửa được.');
      const refs = await this.checkInput(tx, input, user, o.lines, o.discountAmount.toNumber());
      await checkContractLink(tx, input.contractId, 'BAN', input.customerId, o.contractId);
      const credit = await this.checkCredit(tx, input, user, id);
      const lines = lineRows(input.lines);
      const before = await this.described(tx, { ...o, tagIds: o.tags.map((t) => t.tagId) });

      // Lệnh SX còn nháp đi theo dòng thành phẩm: dòng bị bỏ thì huỷ lệnh, đổi số lượng thì cập nhật lệnh.
      const baseQty = new Map<string, number>();
      for (const l of lines) if (refs.isTp(l.productId)) baseQty.set(l.productId, round4((baseQty.get(l.productId) ?? 0) + l.quantity * l.ratioToBase));
      for (const x of lsx.filter((p) => p.status === 'NHAP')) {
        const q = baseQty.get(x.productId);
        await tx.productionOrder.update({ where: { id: x.id }, data: q ? { quantity: q } : { status: 'HUY', cancelReason: 'Dòng hàng đã bỏ khỏi đơn' } });
        if (!q) await this.logLsx(tx, x, 'production_order.cancel', `Huỷ lệnh sản xuất ${x.code}: dòng hàng đã bỏ khỏi đơn ${o.code}`, o.code);
        else if (q !== x.quantity.toNumber()) {
          await this.logLsx(tx, x, 'production_order.update', `Đổi số lượng lệnh ${x.code} từ ${x.quantity.toNumber()} thành ${q} theo đơn ${o.code}`, o.code);
        }
      }

      await tx.salesOrderLine.deleteMany({ where: { orderId: id } });
      await tx.salesOrderTag.deleteMany({ where: { orderId: id } });
      await tx.salesOrder.update({
        where: { id },
        data: {
          ...headerFields(input), salesRepId: refs.salesRepId,
          tags: { create: [...new Set(input.tagIds)].map((tagId) => ({ tagId })) },
          lines: { create: lines },
        },
      });
      await this.refreshStatus(tx, id);
      const after = await this.described(tx, { ...headerFields(input), salesRepId: refs.salesRepId, tagIds: [...new Set(input.tagIds)], lines });
      await this.audit.log(tx, {
        action: 'sales_order.update', entityType: 'SalesOrder', entityId: id, entityCode: o.code, summary: `Sửa đơn hàng bán ${o.code}${credit}`,
        changes: diff(before, after, ORDER_FIELDS),
      });
      return this.order(id, tx);
    });
  }

  cancel(id: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const o = await this.lockedFor(tx, id, user);
      if (!canCancel(this.state(o))) throw new BadRequestException(`Đơn ${STATUS_LABEL[o.status].toLowerCase()} — không huỷ được.`);
      const trip = await activeTripOf(tx, id);
      if (trip) throw new BadRequestException(`Đơn ${o.code} đang nằm trên chuyến ${trip.code} — bỏ đơn khỏi chuyến trước khi huỷ.`);
      const open = await tx.productionOrder.findMany({ where: { sourceOrderId: id, status: { in: ['NHAP', 'DANG_SAN_XUAT'] } } });
      await tx.productionOrder.updateMany({
        where: { id: { in: open.map((x) => x.id) } },
        data: { status: 'HUY', cancelReason: `Huỷ theo đơn ${o.code}` },
      });
      for (const x of open) await this.logLsx(tx, x, 'production_order.cancel', `Huỷ lệnh sản xuất ${x.code} theo đơn ${o.code}`, o.code);
      await tx.salesOrder.update({ where: { id }, data: { status: 'HUY', cancelReason: reason ?? null } });
      await this.audit.log(tx, {
        action: 'sales_order.cancel', entityType: 'SalesOrder', entityId: id, entityCode: o.code,
        summary: `Huỷ đơn hàng bán ${o.code}${reason ? `: ${reason}` : ''}${open.length ? ` (kèm ${open.length} lệnh sản xuất)` : ''}`,
        related: open.map((x) => x.code),
      });
      return this.order(id, tx);
    });
  }

  /** Kết thúc đơn: the customer will not take the rest — stays Giao một phần, no more deliveries. */
  close(id: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const o = await this.lockedFor(tx, id, user);
      if (!canClose(this.state(o))) throw new BadRequestException('Chỉ kết thúc được đơn đang giao một phần.');
      const trip = await activeTripOf(tx, id);
      if (trip) throw new BadRequestException(`Đơn ${o.code} đang nằm trên chuyến ${trip.code} — bỏ đơn khỏi chuyến trước khi kết thúc.`);
      await tx.salesOrder.update({ where: { id }, data: { closedDate: fromDay(vnDay()) } });
      await this.audit.log(tx, {
        action: 'sales_order.close', entityType: 'SalesOrder', entityId: id, entityCode: o.code,
        summary: `Kết thúc đơn ${o.code}: khách không lấy phần còn lại`,
      });
      return this.order(id, tx);
    });
  }

  /**
   * Giao hàng: what the customer actually takes (all or part). One phiếu xuất kho per kho through
   * InventoryService (dịch vụ không xuất kho); công nợ phải thu = receivedValue. With "Thu tiền ngay"
   * a phiếu thu for exactly the newly received value is made, settled against this order.
   */
  deliver(id: string, input: DeliveryInput, user: AuthUser) {
    return this.prisma.$transaction((tx) => this.deliverIn(tx, id, input, user));
  }

  /** Giao hàng trong transaction của người gọi (bán lẻ: lập đơn rồi giao ngay). */
  async deliverIn(tx: Tx, id: string, input: DeliveryInput, user: AuthUser, split?: PaySplit) {
    const o = await this.lockedFor(tx, id, user);
    if (!canDeliver(this.state(o))) throw new BadRequestException('Đơn này không ở trạng thái giao hàng được.');
    await assertOpenPeriod(tx, input.date, 'Giao hàng');
    // Hàng của đơn đang trên xe: giao qua chuyến (chốt giao), không giao tay thêm lần nữa.
    const trip = await activeTripOf(tx, id);
    if (trip?.status === 'DA_XUAT_KHO') throw new BadRequestException(`Hàng của đơn ${o.code} đang trên chuyến ${trip.code} — chốt giao trên chuyến.`);
    const types = await this.productTypes(tx, o.lines.map((l) => l.productId));
    const nums = o.lines.map(saleLine);
    const before = receivedValueOf(nums, o.discountAmount.toNumber());

    const byWarehouse = new Map<string, Map<string, number>>();
    let moved = false;
    for (const it of input.items) {
      const line = nums[it.lineIndex];
      if (!line) throw new BadRequestException(`Dòng ${it.lineIndex + 1} không có trong đơn.`);
      // More than the dòng still owes is refused, not cut down without a word: the phiếu xuất must match what left.
      const owed = lineRemaining(line);
      const qty = round4(it.quantity);
      if (qty > owed) throw new BadRequestException(`Dòng ${it.lineIndex + 1}: còn phải giao ${owed}, không giao được ${qty}.`);
      if (qty <= 0) continue;
      line.receivedQuantity = round4(line.receivedQuantity + qty);
      moved = true;
      if (types.get(line.productId) !== 'DICH_VU') {
        // Hàng hoá always leaves a kho: the one chosen, else the kho on the order line.
        const warehouseId = it.warehouseId || o.lines[it.lineIndex].warehouseId;
        if (!warehouseId) throw new BadRequestException(`Dòng ${it.lineIndex + 1}: chọn kho xuất.`);
        const m = byWarehouse.get(warehouseId) ?? new Map<string, number>();
        m.set(line.productId, round4((m.get(line.productId) ?? 0) + qty * line.ratioToBase));
        byWarehouse.set(warehouseId, m);
      }
    }
    if (!moved) throw new BadRequestException('Không có số lượng nào để giao — các dòng đã giao đủ hoặc số giao bằng 0.');

    const voucherIds: string[] = [];
    for (const [warehouseId, m] of byWarehouse) {
      voucherIds.push(await this.inventory.post(tx, {
        type: 'XUAT', date: input.date, warehouseId, salesOrderId: o.id,
        reason: `Xuất kho giao đơn ${o.code}${input.note ? ` — ${input.note}` : ''}`,
        lines: [...m].map(([productId, quantity]) => ({ productId, quantity })),
      }, user));
    }
    for (const [i, l] of o.lines.entries()) {
      if (nums[i].receivedQuantity !== l.receivedQuantity.toNumber()) {
        await tx.salesOrderLine.update({ where: { id: l.id }, data: { receivedQuantity: nums[i].receivedQuantity } });
      }
    }
    await tx.salesOrder.update({ where: { id }, data: { deliveredDate: fromDay(input.date), dueDate: null } });
    const status = await this.refreshStatus(tx, id);

    const delta = receivedValueOf(nums, o.discountAmount.toNumber()) - before;
    // One đợt per giao, with what each dòng received — its hoá đơn GTGT is made from these (hàng tặng included).
    const delivery = await tx.salesOrderDelivery.create({
      data: {
        orderId: id, date: fromDay(input.date)!, amount: delta,
        lines: { create: o.lines.flatMap((l, i) => {
          const quantity = round4(nums[i].receivedQuantity - l.receivedQuantity.toNumber());
          return quantity > 0 ? [{ orderLineId: l.id, quantity }] : [];
        }) },
      },
    });
    const { receipts } = await this.syncPayNow(tx, o, delta, input.date, user, { deliveryId: delivery.id, split });

    // Kế toán: ghi doanh thu + VAT + giá vốn cho đợt giao (nếu sổ cái đã bật)
    if (await this.ledger.isLedgerActive(tx, input.date)) {
      const invLines = o.lines.map((l, i) => ({ ...nums[i], id: l.id, unit: l.unit }));
      const slices = o.lines
        .map((l, i) => ({ index: i, before: l.receivedQuantity.toNumber(), quantity: round4(nums[i].receivedQuantity - l.receivedQuantity.toNumber()) }))
        .filter((s) => s.quantity > 0);
      const calc = sliceCalc({ lines: invLines, discountAmount: o.discountAmount.toNumber() }, slices);
      const taxable = calc.reduce((s, c) => s + c.taxable, 0);
      const vat = calc.reduce((s, c) => s + c.vat, 0);
      if (taxable + vat > 0) {
        await this.ledger.postEntry(tx, {
          date: input.date, source: 'SALES_DELIVERY', refType: 'SalesOrderDelivery', refId: delivery.id, createdById: user.id,
          description: `Doanh thu đơn ${o.code}`,
          lines: [
            { accountCode: '131', debit: taxable + vat, partnerType: 'KHACH_HANG', customerId: o.customerId },
            { accountCode: '511', credit: taxable },
            { accountCode: '3331', credit: vat },
          ],
        });
      }
      if (voucherIds.length) {
        const costLines = await tx.warehouseVoucherLine.findMany({
          where: { voucherId: { in: voucherIds } },
          select: { quantity: true, unitCost: true, product: { select: { type: true, stockAccount: true } } },
        });
        const goods = byStockAccount(costLines.map((l) => ({ product: l.product, value: l.quantity.toNumber() * (l.unitCost?.toNumber() ?? 0) })));
        const cost = goods.reduce((s, g) => s + g.amount, 0);
        if (cost > 0) {
          await this.ledger.postEntry(tx, {
            date: input.date, source: 'SALES_DELIVERY', refType: 'SalesOrderDelivery', refId: delivery.id, createdById: user.id,
            description: `Giá vốn đơn ${o.code}`,
            lines: [
              { accountCode: '632', debit: cost },
              ...goods.map((g) => ({ accountCode: g.accountCode, credit: g.amount })),
            ],
          });
        }
      }
    }

    await this.audit.log(tx, {
      action: 'sales_order.deliver', entityType: 'SalesOrder', entityId: id, entityCode: o.code,
      summary: `Giao hàng đơn ${o.code}: khách nhận ${vnd(delta)} · ${STATUS_LABEL[status]}`
        + (receipts.length ? ` · thu tiền ngay ${receipts.map((r) => r.code).join(', ')}` : ' · ghi công nợ phải thu')
        + (input.note ? ` · ${input.note}` : ''),
      related: [...(await this.inventory.codes(tx, voucherIds)), ...receipts.map((r) => r.code)],
    });
    return { order: await this.order(id, tx), receipts };
  }

  /**
   * "Thu tiền ngay": the customer received more → a phiếu thu for exactly that value of đợt `deliveryId`, đối trừ
   * thẳng vào đơn này. Received less (bỏ chốt giao on a chuyến) → the phiếu thu of the đợt being removed are
   * cancelled; phiếu tự lập before they carried their đợt are cancelled newest first, only whole ones that fit.
   * Returns the new receipts and the ids of the cancelled ones.
   */
  async syncPayNow(
    tx: Tx, o: { id: string; code: string; customerId: string; payNowAccountId: string | null; status: SalesOrderStatus },
    delta: number, date: string, user: AuthUser, link: { deliveryId?: string; removedDeliveryIds?: string[]; split?: PaySplit } = {},
  ) {
    const out = { receipts: [] as ReturnType<typeof cashToApi>[], cancelled: [] as string[] };
    if (!o.payNowAccountId || o.status === 'HUY' || !delta) return out;
    await assertOpenPeriod(tx, date, 'Phiếu thu tiền ngay');
    if (delta > 0) {
      const parts = link.split ? [{ accountId: o.payNowAccountId, amount: delta - link.split.amount }, link.split] : [{ accountId: o.payNowAccountId, amount: delta }];
      for (const p of parts) out.receipts.push(await this.payNowReceipt(tx, o, p, date, user, link.deliveryId));
      return out;
    }
    const removed = link.removedDeliveryIds ?? [];
    const own = removed.length
      ? await tx.cashVoucher.findMany({ where: { isCancelled: false, salesOrderDeliveryId: { in: removed } }, orderBy: { createdAt: 'desc' } })
      : [];
    const legacy = own.length ? [] : await tx.cashVoucher.findMany({
      where: { isCancelled: false, salesOrderId: o.id, salesOrderDeliveryId: null }, orderBy: { createdAt: 'desc' },
    });
    let left = -delta;
    for (const v of [...own, ...legacy]) {
      const amount = v.amount.toNumber();
      if (!own.length && (left <= 0 || amount > left)) continue;
      // Its money leaves the quỹ again — not below zero, as a huỷ by hand (voucher.overdraw goes ahead, noted).
      const account = await tx.cashAccount.findUniqueOrThrow({ where: { id: v.accountId } });
      const overdrawn = await overdraw(tx, account, toDay(v.date)!, amount, user, v.code);
      await tx.cashVoucher.update({ where: { id: v.id }, data: { isCancelled: true, cancelReason: 'Khách bỏ nhận hàng — huỷ phiếu thu tự lập', cancelledAt: new Date() } });
      await this.audit.log(tx, {
        action: 'cash_voucher.cancel', entityType: 'CashVoucher', entityId: v.id, entityCode: v.code,
        summary: `Tự huỷ phiếu thu ${v.code} (${vnd(amount)}): khách bỏ nhận hàng đơn ${o.code}${overdrawn}`, related: [o.code],
      });
      await this.ledger.cancelCashVoucher(tx, v.id, user.id); // đảo bút toán thu tiền ngay
      out.cancelled.push(v.id);
      left -= amount;
    }
    return out;
  }

  /** Một phiếu thu tự lập của "Thu tiền ngay", đối trừ thẳng vào đơn, kèm bút toán. */
  private async payNowReceipt(
    tx: Tx, o: { id: string; code: string; customerId: string }, pay: PaySplit, date: string, user: AuthUser, deliveryId?: string,
  ) {
    const payTo = await tx.cashAccount.findUnique({ where: { id: pay.accountId }, select: { name: true, currency: true } });
    if (payTo?.currency) throw new BadRequestException(`${payTo.name} là quỹ ${payTo.currency}, không thu tiền ngay bằng VND được. Chọn quỹ VND hoặc thu ở Kế toán › Ngoại tệ.`);
    const description = `Thu tiền ngay đơn ${o.code}`;
    const v = await tx.cashVoucher.create({
      data: {
        code: await this.sequences.nextCode('PT', tx), date: fromDay(date)!, kind: 'THU', category: 'Thu tiền khách hàng',
        partnerType: 'KHACH_HANG', customerId: o.customerId, accountId: pay.accountId, amount: pay.amount, settledAmount: pay.amount,
        salesOrderId: o.id, salesOrderDeliveryId: deliveryId ?? null,
        description, createdById: user.id, allocations: { create: [{ ref: o.code, amount: pay.amount }] },
      },
      include: CASH_INCLUDE,
    });
    await this.audit.log(tx, {
      action: 'cash_voucher.create', entityType: 'CashVoucher', entityId: v.id, entityCode: v.code,
      summary: `Tự lập phiếu thu ${v.code}: ${vnd(pay.amount)} · ${description} · ${payTo?.name ?? ''}`, related: [o.code],
    });
    await this.ledger.postCashVoucher(tx, v.id, user.id); // bút toán thu tiền ngay
    return cashToApi(v);
  }

  // ---------- lệnh sản xuất ----------

  /** One lệnh sản xuất (Nháp) per thành phẩm line that has none yet, with the định mức as it is now. */
  createProductionOrders(orderId: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const o = await this.lockedFor(tx, orderId, user);
      const types = await this.productTypes(tx, o.lines.map((l) => l.productId));
      const isTp = (p: string) => types.get(p) === 'THANH_PHAM';
      const lsx = await tx.productionOrder.findMany({ where: { sourceOrderId: orderId } });
      const idx = linesNeedingLsx(this.state(o), lsx, isTp);
      if (!idx.length) throw new BadRequestException('Mọi dòng thành phẩm đã có lệnh sản xuất.');
      const ids: string[] = [];
      for (const i of idx) {
        const l = o.lines[i];
        const bom = await tx.bomLine.findMany({ where: { finishedProductId: l.productId }, select: { componentId: true, quantityPerUnit: true } });
        const steps = await tx.productStep.findMany({ where: { productId: l.productId }, select: { name: true, team: true, days: true, minutes: true, unitPrice: true, sortOrder: true }, orderBy: { sortOrder: 'asc' } });
        const x = await tx.productionOrder.create({
          data: {
            code: await this.sequences.nextCode('LSX', tx), sourceOrderId: orderId, productId: l.productId,
            quantity: round4(l.quantity.toNumber() * l.ratioToBase.toNumber()), status: 'NHAP', createdById: user.id,
            steps: { create: steps },
            bomSnapshot: bom.map((b) => ({ componentId: b.componentId, quantityPerUnit: b.quantityPerUnit.toNumber() })),
          },
        });
        ids.push(x.id);
        await this.logLsx(tx, x, 'production_order.create',
          `Lập lệnh sản xuất ${x.code} từ đơn ${o.code}: ${x.quantity.toNumber()} · định mức ${bom.length} vật tư`, o.code);
      }
      await this.refreshStatus(tx, orderId);
      const created = await tx.productionOrder.findMany({ where: { id: { in: ids } }, include: LSX_INCLUDE, orderBy: { code: 'asc' } });
      return { created: created.map(lsxToApi), order: await this.order(orderId, tx) };
    });
  }

  /** Bắt đầu sản xuất: xuất vật tư theo định mức, mỗi vật tư từ kho ngầm định của nó. */
  startProduction(lsxId: string, user: AuthUser, date?: string) {
    return this.prisma.$transaction(async (tx) => {
      const x = await this.lockedLsx(tx, lsxId);
      if (x.status !== 'NHAP') throw new BadRequestException('Chỉ bắt đầu được lệnh đang ở trạng thái Nháp.');
      const source = await tx.salesOrder.findUniqueOrThrow({ where: { id: x.sourceOrderId }, select: { code: true, orderDate: true } });
      const today = await documentDay(tx, date, 'Bắt đầu sản xuất', [[`ngày đặt đơn ${source.code}`, toDay(source.orderDate)]]);
      const bom = await this.bomOf(tx, x);
      const components = await tx.product.findMany({ where: { id: { in: bom.map((b) => b.componentId) } }, select: { id: true, type: true, defaultWarehouseId: true } });
      const fallback = (await tx.warehouse.findFirst({ orderBy: [{ isActive: 'desc' }, { name: 'asc' }], select: { id: true } }))?.id;
      const byWarehouse = new Map<string, Map<string, number>>();
      for (const b of bom) {
        const p = components.find((c) => c.id === b.componentId);
        if (!p || p.type === 'DICH_VU') continue;
        const wh = p.defaultWarehouseId ?? fallback;
        if (!wh) throw new BadRequestException('Chưa có kho nào để xuất vật tư.');
        const m = byWarehouse.get(wh) ?? new Map<string, number>();
        m.set(b.componentId, round4((m.get(b.componentId) ?? 0) + b.quantityPerUnit * x.quantity.toNumber()));
        byWarehouse.set(wh, m);
      }
      const voucherIds: string[] = [];
      for (const [warehouseId, m] of byWarehouse) {
        voucherIds.push(await this.inventory.post(tx, {
          type: 'XUAT', date: today, warehouseId, productionOrderId: x.id, reason: `Xuất vật tư cho ${x.code}`,
          lines: [...m].map(([productId, quantity]): VoucherLineInput => ({ productId, quantity })),
        }, user));
      }
      await tx.productionOrder.update({ where: { id: x.id }, data: { status: 'DANG_SAN_XUAT', startDate: fromDay(today) } });
      await this.productionAccounting.onStart(tx, { id: x.id, code: x.code, productId: x.productId }, today, user.id); // Nợ 154 / Có 156, 155
      await this.refreshStatus(tx, x.sourceOrderId);
      const codes = await this.inventory.codes(tx, voucherIds);
      await this.logLsx(tx, x, 'production_order.start',
        `Bắt đầu sản xuất ${x.code}${codes.length ? `, xuất vật tư ${codes.join(', ')}` : ' (không có vật tư để xuất)'}`,
        await this.orderCode(tx, x.sourceOrderId), codes);
      return { productionOrder: await this.lsx(x.id, tx), order: await this.order(x.sourceOrderId, tx) };
    });
  }

  /** Nghiệm thu: nhập số thực làm được vào Kho thành phẩm (hàng hỏng làm số này nhỏ hơn số lệnh). */
  completeProduction(lsxId: string, produced: number | undefined, user: AuthUser, date?: string) {
    return this.prisma.$transaction(async (tx) => {
      const x = await this.lockedLsx(tx, lsxId);
      if (x.status !== 'DANG_SAN_XUAT') throw new BadRequestException('Chỉ nghiệm thu được lệnh đang sản xuất.');
      const qty = round4(Math.max(0, produced ?? x.quantity.toNumber()));
      const today = await documentDay(tx, date, 'Nghiệm thu', [['ngày bắt đầu sản xuất', toDay(x.startDate)]]);
      let voucherId: string | null = null;
      if (qty > 0) {
        const target = (await tx.warehouse.findUnique({ where: { id: FINISHED_GOODS_WAREHOUSE } }))?.id
          ?? (await tx.product.findUnique({ where: { id: x.productId } }))?.defaultWarehouseId;
        if (!target) throw new BadRequestException('Chưa có Kho thành phẩm để nhập.');
        // Giá thành = vật tư đã xuất cho lệnh (at the cost they left at) / số làm được — hàng hỏng makes each one dearer.
        const used = await tx.warehouseVoucherLine.findMany({
          where: { voucher: { productionOrderId: x.id, type: 'XUAT', isCancelled: false } },
          select: { delta: true, unitCost: true, product: { select: { avgCost: true } } },
        });
        const material = used.reduce((s, l) => s + l.delta.toNumber() * (l.unitCost ?? l.product.avgCost).toNumber(), 0);
        // Nhân công / sản xuất chung nhập thêm (kế toán) cũng nằm trong giá thành: không có thì số này là 0 và giá thành như cũ.
        const extra = await this.productionAccounting.extraCost(tx, x.id);
        voucherId = await this.inventory.post(tx, {
          type: 'NHAP', date: today, warehouseId: target, productionOrderId: x.id, reason: `Nhập thành phẩm từ xưởng: ${x.code}`,
          lines: [{ productId: x.productId, quantity: qty, unitCost: used.length || extra > 0 ? (material + extra) / qty : undefined }],
        }, user);
      }
      await tx.productionOrder.update({ where: { id: x.id }, data: { status: 'HOAN_TAT', completeDate: fromDay(today), producedQuantity: qty } });
      await this.productionAccounting.onComplete(tx, { id: x.id, code: x.code, productId: x.productId }, qty, today, user.id); // Nợ 155 / Có 154
      await this.refreshStatus(tx, x.sourceOrderId);
      const codes = await this.inventory.codes(tx, voucherId ? [voucherId] : []);
      const ordered = x.quantity.toNumber();
      await this.logLsx(tx, x, 'production_order.complete',
        `Nghiệm thu ${x.code}: làm được ${qty} / ${ordered}${qty < ordered ? ` (hỏng ${round4(ordered - qty)})` : ''}${codes.length ? `, nhập kho ${codes[0]}` : ''}`,
        await this.orderCode(tx, x.sourceOrderId), codes);
      return { productionOrder: await this.lsx(x.id, tx), order: await this.order(x.sourceOrderId, tx) };
    });
  }

  /** Huỷ lệnh (Nháp hoặc Đang sản xuất). Vật tư đã xuất không tự nhập lại — lập phiếu nhập nếu còn dùng được. */
  cancelProduction(lsxId: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const x = await this.lockedLsx(tx, lsxId);
      if (x.status !== 'NHAP' && x.status !== 'DANG_SAN_XUAT') throw new BadRequestException('Lệnh này đã xong hoặc đã huỷ.');
      await tx.productionOrder.update({ where: { id: x.id }, data: { status: 'HUY', cancelReason: reason ?? null } });
      await this.productionAccounting.onCancel(tx, { id: x.id, code: x.code, productId: x.productId }, vnDay(), user.id); // Nợ 632 / Có 154
      await this.refreshStatus(tx, x.sourceOrderId);
      await this.logLsx(tx, x, 'production_order.cancel',
        `Huỷ lệnh sản xuất ${x.code}${x.status === 'DANG_SAN_XUAT' ? ' đang chạy (vật tư đã xuất không tự nhập lại)' : ''}${reason ? `: ${reason}` : ''}`,
        await this.orderCode(tx, x.sourceOrderId));
      return { productionOrder: await this.lsx(x.id, tx), order: await this.order(x.sourceOrderId, tx) };
    });
  }

  // ---------- helpers ----------

  private state(o: { status: SalesOrderStatus; lines: LineRow[] | Prisma.SalesOrderLineGetPayload<object>[]; discountAmount: Prisma.Decimal; closedDate: Date | null }) {
    const lines = (o.lines as LineRow[]).map(saleLine);
    return { status: o.status, lines, receivedValue: receivedValueOf(lines, o.discountAmount.toNumber()), closedDate: o.closedDate };
  }

  /** Status follows giao hàng and sản xuất; stored so lists can filter on it. */
  private async refreshStatus(tx: Tx, orderId: string): Promise<SalesOrderStatus> {
    const o = await tx.salesOrder.findUniqueOrThrow({ where: { id: orderId }, include: { lines: { orderBy: { sortOrder: 'asc' } } } });
    const lsx = await tx.productionOrder.findMany({ where: { sourceOrderId: orderId }, select: { productId: true, status: true } });
    const types = await this.productTypes(tx, o.lines.map((l) => l.productId));
    const status = deriveStatus(this.state(o), lsx as LsxState[], (p) => types.get(p) === 'THANH_PHAM');
    if (status !== o.status) await tx.salesOrder.update({ where: { id: orderId }, data: { status } });
    return status;
  }

  private async orderCode(tx: Tx, id: string): Promise<string> {
    return (await tx.salesOrder.findUniqueOrThrow({ where: { id }, select: { code: true } })).code;
  }

  private async productTypes(tx: Tx, ids: string[]) {
    const rows = await tx.product.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, type: true } });
    return new Map(rows.map((p) => [p.id, p.type]));
  }

  private async bomOf(tx: Tx, x: { productId: string; bomSnapshot: Prisma.JsonValue }) {
    const snap = Array.isArray(x.bomSnapshot) ? (x.bomSnapshot as { componentId: string; quantityPerUnit: number }[]) : [];
    if (snap.length) return snap.map((b) => ({ componentId: b.componentId, quantityPerUnit: Number(b.quantityPerUnit) }));
    const bom = await tx.bomLine.findMany({ where: { finishedProductId: x.productId } });
    return bom.map((b) => ({ componentId: b.componentId, quantityPerUnit: b.quantityPerUnit.toNumber() }));
  }

  /** The báo giá an order is made from: locked, still open, for the same customer. Its lines keep their quoted prices. */
  private async openQuotation(tx: Tx, id: string, customerId: string) {
    await tx.$queryRaw`SELECT "id" FROM "Quotation" WHERE "id" = ${id} FOR UPDATE`;
    const q = await tx.quotation.findUnique({ where: { id }, include: { lines: true } });
    if (!q) throw new BadRequestException('Báo giá không tồn tại');
    if (q.status !== 'MOI') throw new BadRequestException(`Báo giá ${q.code} ${q.status === 'HUY' ? 'đã huỷ' : 'đã lập đơn'} — không lập đơn từ nó được nữa.`);
    if (q.customerId !== customerId) throw new BadRequestException(`Đơn lập từ báo giá ${q.code} phải cùng khách hàng với báo giá.`);
    return q;
  }

  // The order row is locked for the rest of the transaction: two deliveries at once cannot both pass.
  async locked(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${id} FOR UPDATE`;
    const o = await tx.salesOrder.findUnique({ where: { id }, include: ORDER_INCLUDE });
    if (!o) throw new NotFoundException('Không tìm thấy đơn hàng');
    return o;
  }

  /** As `locked`, for a change made by `user`: a seller may only change the orders they see (visibleTo). */
  async lockedFor(tx: Tx, id: string, user: AuthUser) {
    await lockOrderFor(tx, id, user);
    return this.locked(tx, id);
  }

  private async lockedLsx(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "ProductionOrder" WHERE "id" = ${id} FOR UPDATE`;
    const x = await tx.productionOrder.findUnique({ where: { id } });
    if (!x) throw new NotFoundException('Không tìm thấy lệnh sản xuất');
    await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${x.sourceOrderId} FOR UPDATE`;
    return x;
  }

  /**
   * Customer, products, người bán, tài khoản thu tiền ngay must exist. Without order.update_price
   * each line keeps the list price for the customer type (or the price it already had on the order).
   */
  /**
   * Hạn mức công nợ: số dư phải thu + phần chưa giao của các đơn đang mở + đơn này không được vượt hạn mức
   * của khách (0 = không giới hạn). Người có debt.adjust được lưu tiếp bằng overrideCreditLimit; dòng nhật
   * ký ghi lại. Trả về đoạn chú thích cho dòng nhật ký ('' khi không vượt).
   */
  private async checkCredit(tx: Tx, input: SalesOrderInput, user: AuthUser, excludeOrderId?: string): Promise<string> {
    // The khách is locked for the rest of the transaction: two orders saved at once are checked one after the other,
    // so the second sees the first and cannot slip past the hạn mức with it.
    await tx.$queryRaw`SELECT "id" FROM "Customer" WHERE "id" = ${input.customerId} FOR UPDATE`;
    const customer = await tx.customer.findUnique({ where: { id: input.customerId }, select: { creditLimit: true, name: true } });
    const limit = customer?.creditLimit.toNumber() ?? 0;
    if (!customer || limit <= 0) return '';
    const { owed, open } = await this.receivables.exposure(input.customerId, excludeOrderId, tx);
    const thisOrder = orderTotals(lineRows(input.lines).map(rowToSaleLine), input.discountAmount || 0).total;
    const after = owed + open + thisOrder;
    if (after <= limit) return '';
    const detail = `${customer.name}: đang nợ ${vnd(owed)}, đơn đang mở ${vnd(open)}, đơn này ${vnd(thisOrder)} → ${vnd(after)} / hạn mức ${vnd(limit)}`;
    if (!input.overrideCreditLimit) throw new BadRequestException(`Vượt hạn mức công nợ. ${detail}.`);
    if (!user.permissions.includes('debt.adjust')) throw new ForbiddenException('Vượt hạn mức công nợ — chỉ chức vụ có quyền điều chỉnh công nợ mới được lưu tiếp.');
    return ` · vượt hạn mức công nợ (${detail})`;
  }

  private async checkInput(tx: Tx, input: SalesOrderInput, user: AuthUser, existing: PricedLine[], existingDiscount: number) {
    const saleIssue = saleTypeIssue(input);
    if (saleIssue) throw new BadRequestException(saleIssue);
    // Ngoại tệ (as MISA): a dòng priced in nguyên tệ is quy đổi here, at the đơn's tỷ giá — the VND đơn giá is never the
    // form's own; on a VND đơn there is no nguyên tệ.
    const fx = foreignCurrency(input.currency);
    for (const l of input.lines) {
      if (fx && l.unitPriceFx != null) l.unitPrice = Math.round(l.unitPriceFx * (input.exchangeRate ?? 0));
      else delete l.unitPriceFx;
    }
    const { byId } = await checkPartyAndPrices(tx, { ...input, date: input.orderDate }, user, existing, existingDiscount);

    let salesRepId: string | null = null;
    if (input.salesRep) {
      const rep = await tx.user.findUnique({ where: { email: input.salesRep.toLowerCase() } });
      if (!rep) throw new BadRequestException('Người bán không tồn tại');
      salesRepId = rep.id;
    }
    if (input.payNowAccountId && !(await tx.cashAccount.findUnique({ where: { id: input.payNowAccountId } }))) {
      throw new BadRequestException('Tài khoản thu tiền ngay không tồn tại');
    }
    return { salesRepId, isTp: (p: string) => byId.get(p)?.type === 'THANH_PHAM' };
  }
}

/**
 * Customer and products must exist; each line's tỷ lệ quy đổi comes from the mặt hàng's ĐVT, never from the form.
 * Without order.update_price each line keeps the list price for the customer type, or the price it already had (on the
 * order, or on the báo giá it comes from). Without order.discount chiết khấu and hàng tặng stay within the khuyến mãi
 * running on the chứng từ's date, or what the chứng từ already had. Shared with báo giá.
 */
export async function checkPartyAndPrices(
  tx: Tx, input: { customerId: string; date: string; discountAmount: number; lines: SaleLineInput[] }, user: AuthUser,
  existing: PricedLine[], existingDiscount = 0,
) {
  const customer = await tx.customer.findUnique({
    where: { id: input.customerId }, include: { priceList: { select: { isActive: true, items: true } } },
  });
  if (!customer) throw new BadRequestException('Khách hàng không tồn tại');
  // Bảng giá riêng của khách (Pha 1.6) — bảng đã ngừng dùng thì về giá theo loại khách.
  const list: ListPrice[] = customer.priceList?.isActive
    ? customer.priceList.items.map((x) => ({ productId: x.productId, unitName: x.unitName, price: x.price.toNumber() }))
    : [];
  const ids = [...new Set(input.lines.map((l) => l.productId))];
  const products = await tx.product.findMany({ where: { id: { in: ids } }, include: { unitConversions: true } });
  if (products.length !== ids.length) throw new BadRequestException('Có mặt hàng không tồn tại');
  const byId = new Map(products.map((p) => [p.id, p]));

  // ĐVT: the base unit (no unitName) is 1; a conversion unit takes its ratio from the mặt hàng.
  for (const [i, l] of input.lines.entries()) {
    const p = byId.get(l.productId)!;
    if (!l.unitName) l.ratioToBase = 1;
    else {
      const uc = p.unitConversions.find((u) => u.unitName === l.unitName);
      if (!uc) throw new BadRequestException(`Dòng ${i + 1}: ${p.code} không có ĐVT "${l.unitName}".`);
      l.ratioToBase = uc.ratioToBaseUnit.toNumber();
    }
  }

  if (!user.permissions.includes('order.update_price')) {
    for (const [i, l] of input.lines.entries()) {
      const p = byId.get(l.productId)!;
      const source: PriceSource & { id: string } = {
        id: p.id, type: p.type, retailPrice: p.retailPrice.toNumber(), wholesalePrice: p.wholesalePrice.toNumber(), dropshipPrice: p.dropshipPrice.toNumber(),
        unitConversions: p.unitConversions.map((u) => ({
          unitName: u.unitName, ratioToBaseUnit: u.ratioToBaseUnit.toNumber(), price: u.price.toNumber(),
          wholesalePrice: u.wholesalePrice?.toNumber() ?? null, dropshipPrice: u.dropshipPrice?.toNumber() ?? null,
        })),
      };
      const listed = priceFor(source, customer.type, l.unitName, list);
      const kept = existing.some((e) => e.productId === l.productId && (e.unitName ?? '') === (l.unitName ?? '') && e.unitPrice.toNumber() === l.unitPrice);
      if (l.unitPrice !== listed && !kept) throw new ForbiddenException(`Dòng ${i + 1}: chức vụ của bạn chưa có quyền sửa đơn giá trên đơn.`);
    }
  }

  if (!user.permissions.includes('order.discount')) await checkDiscounts(tx, input, customer, byId, existing, existingDiscount);
  if (!user.permissions.includes('order.below_min_price')) checkMinPrices(input, byId, existing, existingDiscount);
  return { customer, byId };
}

/**
 * Giá sàn of a role without order.below_min_price: no dòng below its mặt hàng's giá bán tối thiểu (see belowMinPrice),
 * unless the chứng từ already sold that mặt hàng, in that ĐVT, at that price or lower (approved earlier).
 */
function checkMinPrices(
  input: { discountAmount: number; lines: SaleLineInput[] }, byId: Map<string, { code: string; minPrice: Prisma.Decimal }>,
  existing: PricedLine[], existingDiscount: number,
) {
  const rows = lineRows(input.lines);
  const below = belowMinPrice(
    rows.map((r) => ({ ...rowToSaleLine(r), isGift: r.isGift })), input.discountAmount || 0, (id) => byId.get(id)?.minPrice.toNumber() ?? 0,
  );
  if (!below.length) return;
  const had = existing.map((e) => ({
    productId: e.productId, quantity: e.quantity.toNumber(), unitPrice: e.unitPrice.toNumber(), discountAmount: e.discountAmount.toNumber(),
    vatRate: 0, receivedQuantity: 0, ratioToBase: e.ratioToBase.toNumber(),
  }));
  const hadNet = orderTotals(had, existingDiscount).lines.map((c, i) => (had[i].quantity > 0 ? Math.round(c.taxable / had[i].quantity) : Infinity));
  for (const b of below) {
    const r = rows[b.index];
    const kept = existing.some((e, i) => !e.isGift && e.productId === r.productId && (e.unitName ?? null) === r.unitName && hadNet[i] <= b.net);
    if (kept) continue;
    throw new ForbiddenException(
      `Dòng ${b.index + 1}: ${byId.get(r.productId)?.code ?? ''} bán ${vnd(b.net)} (sau chiết khấu, chưa thuế) thấp hơn giá bán tối thiểu ${vnd(b.floor)} — cần quyền "Bán dưới giá tối thiểu".`,
    );
  }
}

const NEEDS_DISCOUNT = 'cần quyền "Chiết khấu ngoài khuyến mãi"';

/**
 * Chiết khấu dòng, hàng tặng and chiết khấu cả đơn of a role without order.discount: no more than the best khuyến mãi
 * running on the date allows (the same rules the form applies), or than the chứng từ already had (approved earlier).
 */
async function checkDiscounts(
  tx: Tx, input: { date: string; discountAmount: number; lines: SaleLineInput[] },
  customer: { type: CustomerType; priceListId: string | null },
  byId: Map<string, { id: string; code: string; categoryId: string | null }>, existing: PricedLine[], existingDiscount: number,
) {
  const promos = forCustomer((await tx.promotion.findMany({ where: activeWhere(fromDay(input.date)!) })).map(toRule), customer);
  const rows = lineRows(input.lines);
  const keptDiscount = (productId: string, unitName: string | null) =>
    Math.max(0, ...existing.filter((e) => !e.isGift && e.productId === productId && (e.unitName ?? null) === unitName).map((e) => e.discountAmount.toNumber()));

  let net = 0;
  for (const [i, r] of rows.entries()) {
    if (r.isGift) continue;
    const allowed = Math.max(
      lineDiscountFor(promos, byId.get(r.productId), { quantity: r.quantity, unitPrice: r.unitPrice, ratio: r.ratioToBase }),
      keptDiscount(r.productId, r.unitName),
    );
    if (r.discountAmount > allowed) {
      throw new ForbiddenException(`Dòng ${i + 1}: chiết khấu ${vnd(r.discountAmount)} vượt mức khuyến mãi cho phép (${vnd(allowed)}) — ${NEEDS_DISCOUNT}.`);
    }
    net += Math.round(r.quantity * r.unitPrice) - r.discountAmount;
  }

  // Hàng tặng (ĐVT chính) per mặt hàng tặng: what TANG_HANG gives for the goods bought, or what the chứng từ already had.
  const bought = rows.filter((r) => !r.isGift).map((r) => ({ productId: r.productId, baseQuantity: r.quantity * r.ratioToBase }));
  const gifts = giftsFor(promos, bought, (id) => byId.get(id));
  const given = new Map<string, number>();
  for (const r of rows.filter((x) => x.isGift)) given.set(r.productId, round4((given.get(r.productId) ?? 0) + r.quantity * r.ratioToBase));
  for (const [productId, qty] of given) {
    const had = existing.filter((e) => e.isGift && e.productId === productId).reduce((s, e) => s + e.quantity.toNumber() * e.ratioToBase.toNumber(), 0);
    const allowed = Math.max(gifts.get(productId) ?? 0, round4(had));
    if (qty > allowed) {
      throw new ForbiddenException(`Hàng tặng ${byId.get(productId)?.code ?? productId}: ${qty} vượt số khuyến mãi cho phép (${allowed}) — ${NEEDS_DISCOUNT}.`);
    }
  }

  const allowedOrder = Math.max(orderDiscountFor(promos, net), existingDiscount);
  if ((input.discountAmount || 0) > allowedOrder) {
    throw new ForbiddenException(`Chiết khấu cả đơn ${vnd(input.discountAmount)} vượt mức khuyến mãi cho phép (${vnd(allowedOrder)}) — ${NEEDS_DISCOUNT}.`);
  }
}

function headerFields(input: SalesOrderInput) {
  return {
    customerId: input.customerId, recipientName: input.recipientName ?? null, recipientPhone: input.recipientPhone ?? null,
    deliveryAddress: input.deliveryAddress ?? null, description: input.description ?? null, source: input.source ?? null,
    saleType: input.saleType ?? 'TRONG_NUOC', currency: foreignCurrency(input.currency),
    exchangeRate: foreignCurrency(input.currency) ? input.exchangeRate ?? null : null,
    orderDate: fromDay(input.orderDate)!, neededByDate: fromDay(input.neededByDate), discountAmount: input.discountAmount || 0,
    payNowAccountId: input.payNowAccountId ?? null, promotionId: input.promotionId ?? null, contractId: input.contractId ?? null,
  };
}

/**
 * Lines as stored: the chiết khấu dòng is kept as an amount (from the rate when only a rate is given).
 * Hàng tặng always carries a 100% chiết khấu, whatever the form sent.
 */
export function lineRows(lines: SaleLineInput[]) {
  return lines.map((l, i) => {
    const gift = !!l.isGift;
    const base: SaleLine = {
      productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, discountRate: gift ? 100 : l.discountRate ?? null,
      discountAmount: gift ? null : l.discountAmount ?? null, vatRate: l.vatRate ?? 0, receivedQuantity: 0, ratioToBase: l.ratioToBase ?? 1,
    };
    return {
      id: l.id ?? randomUUID(), productId: l.productId, unit: l.unit, unitName: l.unitName ?? null, ratioToBase: base.ratioToBase,
      quantity: l.quantity, unitPrice: l.unitPrice, unitPriceFx: l.unitPriceFx ?? null, discountRate: base.discountRate, discountAmount: lineDiscount(base),
      vatRate: base.vatRate, warehouseId: l.warehouseId ?? null, length: l.length ?? null, width: l.width ?? null, note: l.note ?? null,
      receivedQuantity: 0, sortOrder: i, promotionId: l.promotionId ?? null, isGift: !!l.isGift,
    };
  });
}

export function rowToSaleLine(r: ReturnType<typeof lineRows>[number]): SaleLine {
  return {
    productId: r.productId, quantity: r.quantity, unitPrice: r.unitPrice, discountRate: r.discountRate, discountAmount: r.discountAmount,
    vatRate: r.vatRate, receivedQuantity: 0, ratioToBase: r.ratioToBase,
  };
}
