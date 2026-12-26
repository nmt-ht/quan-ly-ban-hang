// Tính giá xuất kho mỗi tháng một lần (as MISA): bình quân cuối kỳ, hoặc nhập trước xuất trước (fifo.rules.ts). Trong tháng, mỗi phiếu kho lấy giá bình quân tức thời lúc lưu (giá tạm tính). Cuối tháng tính
// lại: phiếu xuất của tháng lấy giá theo cách đã chọn, chênh lệch so với giá tạm tính ghi một bút toán điều chỉnh vào ngày cuối tháng.
// Tính lại được bao nhiêu lần cũng được (lần sau thay lần trước), huỷ thì phiếu kho và sổ cái về như trước khi tính.
import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { CostingMethod, Prisma } from '@prisma/client';
import { IsEnum, Matches } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CostLine, CostOrder, CostResult, CostingEntry, costedAllocation, monthRange, periodCosts } from './costing.rules.js';
import { STOCK_ACCOUNTS, StockProduct, stockAccountOf } from '../../common/stock-account.js';
import { Layer, fifoCosts } from './fifo.rules.js';
import { LedgerService } from './ledger.service.js';
import { splitByShare } from '../inventory/assembly.rules.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
const dmy = (d: string) => d.split('-').reverse().join('/');
const my = (month: string) => month.split('-').reverse().join('/');
const METHOD_TEXT: Record<CostingMethod, string> = { TUC_THOI: 'bình quân tức thời', CUOI_KY: 'bình quân cuối kỳ', NHAP_TRUOC: 'nhập trước xuất trước' };
/** Giá trị một dòng như Sổ chi tiết vật tư tính: làm tròn từng dòng. */
const lineValue = (quantity: number, cost: number) => Math.sign(quantity) * Math.round(Math.abs(quantity) * cost);
const UNCOSTED = 'Có phiếu kho chưa chốt giá vốn (lập từ bản cũ)';

class CostingMonthDto {
  @Matches(MONTH, { message: 'Tháng phải có dạng YYYY-MM' }) month!: string;
}
class CostingMethodDto {
  @IsEnum(CostingMethod) method!: CostingMethod;
}

/** Kết quả một mặt hàng, lưu trong CostingRun.details. */
export interface CostingRow {
  productId: string; code: string; name: string; unit: string; account: string;
  openingQuantity: number; openingValue: number;
  inQuantity: number; inValue: number;
  /** null = không tính được giá, giữ giá tạm tính; lý do ở `reason`. */
  average: number | null;
  reason: string | null;
  outQuantity: number;
  /** Giá trị xuất theo giá tạm tính và theo giá bình quân tháng. */
  outBefore: number; outValue: number;
  closingQuantity: number; closingValue: number;
}
interface Details {
  rows: CostingRow[]; averages: { productId: string; before: number; after: number }[];
  /** Cách tính của lần này; lần tính cũ không ghi là bình quân cuối kỳ. */
  method?: CostingMethod;
  /** Nhập trước xuất trước: các lần nhập còn tồn cuối tháng, tháng sau tính tiếp từ đây. */
  layers?: Record<string, Layer[]>;
}

type MonthStatus = 'TRONG' | 'CHUA_TINH' | 'DA_TINH' | 'CAN_TINH_LAI';

const VOUCHER_INCLUDE = {
  lines: { include: { product: { select: { type: true, stockAccount: true } } } },
  salesReturn: { select: { id: true } },
  assembly: { select: { id: true, kind: true, lines: { select: { productId: true, share: true } } } },
} as const satisfies Prisma.WarehouseVoucherInclude;
type Voucher = Prisma.WarehouseVoucherGetPayload<{ include: typeof VOUCHER_INCLUDE }>;
type Line = Voucher['lines'][number];

@Injectable()
export class CostingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  // ---------- tổng quan ----------

  async method(db: Db = this.prisma): Promise<CostingMethod> {
    return (await db.companyInfo.findUnique({ where: { id: 1 }, select: { costingMethod: true } }))?.costingMethod ?? 'TUC_THOI';
  }

  async setMethod(method: CostingMethod) {
    await this.prisma.$transaction(async (tx) => {
      await tx.companyInfo.update({ where: { id: 1 }, data: { costingMethod: method } });
      await this.audit.log(tx, {
        action: 'accounting.costing_method', entityType: 'CompanyInfo', entityId: '1',
        summary: `Cách tính giá xuất kho: ${METHOD_TEXT[method]}${method === 'TUC_THOI' ? '' : ' (tính mỗi tháng)'}`,
      });
    });
    return { method };
  }

  async overview(year: number) {
    const now = vnDay().slice(0, 7);
    const [method, runs, active] = await Promise.all([
      this.method(),
      this.prisma.costingRun.findMany({ where: { reversedAt: null }, orderBy: { month: 'asc' }, select: { id: true, month: true, createdAt: true, createdByName: true, cogsDelta: true } }),
      this.prisma.$queryRaw<{ month: string }[]>`
        SELECT DISTINCT to_char("date", 'YYYY-MM') AS month FROM "WarehouseVoucher"
        WHERE NOT "isCancelled" AND "type" <> 'CHUYEN' AND "date" >= ${fromDay(`${year}-01-01`)!} AND "date" < ${fromDay(`${year + 1}-01-01`)!}`,
    ]);
    const moved = new Set(active.map((a) => a.month));
    const latest = runs.at(-1)?.month;
    const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`).filter((m) => m <= now);
    return {
      year, method,
      months: await Promise.all(months.map(async (month) => {
        const run = runs.find((r) => r.month === month);
        const stale = run ? await this.isStale(run) : false;
        const status: MonthStatus = run ? (stale ? 'CAN_TINH_LAI' : 'DA_TINH') : moved.has(month) ? 'CHUA_TINH' : 'TRONG';
        return {
          month, status, blocker: (await this.blocker(this.prisma, month)) ?? (method === 'NHAP_TRUOC' ? await this.gap(this.prisma, month) : null),
          run: run ? { id: run.id, createdAt: run.createdAt, createdByName: run.createdByName, cogsDelta: run.cogsDelta.toNumber(), canUndo: month === latest } : null,
        };
      })),
    };
  }

  /** Các tháng của năm đến hết `date` còn phải tính giá trước khi kết chuyển (chỉ khi giá xuất kho tính mỗi tháng). */
  async pendingMonths(date: string): Promise<string[]> {
    const o = await this.overview(Number(date.slice(0, 4)));
    if (o.method === 'TUC_THOI') return [];
    return o.months.filter((m) => m.month <= date.slice(0, 7) && (m.status === 'CHUA_TINH' || m.status === 'CAN_TINH_LAI')).map((m) => m.month);
  }

  /** Có chứng từ đến hết tháng đó được lập hoặc huỷ sau lần tính, hoặc một tháng trước đó đã tính lại. */
  private async isStale(run: { month: string; createdAt: Date }): Promise<boolean> {
    const end = fromDay(monthRange(run.month).next)!;
    const after = { gt: run.createdAt };
    const [allocation, voucher, bill, production, earlier] = await Promise.all([
      this.prisma.costAllocation.findFirst({ where: { month: { lte: run.month }, OR: [{ createdAt: after }, { reversedAt: after }] }, select: { id: true } }),
      this.prisma.warehouseVoucher.findFirst({ where: { type: { not: 'CHUYEN' }, date: { lt: end }, OR: [{ createdAt: after }, { cancelledAt: after }] }, select: { id: true } }),
      this.prisma.purchaseBill.findFirst({ where: { date: { lt: end }, allocations: { some: {} }, OR: [{ createdAt: after }, { cancelledAt: after }] }, select: { id: true } }),
      this.prisma.journalEntry.findFirst({ where: { refType: 'ProductionOrder', date: { lt: end }, createdAt: after }, select: { id: true } }),
      this.prisma.costingRun.findFirst({ where: { month: { lt: run.month }, OR: [{ createdAt: after }, { reversedAt: after }] }, select: { id: true } }),
    ]);
    return !!(allocation || voucher || bill || production || earlier);
  }

  /** Lý do không tính (hay huỷ) được giá của tháng; null = được. */
  private async blocker(db: Db, month: string): Promise<string | null> {
    const { from } = monthRange(month);
    if (from > vnDay()) return `Tháng ${my(month)} chưa tới.`;
    const [info, closing] = await Promise.all([
      db.companyInfo.findUnique({ where: { id: 1 }, select: { lockDate: true } }),
      db.periodClosing.findFirst({ where: { reversedAt: null, date: { gte: fromDay(from)! } }, orderBy: { date: 'desc' }, select: { date: true } }),
    ]);
    const lock = toDay(info?.lockDate ?? null);
    if (lock && lock >= from) return `Tháng ${my(month)} đã khoá sổ (đến ${dmy(lock)}).`;
    if (closing) return `Đã kết chuyển lãi lỗ đến ngày ${dmy(toDay(closing.date)!)}. Huỷ kết chuyển trước, tính giá xong thì kết chuyển lại.`;
    return null;
  }

  /** Nhập trước xuất trước đi tiếp từ hàng tồn của lần tính liền trước: tháng ở giữa có phiếu kho thì phải tính trước. */
  private async gap(db: Db, month: string): Promise<string | null> {
    const previous = await db.costingRun.findFirst({ where: { reversedAt: null, month: { lt: month } }, orderBy: { month: 'desc' }, select: { month: true } });
    if (!previous) return null;
    const missed = await db.warehouseVoucher.findFirst({
      where: { isCancelled: false, type: { not: 'CHUYEN' }, date: { gte: fromDay(monthRange(previous.month).next)!, lt: fromDay(monthRange(month).from)! } }, orderBy: { date: 'asc' }, select: { date: true },
    });
    return missed ? `Tính giá tháng ${my(toDay(missed.date)!.slice(0, 7))} trước: nhập trước xuất trước phải tính lần lượt từng tháng.` : null;
  }

  // ---------- tính ----------

  /** Đọc mọi chứng từ của tháng, tính giá xuất kho và phần chênh lệch phải ghi sổ. Không ghi gì. */
  private async compute(db: Db, month: string) {
    const { from, next } = monthRange(month);
    const start = fromDay(from)!, end = fromDay(next)!;
    const [vouchers, openRows, allocations, products, info, method, previous] = await Promise.all([
      db.warehouseVoucher.findMany({ where: { isCancelled: false, type: { not: 'CHUYEN' }, date: { gte: start, lt: end } }, include: VOUCHER_INCLUDE, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] }),
      db.$queryRaw<{ productId: string; q: number; v: number; missing: number }[]>`
        SELECT m."productId", SUM(m.q)::float8 AS q, SUM(m.v)::float8 AS v, COUNT(*) FILTER (WHERE m.missing)::int AS missing FROM (
          SELECT l."productId", x.q, ROUND(x.q * COALESCE(l."unitCost", 0)) AS v, l."unitCost" IS NULL AND l."delta" <> 0 AS missing
          FROM "WarehouseVoucherLine" l JOIN "WarehouseVoucher" w ON w."id" = l."voucherId"
          CROSS JOIN LATERAL (SELECT CASE WHEN w."type" = 'XUAT' THEN -l."delta" ELSE l."delta" END AS q) x
          WHERE NOT w."isCancelled" AND w."type" <> 'CHUYEN' AND w."date" < ${start}
          UNION ALL
          SELECT a."productId", 0, COALESCE(a."costedValue", CASE WHEN b."isCancelled" THEN a."undoneToCogs" ELSE a."toStock" END), FALSE
          FROM "PurchaseCostAllocation" a JOIN "PurchaseBill" b ON b."id" = a."billId" WHERE b."date" < ${start}
        ) m GROUP BY m."productId"`,
      db.purchaseCostAllocation.findMany({ where: { bill: { date: { gte: start, lt: end } } }, include: { bill: { select: { id: true, isCancelled: true, purchaseOrderId: true } } } }),
      db.product.findMany({ where: { type: { not: 'DICH_VU' } }, select: { id: true, code: true, name: true, baseUnit: true, type: true, stockAccount: true, avgCost: true } }),
      db.companyInfo.findUnique({ where: { id: 1 }, select: { ledgerStartDate: true } }),
      this.method(db),
      db.costingRun.findFirst({ where: { reversedAt: null, month: { lt: month } }, orderBy: { month: 'desc' }, select: { details: true } }),
    ]);
    const product = new Map(products.map((p) => [p.id, p]));
    const openings = new Map(openRows.map((o) => [o.productId, { quantity: r4(o.q), value: o.v }]));
    const blocked = new Map<string, string>(openRows.filter((o) => o.missing > 0).map((o) => [o.productId, UNCOSTED]));

    // ---- từng dòng phiếu kho: có giá riêng, suy từ sản xuất, hay đi theo giá bình quân
    const oldCost = (l: Line) => (l.provisionalCost ?? l.unitCost)?.toNumber() ?? 0;
    const lines: CostLine[] = [];
    for (const v of vouchers) {
      const backIn = v.type === 'NHAP' && (v.salesOrderId || v.deliveryTripId) ? await this.priorIssueCost(db, v, start) : null;
      for (const l of v.lines) {
        const quantity = l.delta.toNumber() * (v.type === 'XUAT' ? -1 : 1);
        if (!quantity || l.product.type === 'DICH_VU') continue;
        if (l.unitCost === null) blocked.set(l.productId, UNCOSTED);
        const base = { id: l.id, productId: l.productId, quantity, cost: oldCost(l), day: toDay(v.date)!, purchaseId: v.purchaseOrderId ?? undefined };
        if (v.type === 'XUAT') lines.push({ ...base, mode: v.purchaseOrderId ? 'FIXED' : 'FLOAT' });
        else if (v.type === 'KIEM_KE') lines.push({ ...base, mode: 'FLOAT' });
        else if (v.assembly) lines.push({ ...base, mode: 'PRODUCED', orderId: v.assembly.id, share: v.assembly.lines.find((x) => x.productId === l.productId)?.share?.toNumber() });
        else if (v.productionOrderId) lines.push({ ...base, mode: 'PRODUCED', orderId: v.productionOrderId });
        else if (backIn) lines.push(backIn.has(l.productId) ? { ...base, mode: 'FIXED', fixedCost: backIn.get(l.productId) } : { ...base, mode: 'FLOAT', issueIds: await this.issuesOf(db, v, vouchers, l.productId) });
        else lines.push({ ...base, mode: v.purchaseOrderId || l.unitPrice.toNumber() > 0 ? 'FIXED' : 'FLOAT' });
      }
    }

    // ---- lệnh sản xuất có vật tư xuất, nghiệm thu hoặc huỷ trong tháng
    const productionEntries = await db.journalEntry.findMany({
      where: { refType: 'ProductionOrder', isReversal: false, date: { gte: start, lt: end } }, select: { refId: true },
    });
    const orderIds = [...new Set([...vouchers.flatMap((v) => (v.productionOrderId ? [v.productionOrderId] : [])), ...productionEntries.map((e) => e.refId!)])];
    const [lsx, materials, orderLedger] = await Promise.all([
      db.productionOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, status: true, productId: true, completeDate: true, producedQuantity: true, costs: { where: { toCogs: false }, select: { amount: true } } } }),
      db.warehouseVoucherLine.findMany({
        where: { voucher: { productionOrderId: { in: orderIds }, type: 'XUAT', isCancelled: false } },
        select: { id: true, delta: true, unitCost: true, product: { select: { type: true, stockAccount: true, avgCost: true } }, voucher: { select: { productionOrderId: true, date: true } } },
      }),
      db.journalEntry.findMany({ where: { refType: 'ProductionOrder', refId: { in: orderIds } }, select: { refId: true, date: true, isReversal: true, lines: { select: { accountCode: true, debit: true, credit: true } } } }),
    ]);
    const inMonth = (d: Date) => d >= start && d < end;
    const orders = new Map<string, CostOrder>();
    for (const o of lsx) {
      const mine = materials.filter((m) => m.voucher.productionOrderId === o.id);
      const earlier = mine.filter((m) => !inMonth(m.voucher.date)).reduce((s, m) => s + m.delta.toNumber() * (m.unitCost ?? m.product.avgCost).toNumber(), 0);
      const extra = Math.round(o.costs.reduce((s, c) => s + c.amount.toNumber(), 0));
      // Lệnh không có vật tư lẫn chi phí thì thành phẩm vào kho theo giá bình quân (như lúc nghiệm thu).
      if (!mine.length && !extra) for (const l of lines) if (l.orderId === o.id) l.mode = 'FLOAT';
      orders.set(o.id, { otherCost: earlier + extra, materialIds: mine.filter((m) => inMonth(m.voucher.date)).map((m) => m.id) });
    }

    // Lắp ráp, tháo dỡ: phiếu xuất và phiếu nhập cùng ngày nên cùng tháng.
    for (const v of vouchers) if (v.assembly && v.type === 'XUAT') orders.set(v.assembly.id, { otherCost: 0, materialIds: v.lines.map((l) => l.id) });

    // ---- chi phí mua hàng của các hoá đơn trong tháng
    const poIds = [...new Set(allocations.flatMap((a) => (a.bill.purchaseOrderId ? [a.bill.purchaseOrderId] : [])))];
    const receipts = poIds.length ? await db.warehouseVoucherLine.findMany({
      where: { voucher: { purchaseOrderId: { in: poIds }, type: 'NHAP', isCancelled: false } }, select: { productId: true, delta: true, voucher: { select: { purchaseOrderId: true, date: true } } },
    }) : [];
    const costed = allocations.map((a) => {
      const got = receipts.filter((r) => r.productId === a.productId && r.voucher.purchaseOrderId === a.bill.purchaseOrderId);
      const sum = (rows: typeof got) => rows.reduce((s, r) => s + r.delta.toNumber(), 0);
      const stocked = (a.bill.isCancelled ? a.undoneToCogs : a.toStock).toNumber();
      return {
        id: a.id, productId: a.productId, billId: a.bill.id, po: a.bill.purchaseOrderId ?? undefined, stocked, current: (a.costedValue?.toNumber() ?? stocked),
        value: costedAllocation({ amount: a.amount.toNumber(), stocked, receivedBefore: sum(got.filter((r) => r.voucher.date < start)), receivedTotal: sum(got), cancelled: a.bill.isCancelled }),
      };
    });

    const kept = new Map(Object.entries((previous?.details as unknown as Details | undefined)?.layers ?? {}));
    const run = (): CostResult & { layers?: Map<string, Layer[]> } => {
      try {
        const input = { openings, lines, extras: costed.map((a) => ({ productId: a.productId, value: a.value, po: a.po })), orders, blocked };
        return method === 'NHAP_TRUOC' ? fifoCosts({ ...input, layers: kept }) : periodCosts(input);
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
    };
    const result = run();
    // Mặt hàng không tính được giá thì chi phí mua hàng của nó giữ như lúc ghi hoá đơn.
    for (const a of costed) if (!result.averages.has(a.productId)) a.value = a.stocked;

    const entry = await this.adjustments(db, { vouchers, oldCost, result, costed, lsx, materials, orderLedger, inMonth, start, end, accountOfProduct: (id) => stockAccountOf(product.get(id) ?? { type: '' }), ledgerStart: toDay(info?.ledgerStartDate ?? null) });

    // ---- bảng kết quả từng mặt hàng
    const rows: CostingRow[] = [];
    for (const id of new Set([...lines.map((l) => l.productId), ...costed.map((a) => a.productId)])) {
      const p = product.get(id);
      if (!p) continue;
      const mine = lines.filter((l) => l.productId === id);
      const ins = mine.filter((l) => l.quantity > 0), outs = mine.filter((l) => l.quantity < 0);
      const value = (ls: CostLine[], cost: (l: CostLine) => number) => ls.reduce((s, l) => s + lineValue(l.quantity, cost(l)), 0);
      const fresh = (l: CostLine) => result.costs.get(l.id)!;
      const open = openings.get(id) ?? { quantity: 0, value: 0 };
      const inValue = value(ins, fresh) + costed.filter((a) => a.productId === id).reduce((s, a) => s + a.value, 0);
      const quantity = (ls: CostLine[]) => r4(Math.abs(ls.reduce((s, l) => s + l.quantity, 0)));
      const closing = result.averages.get(id) ?? null;
      const outQuantity = quantity(outs), outValue = 0 - value(outs, fresh);
      rows.push({
        productId: id, code: p.code, name: p.name, unit: p.baseUnit, account: stockAccountOf(p),
        openingQuantity: open.quantity, openingValue: open.value, inQuantity: quantity(ins), inValue,
        average: closing !== null && method === 'NHAP_TRUOC' && outQuantity > 0 ? r4(outValue / outQuantity) : closing, reason: result.skipped.get(id) ?? null,
        outQuantity, outBefore: 0 - value(outs, (l) => l.cost), outValue,
        closingQuantity: r4(open.quantity + quantity(ins) - quantity(outs)), closingValue: open.value + inValue + value(outs, fresh),
      });
    }
    rows.sort((a, b) => a.account.localeCompare(b.account) || a.code.localeCompare(b.code));
    // Mặt hàng không có phiếu trong tháng giữ nguyên các lần nhập còn tồn của tháng trước.
    const layers = result.layers ? Object.fromEntries([...new Map([...kept, ...result.layers])].filter(([id, l]) => l.length && !result.skipped.has(id))) : undefined;
    return { method, vouchers, lines, result, costed, entry, rows, product, layers };
  }

  /** Các dòng xuất trong tháng của chứng từ mà khách trả hàng về. */
  private async issuesOf(db: Db, back: Voucher, vouchers: Voucher[], productId: string): Promise<string[]> {
    const trips = back.deliveryTripId ? [back.deliveryTripId] : (await db.deliveryTripOrder.findMany({ where: { orderId: back.salesOrderId! }, select: { tripId: true } })).map((t) => t.tripId);
    return vouchers.filter((v) => v.type === 'XUAT' && ((back.salesOrderId && v.salesOrderId === back.salesOrderId) || (v.deliveryTripId && trips.includes(v.deliveryTripId))))
      .flatMap((v) => v.lines).filter((l) => l.productId === productId).map((l) => l.id);
  }

  /** Khách trả hàng đã xuất từ các tháng trước: nhập lại theo giá đã xuất khi đó. Hàng xuất trong chính tháng này thì theo giá bình quân tháng. */
  private async priorIssueCost(db: Db, v: Voucher, start: Date): Promise<Map<string, number>> {
    let where: Prisma.WarehouseVoucherWhereInput = { deliveryTripId: v.deliveryTripId };
    if (!v.deliveryTripId) {
      const trips = (await db.deliveryTripOrder.findMany({ where: { orderId: v.salesOrderId! }, select: { tripId: true } })).map((t) => t.tripId);
      where = { OR: [{ salesOrderId: v.salesOrderId }, ...(trips.length ? [{ deliveryTripId: { in: trips } }] : [])] };
    }
    const issued = await db.warehouseVoucherLine.findMany({
      where: { unitCost: { not: null }, productId: { in: v.lines.map((l) => l.productId) }, voucher: { ...where, type: 'XUAT', isCancelled: false, date: { lt: start } } },
      select: { productId: true, delta: true, unitCost: true },
    });
    const sum = new Map<string, { q: number; v: number }>();
    for (const l of issued) {
      const s = sum.get(l.productId) ?? { q: 0, v: 0 };
      sum.set(l.productId, { q: s.q + l.delta.toNumber(), v: s.v + l.delta.toNumber() * l.unitCost!.toNumber() });
    }
    return new Map([...sum].filter(([, s]) => s.q > 0).map(([id, s]) => [id, r4(s.v / s.q)]));
  }

  /**
   * Chênh lệch giữa giá mới và giá đã ghi sổ của các chứng từ ĐÃ có bút toán giá vốn; phiếu không ghi sổ (phiếu kho lập tay…) thì không điều
   * chỉnh. Chênh lệch của hàng bán, hàng trả lại và kiểm kê vào 632; vật tư sản xuất vào 154 rồi theo thành phẩm.
   */
  private async adjustments(db: Db, c: {
    vouchers: Voucher[]; oldCost: (l: Line) => number; result: CostResult;
    costed: { productId: string; billId: string; stocked: number; value: number }[];
    lsx: { id: string; status: string; productId: string; completeDate: Date | null; producedQuantity: Prisma.Decimal | null; costs: { amount: Prisma.Decimal }[] }[];
    materials: { id: string; delta: Prisma.Decimal; unitCost: Prisma.Decimal | null; product: StockProduct & { avgCost: Prisma.Decimal }; voucher: { productionOrderId: string | null; date: Date } }[];
    orderLedger: { refId: string | null; date: Date; isReversal: boolean; lines: { accountCode: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[] }[];
    inMonth: (d: Date) => boolean; start: Date; end: Date; accountOfProduct: (id: string) => string; ledgerStart: string | null;
  }): Promise<CostingEntry> {
    const entry = new CostingEntry();
    const active = (d: Date) => !!c.ledgerStart && toDay(d)! >= c.ledgerStart;
    const orderIds = [...new Set(c.vouchers.flatMap((v) => (v.type === 'XUAT' && v.salesOrderId ? [v.salesOrderId] : [])))];
    const deliveries = orderIds.length ? await db.salesOrderDelivery.findMany({ where: { orderId: { in: orderIds }, date: { gte: c.start, lt: c.end } }, select: { id: true, orderId: true, date: true } }) : [];
    const refs = [
      ...deliveries.map((d) => ['SalesOrderDelivery', d.id]), ...c.vouchers.flatMap((v) => (v.salesReturn ? [['SalesReturn', v.salesReturn.id]] : [])),
      ...c.vouchers.filter((v) => v.type === 'KIEM_KE').map((v) => ['WarehouseVoucher', v.id]),
      ...c.vouchers.flatMap((v) => (v.type === 'XUAT' && v.assembly ? [['Assembly', v.assembly.id]] : [])), ...c.costed.map((a) => ['PurchaseBill', a.billId]),
    ];
    const found = refs.length ? await db.journalEntry.findMany({
      where: { isReversal: false, refType: { in: [...new Set(refs.map((r) => r[0]))] }, refId: { in: refs.map((r) => r[1]) } }, select: { refType: true, refId: true },
    }) : [];
    const has = new Set(found.map((e) => `${e.refType}:${e.refId}`));
    const deliveredOn = new Set(deliveries.filter((d) => has.has(`SalesOrderDelivery:${d.id}`)).map((d) => `${d.orderId}|${toDay(d.date)}`));
    const materialPosted = new Set(c.orderLedger.filter((e) => !e.isReversal && e.lines.some((l) => (STOCK_ACCOUNTS as readonly string[]).includes(l.accountCode) && l.credit.toNumber() > 0)).map((e) => e.refId));

    /** Chênh lệch của một nhóm dòng theo TK kho, làm tròn như lúc ghi sổ. */
    const change = (lines: Line[]) => STOCK_ACCOUNTS.map((account) => {
      const mine = lines.filter((l) => stockAccountOf(l.product) === account);
      const total = (cost: (l: Line) => number) => Math.round(mine.reduce((s, l) => s + Math.abs(l.delta.toNumber()) * cost(l), 0));
      const before = total(c.oldCost);
      return { account, before, delta: total((l) => c.result.costs.get(l.id) ?? c.oldCost(l)) - before };
    });
    for (const v of c.vouchers) {
      // Giá tạm tính bằng 0 thì lúc đó không có gì để ghi sổ: chứng từ trong thời gian ghi sổ vẫn phải ghi phần giá mới.
      const book = (posted: boolean, lines: Line[], add: (account: string, delta: number) => void) => {
        for (const x of change(lines)) if (posted || (!x.before && active(v.date))) add(x.account, x.delta);
      };
      if (v.type === 'XUAT' && v.salesOrderId) book(deliveredOn.has(`${v.salesOrderId}|${toDay(v.date)}`), v.lines, (acc, d) => entry.add('632', acc, d));
      else if (v.type === 'XUAT' && v.productionOrderId) book(materialPosted.has(v.productionOrderId), v.lines, (acc, d) => entry.add('154', acc, d));
      else if (v.type === 'XUAT' && v.assembly) {
        // Chênh lệch của hàng xuất theo sang TK kho của hàng nhập, chia như lúc ghi sổ.
        const receipt = c.vouchers.find((x) => x.type === 'NHAP' && x.assembly?.id === v.assembly!.id);
        const into = (receipt?.lines ?? []).map((l) => ({ account: stockAccountOf(l.product), share: v.assembly!.lines.find((x) => x.productId === l.productId)?.share?.toNumber() ?? 1 }));
        if (into.length) book(has.has(`Assembly:${v.assembly.id}`), v.lines, (acc, d) => splitByShare(d, into.map((i) => i.share)).forEach((part, i) => entry.add(into[i].account, acc, part)));
      } else if (v.type === 'NHAP' && v.salesReturn) book(has.has(`SalesReturn:${v.salesReturn.id}`), v.lines, (acc, d) => entry.add(acc, '632', d));
      else if (v.type === 'KIEM_KE') {
        const posted = has.has(`WarehouseVoucher:${v.id}`);
        book(posted, v.lines.filter((l) => l.delta.toNumber() < 0), (acc, d) => entry.add('632', acc, d));
        book(posted, v.lines.filter((l) => l.delta.toNumber() > 0), (acc, d) => entry.add(acc, '632', d));
      }
    }
    for (const a of c.costed) if (has.has(`PurchaseBill:${a.billId}`)) entry.add(c.accountOfProduct(a.productId), '632', a.value - a.stocked);

    // Lệnh nghiệm thu (hoặc huỷ) trong tháng: giá thành mới trừ số đã kết chuyển khỏi 154, vào đúng TK đã ghi.
    for (const o of c.lsx) {
      const entries = c.orderLedger.filter((e) => e.refId === o.id && !e.isReversal);
      const leaving = entries.filter((e) => e.lines.some((l) => l.accountCode === '154' && l.credit.toNumber() > 0));
      const last = leaving.at(-1);
      let target: string | undefined;
      if (last) { if (c.inMonth(last.date)) target = last.lines.find((l) => l.debit.toNumber() > 0)?.accountCode; }
      else if (o.status === 'HOAN_TAT' && o.completeDate && c.inMonth(o.completeDate) && active(o.completeDate)) target = (o.producedQuantity?.toNumber() ?? 0) > 0 ? c.accountOfProduct(o.productId) : '632';
      if (!target) continue;
      const mine = c.materials.filter((m) => m.voucher.productionOrderId === o.id);
      const material = STOCK_ACCOUNTS.reduce((s, account) => s + Math.round(mine.filter((m) => stockAccountOf(m.product) === account)
        .reduce((x, m) => x + m.delta.toNumber() * (c.result.costs.get(m.id) ?? (m.unitCost ?? m.product.avgCost).toNumber()), 0)), 0);
      const total = material + Math.round(o.costs.reduce((s, x) => s + x.amount.toNumber(), 0));
      const moved = leaving.reduce((s, e) => s + e.lines.filter((l) => l.accountCode === '154').reduce((x, l) => x + l.credit.toNumber() - l.debit.toNumber(), 0), 0);
      entry.add(target, '154', total - moved);
    }
    return entry;
  }

  private async assertRunnable(db: Db, month: string): Promise<void> {
    if (!MONTH.test(month)) throw new BadRequestException('Chọn tháng cần tính giá.');
    const method = await this.method(db);
    if (method === 'TUC_THOI') throw new BadRequestException('Công ty đang dùng giá bình quân tức thời. Đổi sang bình quân cuối kỳ hoặc nhập trước xuất trước rồi mới tính.');
    const gap = method === 'NHAP_TRUOC' ? await this.gap(db, month) : null;
    if (gap) throw new BadRequestException(gap);
  }

  /** Bảng giá sẽ có nếu tính tháng này ngay bây giờ. */
  async preview(month: string) {
    await this.assertRunnable(this.prisma, month);
    const { entry, rows, method } = await this.compute(this.prisma, month);
    return { month, method, rows, entry: entry.lines(), cogsDelta: entry.of('632') };
  }

  /** Kết quả đã lưu của lần tính đang có hiệu lực. */
  async result(month: string) {
    const run = await this.prisma.costingRun.findFirst({ where: { month, reversedAt: null } });
    if (!run) throw new NotFoundException(`Tháng ${my(month)} chưa tính giá xuất kho.`);
    const lines = await this.prisma.journalLine.findMany({ where: { entry: { refType: 'CostingRun', refId: run.id, isReversal: false } }, orderBy: { accountCode: 'asc' } });
    return {
      month, method: (run.details as unknown as Details).method ?? 'CUOI_KY', rows: (run.details as unknown as Details).rows, cogsDelta: run.cogsDelta.toNumber(),
      entry: lines.map((l) => ({ accountCode: l.accountCode, debit: l.debit.toNumber(), credit: l.credit.toNumber() })),
    };
  }

  async run(month: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      // Một lần tính một lúc; khoá mọi mặt hàng để phiếu kho lưu cùng lúc phải chờ (như InventoryService).
      await tx.$queryRaw`SELECT "id" FROM "CompanyInfo" WHERE "id" = 1 FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Product" ORDER BY "id" FOR UPDATE`;
      await this.assertRunnable(tx, month);
      const blocker = await this.blocker(tx, month);
      if (blocker) throw new BadRequestException(blocker);
      const { method, vouchers, lines, result, costed, entry, rows, product, layers } = await this.compute(tx, month);
      if (!rows.length) throw new BadRequestException(`Tháng ${my(month)} không có phiếu kho nào để tính giá.`);

      const previous = await tx.costingRun.findFirst({ where: { month, reversedAt: null } });
      if (previous) await this.retire(tx, previous, user, `Tính lại giá xuất kho tháng ${my(month)}`);

      // Giá trị tồn kho đổi bao nhiêu so với đang ghi trên phiếu, để giá bình quân tức thời của các phiếu sau đi tiếp từ giá mới.
      const current = new Map(vouchers.flatMap((v) => v.lines).map((l) => [l.id, l.unitCost?.toNumber() ?? 0]));
      const shift = new Map<string, number>();
      const add = (id: string, v: number) => shift.set(id, (shift.get(id) ?? 0) + v);
      for (const l of lines) add(l.productId, lineValue(l.quantity, result.costs.get(l.id)!) - lineValue(l.quantity, current.get(l.id)!));
      for (const a of costed) add(a.productId, a.value - a.current);

      const touched = lines.filter((l) => result.costs.get(l.id) !== current.get(l.id) || result.costs.get(l.id) !== l.cost);
      const back = lines.filter((l) => result.costs.get(l.id) === l.cost);
      if (touched.length) {
        await tx.$executeRaw`
          UPDATE "WarehouseVoucherLine" l SET "unitCost" = x.cost, "provisionalCost" = x.old
          FROM unnest(${touched.map((l) => l.id)}::text[], ${touched.map((l) => String(result.costs.get(l.id)))}::text[]::numeric[], ${touched.map((l) => String(l.cost))}::text[]::numeric[]) AS x(id, cost, old)
          WHERE l."id" = x.id`;
      }
      if (back.length) await tx.warehouseVoucherLine.updateMany({ where: { id: { in: back.map((l) => l.id) }, provisionalCost: { not: null } }, data: { provisionalCost: null } });
      for (const a of costed) await tx.purchaseCostAllocation.update({ where: { id: a.id }, data: { costedValue: result.averages.has(a.productId) ? a.value : null } });

      const before = (previous?.details as unknown as Details | undefined)?.averages ?? [];
      const averages = await this.moveAverages(tx, month, shift, result.averages, product, (id, now) => {
        const x = before.find((b) => b.productId === id);
        return x && x.after === now ? x.before : now;
      });

      const created = await tx.costingRun.create({
        data: { month, cogsDelta: entry.of('632'), details: { rows, averages, method, layers } as unknown as Prisma.InputJsonValue, createdById: user.id, createdByName: user.name, createdAt: new Date() },
      });
      const entryLines = entry.lines();
      if (entryLines.length) {
        const { to } = monthRange(month), today = vnDay();
        await this.ledger.postEntry(tx, {
          date: to < today ? to : today, source: 'COSTING', refType: 'CostingRun', refId: created.id, createdById: user.id,
          description: `Điều chỉnh giá xuất kho ${METHOD_TEXT[method]} tháng ${my(month)}`, lines: entryLines,
        });
      }
      const missed = rows.filter((r) => r.reason).length;
      await this.audit.log(tx, {
        action: 'accounting.costing_run', entityType: 'CostingRun', entityId: created.id,
        summary: `Tính giá xuất kho (${METHOD_TEXT[method]}) tháng ${my(month)}: ${rows.length} mặt hàng${missed ? ` (${missed} không tính được)` : ''}, giá vốn ${entry.of('632') >= 0 ? 'tăng' : 'giảm'} ${vnd(Math.abs(entry.of('632')))}`,
      });
      return { id: created.id, month, products: rows.length, skipped: missed, cogsDelta: entry.of('632') };
    }, { timeout: 120_000, maxWait: 10_000 });
  }

  /** Giá bình quân hiện tại của mặt hàng sau khi giá trị tồn kho của tháng đổi. Không có phiếu nào sau tháng thì chính là giá bình quân tháng. */
  private async moveAverages(
    tx: Tx, month: string, shift: Map<string, number>, averages: Map<string, number>, product: Map<string, { avgCost: Prisma.Decimal }>, original: (id: string, now: number) => number,
  ): Promise<Details['averages']> {
    const ids = [...new Set([...shift.keys(), ...averages.keys()])].filter((id) => product.has(id));
    const end = fromDay(monthRange(month).next)!;
    const [stock, laterLines, laterCosts] = await Promise.all([
      tx.stockLevel.groupBy({ by: ['productId'], where: { productId: { in: ids } }, _sum: { quantity: true } }),
      tx.warehouseVoucherLine.findMany({ where: { productId: { in: ids }, voucher: { isCancelled: false, type: { not: 'CHUYEN' }, date: { gte: end } } }, distinct: ['productId'], select: { productId: true } }),
      tx.purchaseCostAllocation.findMany({ where: { productId: { in: ids }, bill: { isCancelled: false, date: { gte: end } } }, distinct: ['productId'], select: { productId: true } }),
    ]);
    const later = new Set([...laterLines, ...laterCosts].map((l) => l.productId));
    const out: Details['averages'] = [];
    for (const id of ids) {
      const now = product.get(id)!.avgCost.toNumber();
      const onHand = stock.find((s) => s.productId === id)?._sum.quantity?.toNumber() ?? 0;
      const average = averages.get(id);
      const after = average !== undefined && !later.has(id) ? average : onHand > 0 ? r4(Math.max(0, now + (shift.get(id) ?? 0) / onHand)) : now;
      if (after !== now) await tx.product.update({ where: { id }, data: { avgCost: after } });
      out.push({ productId: id, before: original(id, now), after });
    }
    return out;
  }

  private async retire(tx: Tx, run: { id: string; month: string }, user: AuthUser, description: string): Promise<void> {
    const entry = await tx.journalEntry.findFirst({ where: { refType: 'CostingRun', refId: run.id, isReversal: false }, select: { date: true } });
    if (entry) await this.ledger.reverseEntriesFor(tx, 'CostingRun', run.id, { date: toDay(entry.date)!, createdById: user.id, description, source: 'COSTING' });
    await tx.costingRun.update({ where: { id: run.id }, data: { reversedAt: new Date(), reversedByName: user.name } });
  }

  /** Huỷ tính giá của tháng gần nhất: phiếu kho về giá tạm tính, bút toán điều chỉnh được đảo. */
  async undo(id: string, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CompanyInfo" WHERE "id" = 1 FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Product" ORDER BY "id" FOR UPDATE`;
      const run = await tx.costingRun.findUnique({ where: { id } });
      if (!run) throw new NotFoundException('Không tìm thấy lần tính giá.');
      if (run.reversedAt) throw new BadRequestException('Lần tính giá này đã huỷ hoặc đã được thay bằng lần tính sau.');
      const later = await tx.costingRun.findFirst({ where: { reversedAt: null, month: { gt: run.month } }, orderBy: { month: 'desc' }, select: { month: true } });
      if (later) throw new BadRequestException(`Chỉ huỷ được tháng tính giá gần nhất (tháng ${my(later.month)}).`);
      const blocker = await this.blocker(tx, run.month);
      if (blocker) throw new BadRequestException(blocker);

      const { from, next } = monthRange(run.month);
      const inMonth = { gte: fromDay(from)!, lt: fromDay(next)! };
      const [changed, allocations] = await Promise.all([
        tx.warehouseVoucherLine.findMany({ where: { provisionalCost: { not: null }, voucher: { date: inMonth } }, include: { voucher: { select: { type: true, isCancelled: true } } } }),
        tx.purchaseCostAllocation.findMany({ where: { costedValue: { not: null }, bill: { date: inMonth } }, include: { bill: { select: { isCancelled: true } } } }),
      ]);
      const shift = new Map<string, number>();
      const add = (p: string, v: number) => shift.set(p, (shift.get(p) ?? 0) + v);
      for (const l of changed.filter((x) => !x.voucher.isCancelled)) {
        const q = l.delta.toNumber() * (l.voucher.type === 'XUAT' ? -1 : 1);
        add(l.productId, lineValue(q, l.provisionalCost!.toNumber()) - lineValue(q, l.unitCost?.toNumber() ?? 0));
      }
      for (const a of allocations) add(a.productId, (a.bill.isCancelled ? a.undoneToCogs : a.toStock).toNumber() - a.costedValue!.toNumber());
      await tx.$executeRaw`UPDATE "WarehouseVoucherLine" SET "unitCost" = "provisionalCost", "provisionalCost" = NULL WHERE "id" = ANY(${changed.map((l) => l.id)}::text[])`;
      await tx.purchaseCostAllocation.updateMany({ where: { id: { in: allocations.map((a) => a.id) } }, data: { costedValue: null } });

      // Giá bình quân của mặt hàng chưa đổi từ lúc tính thì trả về đúng số cũ; đã có phiếu sau đó thì chỉ bớt phần giá trị đã thêm.
      const averages = (run.details as unknown as Details).averages;
      const products = await tx.product.findMany({ where: { id: { in: [...new Set([...averages.map((a) => a.productId), ...shift.keys()])] } }, select: { id: true, avgCost: true, stockLevels: { select: { quantity: true } } } });
      for (const p of products) {
        const now = p.avgCost.toNumber();
        const saved = averages.find((a) => a.productId === p.id);
        const onHand = p.stockLevels.reduce((s, l) => s + l.quantity.toNumber(), 0);
        const after = saved && saved.after === now ? saved.before : onHand > 0 ? r4(Math.max(0, now + (shift.get(p.id) ?? 0) / onHand)) : now;
        if (after !== now) await tx.product.update({ where: { id: p.id }, data: { avgCost: after } });
      }
      await this.retire(tx, run, user, `Huỷ tính giá xuất kho tháng ${my(run.month)}`);
      await this.audit.log(tx, { action: 'accounting.costing_undo', entityType: 'CostingRun', entityId: run.id, summary: `Huỷ tính giá xuất kho tháng ${my(run.month)}, phiếu kho trở về giá tạm tính` });
    }, { timeout: 120_000, maxWait: 10_000 });
    return { ok: true };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/costing')
export class CostingController {
  constructor(private readonly svc: CostingService) {}

  @RequirePermissions('accounting.view')
  @Get()
  overview(@Query('year') year?: string) {
    const y = Number(year ?? vnDay().slice(0, 4));
    if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new BadRequestException('Năm không hợp lệ.');
    return this.svc.overview(y);
  }

  @RequirePermissions('accounting.view')
  @Get('preview')
  preview(@Query('month') month = '') {
    return this.svc.preview(month);
  }

  @RequirePermissions('accounting.view')
  @Get('result')
  result(@Query('month') month = '') {
    if (!MONTH.test(month)) throw new BadRequestException('Chọn tháng cần xem.');
    return this.svc.result(month);
  }

  @RequirePermissions('accounting.manage_account')
  @Post('method')
  @HttpCode(HttpStatus.OK)
  setMethod(@Body() dto: CostingMethodDto) {
    return this.svc.setMethod(dto.method);
  }

  @RequirePermissions('accounting.manual')
  @Post('run')
  @HttpCode(HttpStatus.OK)
  run(@Body() dto: CostingMonthDto, @CurrentUser() user: AuthUser) {
    return this.svc.run(dto.month, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/undo')
  @HttpCode(HttpStatus.OK)
  undo(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.undo(id, user);
  }
}
