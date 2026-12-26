// Sổ chi tiết vật tư hàng hoá: số lượng và giá trị nhập, xuất, tồn của từng mặt hàng theo giá vốn đã chốt trên phiếu kho, và bảng tổng
// hợp đối chiếu với số dư các TK kho (152, 153, 155, 156) trên sổ cái. Chuyển kho không đổi tổng tồn nên không có trong sổ.
import { Controller, Get, Injectable, NotFoundException, Param, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { RequirePermissions } from '../../auth/permissions.decorator.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { fromDay, toDay } from '../../common/text.js';
import { STOCK_ACCOUNTS, stockAccountOf } from '../../common/stock-account.js';
import { bookRange } from './books.js';
import { StockMove, StockSum, counterAccountOf, stockBook } from './stock-book.rules.js';

const nextDay = (d: string) => new Date(fromDay(d)!.getTime() + 86_400_000);
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;

interface SumRow { productId: string; openQ: number; openV: number; inQ: number; inV: number; outQ: number; outV: number; uncosted: number; slack: number }

@Injectable()
export class StockBookService {
  constructor(private readonly prisma: PrismaService) {}

  /** Đầu kỳ, nhập, xuất của từng mặt hàng: phiếu kho theo giá vốn đã chốt, cộng chi phí mua hàng phân bổ vào tồn kho. */
  private sums(from: string, to: string, productId?: string, db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<SumRow[]> {
    const start = fromDay(from)!, end = nextDay(to);
    const only = productId ? Prisma.sql`AND m."productId" = ${productId}` : Prisma.empty;
    return db.$queryRaw<SumRow[]>`
      SELECT m."productId",
        COALESCE(SUM(m.q) FILTER (WHERE m.d < ${start}), 0)::float8 AS "openQ", COALESCE(SUM(m.v) FILTER (WHERE m.d < ${start}), 0)::float8 AS "openV",
        COALESCE(SUM(m.q) FILTER (WHERE m.d >= ${start} AND m.comes), 0)::float8 AS "inQ", COALESCE(SUM(m.v) FILTER (WHERE m.d >= ${start} AND m.comes), 0)::float8 AS "inV",
        COALESCE(-SUM(m.q) FILTER (WHERE m.d >= ${start} AND NOT m.comes), 0)::float8 AS "outQ", COALESCE(-SUM(m.v) FILTER (WHERE m.d >= ${start} AND NOT m.comes), 0)::float8 AS "outV",
        COUNT(*) FILTER (WHERE m.missing)::int AS "uncosted",
        -- Mức lệch do làm tròn: sổ cái làm tròn cả phiếu, sổ này từng dòng (tối đa 1 đ mỗi dòng), giá vốn lưu 4 số lẻ.
        COALESCE(SUM(1 + ABS(m.q) * 0.00005) FILTER (WHERE m.q <> 0), 0)::float8 AS "slack"
      FROM (
        SELECT x."productId", x.d, x.q, ROUND(x.q * x.cost) AS v, x.q >= 0 AS comes, x.missing
        FROM (
          SELECT l."productId", v."date" AS d, CASE WHEN v."type" = 'XUAT' THEN -l."delta" ELSE l."delta" END AS q,
                 COALESCE(l."unitCost", 0) AS cost, l."unitCost" IS NULL AND l."delta" <> 0 AS missing
          FROM "WarehouseVoucherLine" l JOIN "WarehouseVoucher" v ON v."id" = l."voucherId"
          WHERE NOT v."isCancelled" AND v."type" <> 'CHUYEN' AND v."date" < ${end}
        ) x
        UNION ALL
        SELECT a."productId", b."date" AS d, 0 AS q, COALESCE(a."costedValue", CASE WHEN b."isCancelled" THEN a."undoneToCogs" ELSE a."toStock" END) AS v, TRUE AS comes, FALSE AS missing
        FROM "PurchaseCostAllocation" a JOIN "PurchaseBill" b ON b."id" = a."billId"
        WHERE b."date" < ${end}
      ) m
      WHERE TRUE ${only}
      GROUP BY m."productId"`;
  }

  /** Giá trị tồn của một mặt hàng tính đến hết `day`. */
  async valueAt(db: Prisma.TransactionClient, productId: string, day: string): Promise<number> {
    const [s] = await this.sums(day, day, productId, db);
    return s ? Math.round(s.openV + s.inV - s.outV) : 0;
  }

  async summary(q: { from?: string; to?: string }) {
    const r = bookRange(q.from, q.to);
    const [sums, products, accounts, openings, moved, company] = await Promise.all([
      this.sums(r.from, r.to),
      this.prisma.product.findMany({ where: { type: { not: 'DICH_VU' } }, select: { id: true, code: true, name: true, baseUnit: true, type: true, stockAccount: true } }),
      this.prisma.account.findMany({ where: { OR: STOCK_ACCOUNTS.map((code) => ({ code: { startsWith: code } })) }, select: { code: true } }),
      this.prisma.openingBalance.findMany({ where: { period: r.year } }),
      this.prisma.journalLine.groupBy({ by: ['accountCode'], where: { entry: { date: { gte: fromDay(r.yearStart)!, lt: nextDay(r.to) } } }, _sum: { debit: true, credit: true } }),
      this.prisma.companyInfo.findUnique({ where: { id: 1 }, select: { ledgerStartDate: true } }),
    ]);
    const by = new Map(products.map((p) => [p.id, p]));
    const rows = sums.flatMap((s) => {
      const p = by.get(s.productId);
      if (!p) return [];
      const row = {
        productId: p.id, code: p.code, name: p.name, unit: p.baseUnit, account: stockAccountOf(p),
        openingQuantity: r4(s.openQ), openingValue: s.openV, inQuantity: r4(s.inQ), inValue: s.inV, outQuantity: r4(s.outQ), outValue: s.outV,
        closingQuantity: r4(s.openQ + s.inQ - s.outQ), closingValue: s.openV + s.inV - s.outV,
      };
      return row.openingQuantity || row.openingValue || row.inQuantity || row.inValue || row.outQuantity || row.outValue ? [row] : [];
    }).sort((a, b) => a.account.localeCompare(b.account) || a.code.localeCompare(b.code));
    const total = (key: keyof StockSum) => rows.reduce((s, x) => s + x[key], 0);
    const start = toDay(company?.ledgerStartDate ?? null);
    const net = (code: string) => {
      const mine = accounts.filter((a) => a.code.startsWith(code)).map((a) => a.code);
      const open = openings.filter((o) => mine.includes(o.accountCode)).reduce((s, o) => s + o.debit.toNumber() - o.credit.toNumber(), 0);
      return open + moved.filter((m) => mine.includes(m.accountCode)).reduce((s, m) => s + (m._sum.debit?.toNumber() ?? 0) - (m._sum.credit?.toNumber() ?? 0), 0);
    };
    return {
      from: r.from, to: r.to, rows,
      totals: { openingValue: total('openingValue'), inValue: total('inValue'), outValue: total('outValue'), closingValue: total('closingValue') },
      // Sổ cái chưa bật vào cuối kỳ thì không có gì để đối chiếu.
      ledger: start && start <= r.to
        ? STOCK_ACCOUNTS.filter((code) => code === '155' || code === '156' || rows.some((x) => x.account === code)).map((code) => {
          const book = rows.filter((x) => x.account === code).reduce((s, x) => s + x.closingValue, 0);
          const ledger = net(code);
          const slack = sums.reduce((s, x) => { const p = by.get(x.productId); return p && stockAccountOf(p) === code ? s + x.slack : s; }, 0);
          return { account: code, book, ledger, difference: book - ledger, matched: Math.abs(book - ledger) <= slack };
        })
        : [],
      uncosted: sums.reduce((s, x) => s + x.uncosted, 0),
    };
  }

  async product(id: string, q: { from?: string; to?: string }) {
    const r = bookRange(q.from, q.to);
    const p = await this.prisma.product.findUnique({ where: { id }, select: { id: true, code: true, name: true, baseUnit: true, type: true, stockAccount: true } });
    if (!p || p.type === 'DICH_VU') throw new NotFoundException('Không tìm thấy mặt hàng có theo dõi tồn kho.');
    const inside = { gte: fromDay(r.from)!, lt: nextDay(r.to) };
    const [[sums], lines, costs] = await Promise.all([
      this.sums(r.from, r.to, id),
      this.prisma.warehouseVoucherLine.findMany({
        where: { productId: id, voucher: { isCancelled: false, type: { not: 'CHUYEN' }, date: inside } },
        include: { voucher: { select: { id: true, code: true, type: true, date: true, reason: true, createdAt: true, purchaseOrderId: true, salesOrderId: true, productionOrderId: true, deliveryTripId: true } } },
      }),
      this.prisma.purchaseCostAllocation.findMany({ where: { productId: id, bill: { date: inside } }, include: { bill: { select: { code: true, date: true, createdAt: true, isCancelled: true, description: true } } } }),
    ]);
    // Phiếu kiểm kê đã ghi sổ thì có TK đối ứng 1381 / 3381; phiếu trước khi có phần ghi sổ kiểm kê thì để trống.
    const counted = lines.filter((l) => l.voucher.type === 'KIEM_KE').map((l) => l.voucher.id);
    const posted = new Set((counted.length ? await this.prisma.journalEntry.findMany({ where: { refType: 'WarehouseVoucher', refId: { in: counted } }, select: { refId: true } }) : []).map((e) => e.refId));
    const moves: StockMove[] = [
      ...lines.filter((l) => l.delta.toNumber() !== 0).map((l): StockMove => {
        const v = l.voucher;
        const quantity = l.delta.toNumber() * (v.type === 'XUAT' ? -1 : 1);
        return {
          date: toDay(v.date)!, at: v.createdAt.getTime(), code: v.code, link: v.id, description: v.reason ?? '',
          counterAccount: counterAccountOf({ type: v.type, purchase: !!v.purchaseOrderId, sale: !!(v.salesOrderId || v.deliveryTripId), production: !!v.productionOrderId, stocktake: posted.has(v.id) ? quantity : 0 }),
          quantity, value: Math.sign(quantity) * Math.round(Math.abs(quantity) * (l.unitCost?.toNumber() ?? 0)),
        };
      }),
      ...costs.map((a): StockMove => ({
        date: toDay(a.bill.date)!, at: a.bill.createdAt.getTime(), code: a.bill.code, link: null, quantity: 0,
        description: a.bill.isCancelled ? 'Chi phí mua hàng đã huỷ: phần đã theo hàng bán ra' : `Chi phí mua hàng phân bổ${a.bill.description ? ` (${a.bill.description})` : ''}`,
        counterAccount: a.bill.isCancelled ? '632' : '331', value: (a.costedValue ?? (a.bill.isCancelled ? a.undoneToCogs : a.toStock)).toNumber(),
      })).filter((m) => m.value !== 0),
    ];
    const book = stockBook({ quantity: r4(sums?.openQ ?? 0), value: sums?.openV ?? 0 }, moves);
    return {
      product: { id: p.id, code: p.code, name: p.name, unit: p.baseUnit, account: stockAccountOf(p) },
      from: r.from, to: r.to, rows: book.rows, sum: book.sum, uncosted: sums?.uncosted ?? 0,
    };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/stock-book')
export class StockBookController {
  constructor(private readonly svc: StockBookService) {}

  @RequirePermissions('accounting.view')
  @Get()
  summary(@Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.summary({ from: from?.trim(), to: to?.trim() });
  }

  @RequirePermissions('accounting.view')
  @Get(':productId')
  product(@Param('productId') id: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.product(id, { from: from?.trim(), to: to?.trim() });
  }
}
