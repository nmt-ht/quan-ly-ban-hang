import { Controller, Get, Injectable, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { RequirePermissions } from '../../auth/permissions.decorator.js';
import { vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { buyQuantity, daysBefore } from './material-needs.rules.js';
import { planJobs } from './production-schedule.rules.js';
import { ProductionScheduleService } from './production-schedule.js';
import { round4 } from './sales-order.rules.js';

interface Owner { orderId: string; kind: 'LENH' | 'DON_BAN'; code: string; productName: string; customerName: string }

/** Nhu cầu vật tư: các lệnh chưa bắt đầu cần gì, tồn và hàng đang về đủ tới đâu, phải đặt thêm bao nhiêu trước ngày nào. */
@Injectable()
export class MaterialNeedsService {
  constructor(private readonly prisma: PrismaService, private readonly schedule: ProductionScheduleService) {}

  async needs(withOrders: boolean) {
    const s = await this.schedule.load(withOrders);
    const today = vnDay();
    const start = new Map(planJobs(s.jobs, s.capacity, s.days).jobs.map((j) => [j.id, j.steps[0]?.start ?? today]));
    const owner = new Map<string, Owner>([
      ...s.rows.map((x): [string, Owner] => [x.id, { orderId: x.id, kind: 'LENH', code: x.code, productName: x.product.name, customerName: x.sourceOrder.customer.name }]),
      ...s.pending.map((p): [string, Owner] => [p.job.id, { orderId: p.orderId, kind: 'DON_BAN', code: p.job.code, productName: p.productName, customerName: p.customerName }]),
    ]);
    const suppliers = await this.suppliersOf([...s.products.keys()]);
    const fallback = (await this.prisma.warehouse.findFirst({ orderBy: [{ isActive: 'desc' }, { name: 'asc' }], select: { id: true } }))?.id;

    const rows = [...s.products.values()].map((p) => {
      const uses = s.materials.flatMap((m) => m.lines.filter((l) => l.productId === p.id).map((l) => ({
        ...owner.get(m.id)!, quantity: l.need, short: l.short, undated: l.undated, ready: l.ready, start: start.get(m.id) ?? today,
      })));
      const sum = (pick: (u: (typeof uses)[number]) => number) => round4(uses.reduce((n, u) => n + pick(u), 0));
      const incoming = s.incoming.filter((i) => i.productId === p.id);
      const need = sum((u) => u.quantity), short = sum((u) => u.short), stock = s.stock.get(p.id) ?? 0, coming = round4(incoming.reduce((n, i) => n + i.quantity, 0));
      // Ngày cần của phần thiếu: lệnh sớm nhất đang thiếu món này.
      const needBy = uses.filter((u) => u.short > 0).reduce<string | null>((m, u) => (!m || u.start < m ? u.start : m), null);
      const made = p.type === 'THANH_PHAM';
      const supplier = made ? null : suppliers.get(p.id) ?? null;
      const home = s.levels.find((l) => l.productId === p.id && l.warehouseId === (p.defaultWarehouseId ?? fallback))?.quantity.toNumber() ?? 0;
      const min = p.minStock.toNumber();
      return {
        productId: p.id, code: p.code, name: p.name, unit: p.baseUnit, made, need, stock, min, incoming: coming, short,
        suggest: made ? 0 : buyQuantity({ need, stock, incoming: coming, min, short }),
        /** Lệnh chỉ xuất từ kho ngầm định; phần này đang nằm ở kho khác. */
        transfer: round4(Math.max(0, Math.min(need, Math.max(0, stock)) - Math.max(0, home))),
        needBy, orderBy: needBy && supplier?.leadDays ? daysBefore(needBy, supplier.leadDays) : needBy,
        supplier, uses,
        orders: incoming.map(({ productId: _p, date: _d, ...i }) => i),
      };
    }).filter((r) => r.need > 0);
    const rank = (r: (typeof rows)[number]) => (r.short > 0 ? `0${r.orderBy}` : r.uses.some((u) => u.undated > 0) ? '1' : '2');
    rows.sort((a, b) => rank(a).localeCompare(rank(b)) || a.code.localeCompare(b.code));
    return {
      today, rows,
      /** Lệnh và dòng bán không có định mức nên không biết cần vật tư gì. */
      withoutBom: s.materials.filter((m) => !m.lines.length).map((m) => ({ orderId: owner.get(m.id)!.orderId, kind: owner.get(m.id)!.kind, code: owner.get(m.id)!.code, productName: owner.get(m.id)!.productName })),
    };
  }

  /** NCC gợi ý như ở Gợi ý lập đơn mua: giá rẻ nhất trong danh mục NCC đang hợp tác, chưa có thì nơi mua gần nhất. */
  private async suppliersOf(productIds: string[]) {
    const pick = { select: { id: true, code: true, name: true, leadDays: true, isActive: true } } as const;
    const [listed, bought] = await Promise.all([
      this.prisma.supplierProduct.findMany({ where: { productId: { in: productIds }, supplier: { isActive: true } }, include: { supplier: pick } }),
      this.prisma.purchaseOrderLine.findMany({ where: { productId: { in: productIds }, order: { status: { not: 'HUY' }, supplier: { isActive: true } } }, distinct: ['productId'], orderBy: { order: { date: 'desc' } }, select: { productId: true, order: { select: { supplier: pick } } } }),
    ]);
    const out = new Map<string, { id: string; code: string; name: string; leadDays: number }>();
    const take = (productId: string, { isActive: _a, ...x }: { id: string; code: string; name: string; leadDays: number; isActive: boolean }) => { if (!out.has(productId)) out.set(productId, x); };
    const price = (n: number) => (n > 0 ? n : Infinity);
    for (const c of [...listed].sort((a, b) => (price(a.purchasePrice.toNumber()) < price(b.purchasePrice.toNumber()) ? -1 : 1))) take(c.productId, c.supplier);
    for (const l of bought) take(l.productId, l.order.supplier);
    return out;
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller()
export class MaterialNeedsController {
  constructor(private readonly svc: MaterialNeedsService) {}

  /** `?orders=1`: tính cả đơn bán chưa lập lệnh sản xuất. */
  @RequirePermissions('production.view')
  @Get('material-needs')
  needs(@Query('orders') orders?: string) {
    return this.svc.needs(orders === '1');
  }
}
