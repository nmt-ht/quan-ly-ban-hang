import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ProductsService } from '../products/products.service.js';
import { LookupsService } from '../lookups/lookups.controller.js';
import { CustomersService } from '../customers/customers.service.js';
import { SuppliersService } from '../suppliers/suppliers.module.js';
import { VehiclesService } from '../vehicles/vehicles.module.js';
import { CashAccountsService } from '../cash/cash-catalog.module.js';
import { cashFacts } from '../cash/cash-facts.js';
import { PurchaseOrdersService } from '../purchasing/purchase-orders.service.js';
import { SalesService } from '../sales/sales.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { TripsService } from '../delivery/trips.service.js';

/** A row as the API sends it: Decimal → number, Date → ISO string. */
export type Plain<T> = T extends Prisma.Decimal
  ? number
  : T extends Date
    ? string
    : T extends (infer U)[]
      ? Plain<U>[]
      : T extends object
        ? { [K in keyof T]: Plain<T[K]> }
        : T;

function walk(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(walk);
  if (value instanceof Date) return value.toISOString();
  if (Prisma.Decimal.isDecimal(value)) return (value as Prisma.Decimal).toNumber();
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(value)) out[k] = walk((value as Record<string, unknown>)[k]);
  return out;
}

export function plain<T>(value: T): Plain<T> {
  return walk(value) as Plain<T>;
}

/** The lists that grow with every chứng từ. */
const HEAVY = ['salesOrders', 'warehouseVouchers', 'purchaseReceipts', 'cashVouchers', 'issueCosts'] as const;
export type HeavyList = (typeof HEAVY)[number];

/**
 * Everything báo cáo and tổng quan compute from, in the shapes the list endpoints answer — so the
 * computations are the ones the screens used to run in the browser. Every order counts here, whoever
 * sells it: reports only show totals. Read once per request.
 */
@Injectable()
export class ReportDataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
    private readonly lookups: LookupsService,
    private readonly customers: CustomersService,
    private readonly suppliers: SuppliersService,
    private readonly vehicles: VehiclesService,
    private readonly cashAccounts: CashAccountsService,
    private readonly purchaseOrders: PurchaseOrdersService,
    private readonly sales: SalesService,
    private readonly inventory: InventoryService,
    private readonly trips: TripsService,
  ) {}

  /** `uses`: which of the long lists the báo cáo reads. Reading another one is an error, not an empty báo cáo. */
  async load(uses: HeavyList[]) {
    const some = <T>(list: HeavyList, read: () => Promise<T[]>): Promise<T[]> => (uses.includes(list) ? read() : Promise.resolve([]));
    const d = plain({
      products: await this.products.findAll(),
      bomLines: await this.products.bomLines(),
      categories: await this.lookups.list('productCategory'),
      warehouses: await this.lookups.list('warehouse'),
      customers: await this.customers.findAll(),
      suppliers: await this.suppliers.findAll(),
      vehicles: await this.vehicles.findAll(),
      cashAccounts: await this.cashAccounts.findAll(),
      cashVouchers: await some('cashVouchers', () => cashFacts(this.prisma)),
      purchaseOrders: await this.purchaseOrders.findAll(),
      salesOrders: await some('salesOrders', () => this.sales.allOrders()),
      productionOrders: await this.sales.productionOrders(),
      stockLevels: await this.inventory.stockLevels(),
      warehouseVouchers: await some('warehouseVouchers', () => this.inventory.vouchers()),
      // Phiếu nhập của đơn mua (giá trị nhập ở Tổng quan). Older phiếu only name their đơn in the lý do.
      purchaseReceipts: await some('purchaseReceipts', () => this.inventory.purchaseReceipts()),
      // Giá vốn (Pha 1.3): bình quân hiện tại, and what each phiếu xuất froze — kept off the voucher list itself.
      averageCosts: await this.inventory.averageCosts(),
      issueCosts: await some('issueCosts', () => this.inventory.issueCosts()),
      orderTrips: await this.prisma.deliveryTripOrder.findMany({ select: { orderId: true, tripId: true } }),
      deliveryTrips: await this.trips.trips(),
      promotions: await this.prisma.promotion.findMany({ orderBy: { startDate: 'desc' } }),
      users: await this.prisma.user.findMany({ select: { email: true, name: true } }),
    });
    // Called like the screens' signals (data.products()), so the report code reads the same.
    const read = (k: string, v: unknown) => () => {
      if (HEAVY.includes(k as HeavyList) && !uses.includes(k as HeavyList)) throw new Error(`Báo cáo đọc ${k} mà không khai ở uses`);
      return v;
    };
    return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, read(k, v)])) as { [K in keyof typeof d]: () => (typeof d)[K] };
  }
}

export type ReportData = Awaited<ReturnType<ReportDataService['load']>>;
