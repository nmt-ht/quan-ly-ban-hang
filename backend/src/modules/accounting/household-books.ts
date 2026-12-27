// Sổ kế toán hộ kinh doanh theo Thông tư 152/2025/TT-BTC: S1a, S2a, S2b (doanh thu), S2c (doanh thu, chi phí), S2e (tiền). Mẫu S2d (hàng hoá)
// đọc từ sổ chi tiết vật tư (stock-book.ts). Chỉ đọc chứng từ đã có, không ghi sổ cái.
import { BadRequestException, Body, Controller, Get, Injectable, Param, ParseIntPipe, Put, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsNumber, IsObject, IsOptional, Max, Min, ValidateIf, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { OptionalText } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ALLOWANCE_KIND } from '../sales/allowances.js';
import { sliceCalc } from '../sales/invoice.rules.js';
import { MAX_BOOK_ROWS, bookRange } from './books.js';
import type { ByGroup, ExpenseKey, RevenueBand, TaxGroup, TaxGroupKey, TaxMethod, TaxSetup } from './household.rules.js';
import {
  DEFAULT_EXEMPT, DEFAULT_GROUPS, DEFAULT_INCOME_RATE, EXPENSE_KEYS, EXPENSE_LABEL, REVENUE_BANDS, TAX_GROUP_KEYS, TAX_GROUP_LABEL, expenseKeyOf, incomeTax, isExpenseKey, isTaxGroup, methodOf, overBand, reduced, revenueTaxes, splitDelivery, suggestedBand, taxGroupOf,
} from './household.rules.js';

const num = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : 0);
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
const nextDay = (d: string) => new Date(fromDay(d)!.getTime() + 86_400_000);
const byDate = <T extends { date: string; at: number }>(rows: T[]) => rows.sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at);
const strip = <T extends { at: number }>({ at: _at, ...x }: T): Omit<T, 'at'> => x;

/** Bút toán 511, 521 của các chứng từ đã đọc thẳng (đợt giao, trả hàng, giảm giá) và của kết chuyển thì không đọc lại từ sổ cái. */
const READ_FROM_DOCUMENTS = ['SalesOrderDelivery', 'SalesReturn', 'SalesAllowance', 'PeriodClosing'];

class TaxGroupDto {
  @IsIn(TAX_GROUP_KEYS) key!: TaxGroupKey;
  @IsNumber() @Min(0) @Max(100) vat!: number;
  @IsNumber() @Min(0) @Max(100) pit!: number;
}
class HouseholdSetupDto {
  @IsIn(REVENUE_BANDS, { message: 'Chọn mức doanh thu năm.' }) band!: RevenueBand;
  @IsOptional() @ValidateIf((o: HouseholdSetupDto) => o.method !== null) @IsIn(['DOANH_THU', 'THU_NHAP']) method?: TaxMethod | null;
  @IsNumber() @Min(0) exemptRevenue!: number;
  @IsOptional() @ValidateIf((o: HouseholdSetupDto) => o.exemptGroup !== null) @IsIn(TAX_GROUP_KEYS) exemptGroup?: TaxGroupKey | null;
  @IsIn(TAX_GROUP_KEYS) mainGroup!: TaxGroupKey;
  @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => TaxGroupDto) groups!: TaxGroupDto[];
  @IsNumber() @Min(0) @Max(100) incomeRate!: number;
  @IsNumber() @Min(0) @Max(100) pitReduction!: number;
  @IsOptional() @IsObject() expenseMap?: Record<string, string>;
  @OptionalText(300) place?: string;
  @OptionalText(100) ownerName?: string;
}

export interface HouseholdSetup extends TaxSetup { mainGroup: TaxGroupKey; expenseMap: Record<string, ExpenseKey>; place: string | null; ownerName: string | null }
interface RevenueRow { date: string; at: number; code: string; link: string | null; description: string; group: TaxGroupKey; amount: number; vat: number }
interface ExpenseRow { date: string; at: number; code: string; description: string; accountCode: string; key: ExpenseKey; amount: number }

const sumBy = (rows: { group: TaxGroupKey; amount: number }[]) => rows.reduce<ByGroup>((m, r) => ({ ...m, [r.group]: (m[r.group] ?? 0) + r.amount }), {});
const total = (rows: { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0);

@Injectable()
export class HouseholdBooksService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // ---------- thiết lập từng năm ----------

  /** Doanh thu cả năm (đủ để gợi ý mức): giao hàng trừ trả hàng và giảm giá, cộng doanh thu ghi thẳng sổ cái. */
  private async yearRevenue(year: number): Promise<number> {
    const date = { gte: fromDay(`${year}-01-01`)!, lt: fromDay(`${year + 1}-01-01`)! };
    const [sold, back, cut, direct] = await Promise.all([
      this.prisma.salesOrderDelivery.aggregate({ where: { date }, _sum: { amount: true } }),
      this.prisma.salesReturn.aggregate({ where: { date, isCancelled: false }, _sum: { amount: true } }),
      this.prisma.salesAllowance.aggregate({ where: { date, isCancelled: false }, _sum: { amount: true } }),
      this.directRevenue(date),
    ]);
    return num(sold._sum.amount) - num(back._sum.amount) - num(cut._sum.amount) + direct.reduce((s, x) => s + x.amount, 0);
  }

  private async load(year: number): Promise<{ saved: boolean; setup: HouseholdSetup; updatedAt: Date | null; updatedByName: string | null }> {
    const row = await this.prisma.householdTaxYear.findUnique({ where: { year } });
    if (row) {
      const band = row.band as RevenueBand;
      return {
        saved: true, updatedAt: row.updatedAt, updatedByName: row.updatedByName,
        setup: {
          band, method: methodOf(band, row.method as TaxMethod | null), exemptRevenue: num(row.exemptRevenue), exemptGroup: isTaxGroup(row.exemptGroup) ? row.exemptGroup : null,
          mainGroup: isTaxGroup(row.mainGroup) ? row.mainGroup : 'PHAN_PHOI', groups: row.groups as unknown as TaxGroup[], incomeRate: num(row.incomeRate), pitReduction: num(row.pitReduction),
          expenseMap: row.expenseMap as Record<string, ExpenseKey>, place: row.place, ownerName: row.ownerName,
        },
      };
    }
    // Năm chưa lưu: lấy bản gần nhất trước đó làm mẫu, mức doanh thu gợi ý theo số lớn hơn của năm nay và năm trước.
    const [last, now, before] = await Promise.all([
      this.prisma.householdTaxYear.findFirst({ where: { year: { lt: year } }, orderBy: { year: 'desc' } }), this.yearRevenue(year), this.yearRevenue(year - 1),
    ]);
    const exemptRevenue = last ? num(last.exemptRevenue) : DEFAULT_EXEMPT;
    const band = suggestedBand(Math.max(now, before), exemptRevenue);
    return {
      saved: false, updatedAt: null, updatedByName: null,
      setup: {
        band, method: methodOf(band, (last?.method as TaxMethod | null) ?? null), exemptRevenue, exemptGroup: isTaxGroup(last?.exemptGroup) ? last.exemptGroup : null,
        mainGroup: isTaxGroup(last?.mainGroup) ? last.mainGroup : 'PHAN_PHOI', groups: (last?.groups as unknown as TaxGroup[] | undefined) ?? DEFAULT_GROUPS,
        incomeRate: DEFAULT_INCOME_RATE[band], pitReduction: 0, expenseMap: (last?.expenseMap as Record<string, ExpenseKey> | undefined) ?? {}, place: last?.place ?? null, ownerName: last?.ownerName ?? null,
      },
    };
  }

  private checkYear(year: number) {
    if (year < 2000 || year > 2100) throw new BadRequestException('Năm không hợp lệ.');
  }

  async settings(year: number) {
    this.checkYear(year);
    const [cur, now, before, accounts, info] = await Promise.all([
      this.load(year), this.yearRevenue(year), this.yearRevenue(year - 1),
      this.prisma.account.findMany({ where: { kind: 'CHI_PHI', isDetail: true, NOT: { code: { startsWith: '821' } } }, select: { code: true, name: true }, orderBy: { code: 'asc' } }),
      this.prisma.companyInfo.findUnique({ where: { id: 1 }, select: { ledgerStartDate: true, costingMethod: true } }),
    ]);
    return {
      year, ...cur, revenue: now, lastYearRevenue: before, suggestedBand: suggestedBand(Math.max(now, before), cur.setup.exemptRevenue),
      defaults: { groups: DEFAULT_GROUPS, incomeRate: DEFAULT_INCOME_RATE, exemptRevenue: DEFAULT_EXEMPT }, expenseAccounts: accounts,
      ledgerStartDate: toDay(info?.ledgerStartDate ?? null), costingMethod: info?.costingMethod ?? 'TUC_THOI',
    };
  }

  async save(year: number, dto: HouseholdSetupDto, user: AuthUser) {
    this.checkYear(year);
    const keys = dto.groups.map((g) => g.key);
    if (new Set(keys).size !== TAX_GROUP_KEYS.length || keys.length !== TAX_GROUP_KEYS.length) throw new BadRequestException('Mỗi ngành nghề phải có đúng một dòng tỷ lệ.');
    const map = Object.entries(dto.expenseMap ?? {});
    if (map.some(([, v]) => !isExpenseKey(v))) throw new BadRequestException('Nhóm chi phí không hợp lệ.');
    const known = await this.prisma.account.count({ where: { code: { in: map.map(([code]) => code) }, kind: 'CHI_PHI' } });
    if (known !== map.length) throw new BadRequestException('Có tài khoản chi phí không tồn tại.');
    const method = methodOf(dto.band, dto.method ?? null);
    const data = {
      band: dto.band, method, exemptRevenue: Math.round(dto.exemptRevenue), exemptGroup: dto.exemptGroup ?? null, mainGroup: dto.mainGroup,
      groups: TAX_GROUP_KEYS.map((key) => { const g = dto.groups.find((x) => x.key === key)!; return { key, vat: g.vat, pit: g.pit }; }),
      incomeRate: dto.incomeRate, pitReduction: dto.pitReduction, expenseMap: dto.expenseMap ?? {}, place: dto.place ?? null, ownerName: dto.ownerName ?? null, updatedByName: user.name,
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.householdTaxYear.upsert({ where: { year }, create: { year, ...data }, update: data });
      const how = method === null ? 'không phải nộp thuế' : method === 'DOANH_THU' ? 'TNCN theo doanh thu' : `TNCN theo thu nhập ${dto.incomeRate}%`;
      await this.audit.log(tx, {
        action: 'accounting.household_setup', entityType: 'HouseholdTaxYear', entityId: String(year),
        summary: `Thiết lập thuế hộ kinh doanh năm ${year}: ${how}${dto.pitReduction ? `, giảm ${dto.pitReduction}% thuế TNCN` : ''}`,
      });
    });
    return this.settings(year);
  }

  // ---------- doanh thu ----------

  /** Doanh thu ghi thẳng trên sổ cái (phiếu thu loại doanh thu, bút toán tay, doanh thu nhận trước đến kỳ ghi nhận): không gắn với mặt hàng nào. */
  private async directRevenue(date: { gte: Date; lt: Date }) {
    const lines = await this.prisma.journalLine.findMany({
      where: {
        OR: [{ accountCode: { startsWith: '511' } }, { accountCode: { startsWith: '521' } }],
        entry: { date, source: { not: 'CLOSING' }, OR: [{ refType: null }, { refType: { notIn: READ_FROM_DOCUMENTS } }] },
      },
      select: { debit: true, credit: true, entry: { select: { id: true, code: true, date: true, createdAt: true, description: true } } },
    });
    const by = new Map<string, { date: string; at: number; code: string; description: string; amount: number }>();
    for (const l of lines) {
      const e = l.entry;
      const row = by.get(e.id) ?? { date: toDay(e.date)!, at: e.createdAt.getTime(), code: e.code, description: e.description ?? 'Ghi thẳng trên sổ cái', amount: 0 };
      row.amount += num(l.credit) - num(l.debit);
      by.set(e.id, row);
    }
    return [...by.values()].filter((r) => r.amount !== 0);
  }

  /** Mọi dòng doanh thu trong khoảng ngày, tách theo ngành nghề. Số tiền là số khách phải trả (gồm thuế ghi trên đơn), đã trừ chiết khấu. */
  private async revenueRows(from: string, to: string, main: TaxGroupKey): Promise<RevenueRow[]> {
    const date = { gte: fromDay(from)!, lt: nextDay(to) };
    const orderLine = { include: { product: { select: { type: true, taxGroup: true } } } } as const;
    const [orders, returns, allowances, direct] = await Promise.all([
      this.prisma.salesOrder.findMany({
        where: { deliveries: { some: { date } } },
        select: {
          id: true, code: true, discountAmount: true, customer: { select: { name: true, companyName: true } }, lines: { ...orderLine, orderBy: { sortOrder: 'asc' } },
          deliveries: {
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            include: { lines: true, einvoices: { where: { status: 'ISSUED', kind: { not: 'ADJUST' } }, select: { series: true, number: true }, orderBy: { createdAt: 'desc' }, take: 1 } },
          },
        },
      }),
      this.prisma.salesReturn.findMany({ where: { date, isCancelled: false }, include: { order: { select: { id: true, code: true } }, lines: { include: { orderLine } } } }),
      this.prisma.salesAllowance.findMany({ where: { date, isCancelled: false }, include: { lines: true, order: { select: { id: true, code: true, lines: orderLine } } } }),
      this.directRevenue(date),
    ]);
    const rows: RevenueRow[] = [];
    for (const o of orders) {
      const lines = o.lines.map((l) => ({
        productId: l.productId, quantity: num(l.quantity), unitPrice: num(l.unitPrice), discountRate: l.discountRate?.toNumber() ?? null, discountAmount: num(l.discountAmount), vatRate: num(l.vatRate),
        receivedQuantity: num(l.receivedQuantity), ratioToBase: num(l.ratioToBase), id: l.id, unit: l.unit,
      }));
      const got = new Map<string, number>(); // đã nhận ở các đợt trước, để cắt từng đợt đúng như lúc ghi công nợ
      for (const d of o.deliveries) {
        const slices = d.lines.flatMap((x) => {
          const index = lines.findIndex((l) => l.id === x.orderLineId);
          const before = got.get(x.orderLineId) ?? 0;
          got.set(x.orderLineId, r4(before + num(x.quantity)));
          return index < 0 ? [] : [{ index, before, quantity: num(x.quantity) }];
        });
        if (d.date < date.gte || d.date >= date.lt) continue;
        const calc = sliceCalc({ lines, discountAmount: num(o.discountAmount) }, slices);
        const invoice = d.einvoices[0]?.number ? ` (hoá đơn ${d.einvoices[0].series} ${d.einvoices[0].number})` : '';
        const vat = calc.reduce((s, c) => s + c.vat, 0);
        splitDelivery(num(d.amount), calc.map((c, i) => ({ group: taxGroupOf(o.lines[slices[i].index].product), total: c.total })), main).forEach((p, i) => rows.push({
          date: toDay(d.date)!, at: d.createdAt.getTime(), code: o.code, link: o.id, description: `Bán hàng cho ${o.customer?.companyName || o.customer?.name || 'khách lẻ'}${invoice}`, group: p.group, amount: p.amount, vat: i ? 0 : vat,
        }));
      }
    }
    for (const r of returns) {
      const parts = r.lines.map((l) => ({ group: taxGroupOf(l.orderLine.product), total: num(l.amount) }));
      const vat = r.lines.reduce((s, l) => s + (l.taxable ? num(l.amount) - num(l.taxable) : 0), 0);
      splitDelivery(num(r.amount), parts, main).forEach((p, i) => rows.push({
        date: toDay(r.date)!, at: r.createdAt.getTime(), code: r.code, link: r.order.id, description: `Khách trả lại hàng đơn ${r.order.code}`, group: p.group, amount: -p.amount, vat: i ? 0 : -vat,
      }));
    }
    for (const a of allowances) {
      const parts = a.lines.flatMap((l) => { const own = a.order.lines.find((x) => x.id === l.orderLineId); return own ? [{ group: taxGroupOf(own.product), total: num(l.taxable) + num(l.vat) }] : []; });
      splitDelivery(num(a.amount), parts, main).forEach((p, i) => rows.push({
        date: toDay(a.date)!, at: a.createdAt.getTime(), code: a.code, link: a.order.id, description: `${ALLOWANCE_KIND[a.kind].label} đơn ${a.order.code}`, group: p.group, amount: -p.amount, vat: i ? 0 : num(a.taxable) - num(a.amount),
      }));
    }
    for (const d of direct) rows.push({ ...d, link: null, group: main, vat: 0 });
    return byDate(rows);
  }

  private bandWarning(setup: HouseholdSetup, revenue: number, year: string): string[] {
    const over = overBand(setup.band, revenue, setup.exemptRevenue);
    return over ? [`Doanh thu luỹ kế năm ${year} là ${revenue.toLocaleString('vi-VN')} đ, đã vượt mức đang chọn trong thiết lập thuế. Kiểm tra lại mức doanh thu và cách tính thuế.`] : [];
  }

  /** S1a-HKD, S2a-HKD hay S2b-HKD tuỳ thiết lập của năm. */
  async revenue(q: { from?: string; to?: string }) {
    const r = bookRange(q.from, q.to);
    const { setup, saved } = await this.load(Number(r.year));
    const all = await this.revenueRows(r.yearStart, r.to, setup.mainGroup);
    const rows = all.filter((x) => x.date >= r.from);
    const taxes = revenueTaxes(setup, sumBy(all.filter((x) => x.date < r.from)), sumBy(all));
    const pit = taxes.reduce((s, t) => s + t.pit, 0);
    const vat = rows.reduce((s, x) => s + x.vat, 0);
    const direct = rows.filter((x) => !x.link);
    return {
      from: r.from, to: r.to, saved, setup, form: setup.band === 'MIEN' ? 'S1a-HKD' : setup.method === 'DOANH_THU' ? 'S2a-HKD' : 'S2b-HKD',
      groups: taxes.map((t) => ({ ...t, label: TAX_GROUP_LABEL[t.key] })),
      rows: rows.slice(0, MAX_BOOK_ROWS).map(strip), truncated: rows.length > MAX_BOOK_ROWS,
      totals: { revenue: total(rows), vat: taxes.reduce((s, t) => s + t.vat, 0), pitBase: taxes.reduce((s, t) => s + t.pitBase, 0), pit, pitPayable: reduced(pit, setup.pitReduction) },
      yearToDate: total(all),
      warnings: [
        ...this.bandWarning(setup, total(all), r.year),
        ...(vat ? [`Doanh thu kỳ này gồm ${Math.abs(vat).toLocaleString('vi-VN')} đ thuế GTGT ghi riêng trên đơn. Hộ nộp thuế theo tỷ lệ % không tách thuế trên hoá đơn: đặt thuế GTGT của mặt hàng về 0 nếu đang dùng hoá đơn bán hàng.`] : []),
        ...(direct.length ? [`${direct.length} khoản doanh thu ghi thẳng trên sổ cái (${total(direct).toLocaleString('vi-VN')} đ) được xếp vào ngành "${TAX_GROUP_LABEL[setup.mainGroup]}".`] : []),
      ],
    };
  }

  // ---------- chi phí ----------

  private async expenseRows(from: string, to: string, start: string, map: Record<string, ExpenseKey>): Promise<ExpenseRow[]> {
    const date = { gte: fromDay(from)!, lt: nextDay(to) };
    const accounts = await this.prisma.account.findMany({ where: { kind: 'CHI_PHI', NOT: { code: { startsWith: '821' } } }, select: { code: true } });
    const since = start > from ? fromDay(start)! : date.gte;
    const [lines, trips] = await Promise.all([
      this.prisma.journalLine.findMany({
        where: { accountCode: { in: accounts.map((a) => a.code) }, entry: { date, source: { not: 'CLOSING' } } },
        select: { accountCode: true, debit: true, credit: true, entry: { select: { id: true, code: true, date: true, createdAt: true, description: true, refType: true } } },
      }),
      // Hàng giao theo chuyến không có bút toán giá vốn riêng nên lấy thẳng từ phiếu kho của chuyến; chuyến nào đã có bút toán thì bỏ qua.
      this.prisma.warehouseVoucher.findMany({
        where: { isCancelled: false, deliveryTripId: { not: null }, type: { in: ['XUAT', 'NHAP'] }, date: { gte: since, lt: date.lt } },
        select: { code: true, type: true, date: true, createdAt: true, deliveryTripId: true, deliveryTrip: { select: { code: true } }, lines: { select: { delta: true, unitCost: true } } },
      }),
    ]);
    const by = new Map<string, ExpenseRow>();
    for (const l of lines) {
      const e = l.entry, key = expenseKeyOf({ accountCode: l.accountCode, refType: e.refType }, map);
      const id = `${e.id}|${l.accountCode}`;
      const row = by.get(id) ?? { date: toDay(e.date)!, at: e.createdAt.getTime(), code: e.code, description: e.description ?? '', accountCode: l.accountCode, key, amount: 0 };
      row.amount += num(l.debit) - num(l.credit);
      by.set(id, row);
    }
    const posted = new Set<string | null>();
    if (trips.length) {
      const deliveries = await this.prisma.salesOrderDelivery.findMany({ where: { tripId: { in: [...new Set(trips.map((v) => v.deliveryTripId!))] } }, select: { id: true, tripId: true } });
      const entries = await this.prisma.journalEntry.findMany({ where: { refType: 'SalesOrderDelivery', refId: { in: deliveries.map((d) => d.id) } }, select: { refId: true } });
      const has = new Set(entries.map((e) => e.refId));
      for (const d of deliveries) if (has.has(d.id)) posted.add(d.tripId);
    }
    const rows = [...by.values()];
    for (const v of trips.filter((x) => !posted.has(x.deliveryTripId))) {
      const value = v.lines.reduce((s, l) => s + Math.round(Math.abs(num(l.delta)) * num(l.unitCost)), 0);
      rows.push({
        date: toDay(v.date)!, at: v.createdAt.getTime(), code: v.code, accountCode: '632', key: expenseKeyOf({ accountCode: '632', refType: null }, map), amount: v.type === 'XUAT' ? value : -value,
        description: `${v.type === 'XUAT' ? 'Giá vốn hàng giao' : 'Hàng mang về'} chuyến ${v.deliveryTrip?.code ?? ''}`,
      });
    }
    return byDate(rows.filter((r) => r.amount !== 0));
  }

  /** S2c-HKD: doanh thu, chi phí hợp lý, chênh lệch và thuế TNCN theo thu nhập. Chi phí lấy từ sổ cái nên sổ cái phải đang bật. */
  async income(q: { from?: string; to?: string }) {
    const r = bookRange(q.from, q.to);
    const [{ setup, saved }, info] = await Promise.all([this.load(Number(r.year)), this.prisma.companyInfo.findUnique({ where: { id: 1 }, select: { ledgerStartDate: true } })]);
    const start = toDay(info?.ledgerStartDate ?? null);
    const active = !!start && start <= r.to;
    const [revenues, expenses, vatIn, other] = await Promise.all([
      this.revenueRows(r.yearStart, r.to, setup.mainGroup),
      active ? this.expenseRows(r.yearStart, r.to, start, setup.expenseMap) : [],
      this.prisma.journalLine.aggregate({ where: { accountCode: { startsWith: '133' }, entry: { date: { gte: fromDay(r.from)!, lt: nextDay(r.to) }, OR: [{ refType: null }, { refType: { not: 'VatOffset' } }] } }, _sum: { debit: true, credit: true } }),
      this.prisma.journalLine.aggregate({ where: { OR: [{ accountCode: { startsWith: '515' } }, { accountCode: { startsWith: '711' } }], entry: { source: { not: 'CLOSING' }, date: { gte: fromDay(r.from)!, lt: nextDay(r.to) } } }, _sum: { debit: true, credit: true } }),
    ]);
    const allowed = expenses.filter((x) => x.key !== 'KHONG_TRU');
    const rows = expenses.filter((x) => x.date >= r.from);
    const revenue = total(revenues.filter((x) => x.date >= r.from));
    const cost = total(rows.filter((x) => x.key !== 'KHONG_TRU'));
    const taxed = setup.band !== 'MIEN' && setup.method === 'THU_NHAP';
    const figures = (income: number) => {
      const tax = taxed ? incomeTax(income, setup.incomeRate) : 0;
      return { income, tax, payable: reduced(tax, setup.pitReduction) };
    };
    const inputVat = num(vatIn._sum.debit) - num(vatIn._sum.credit);
    const otherIncome = num(other._sum.credit) - num(other._sum.debit);
    return {
      from: r.from, to: r.to, saved, setup, form: 'S2c-HKD', taxed, ledgerStartDate: start,
      revenue, expense: cost, ...figures(revenue - cost),
      yearToDate: { revenue: total(revenues), expense: total(allowed), ...figures(total(revenues) - total(allowed)) },
      expenses: [...EXPENSE_KEYS, 'KHONG_TRU' as const].map((key) => ({ key, label: EXPENSE_LABEL[key], amount: total(rows.filter((x) => x.key === key)) })),
      rows: rows.slice(0, MAX_BOOK_ROWS).map(strip), truncated: rows.length > MAX_BOOK_ROWS,
      warnings: [
        ...this.bandWarning(setup, total(revenues), r.year),
        ...(!start ? ['Sổ cái chưa bật nên chưa có chi phí. Đặt ngày bắt đầu ghi sổ ở trang Kế toán.'] : start > r.from ? [`Sổ cái ghi từ ngày ${start.split('-').reverse().join('/')}: chi phí trước ngày đó không có trong sổ này.`] : []),
        ...(inputVat > 0 ? [`Kỳ này có ${inputVat.toLocaleString('vi-VN')} đ thuế GTGT đầu vào ghi ở TK 133, chưa nằm trong chi phí. Hộ nộp GTGT theo tỷ lệ % không được khấu trừ khoản này: hỏi kế toán cách ghi.`] : []),
        ...(otherIncome > 0 ? [`Kỳ này có ${otherIncome.toLocaleString('vi-VN')} đ doanh thu tài chính và thu nhập khác (TK 515, 711), chưa nằm trong doanh thu của sổ này.`] : []),
      ],
    };
  }

  // ---------- tiền ----------

  /** S2e-HKD: từng quỹ tiền mặt, tài khoản ngân hàng với số đầu kỳ, thu, chi, cuối kỳ. */
  async money(q: { from?: string; to?: string }) {
    const r = bookRange(q.from, q.to);
    const start = fromDay(r.from)!, end = nextDay(r.to);
    const [accounts, before, vouchers, { setup, saved }] = await Promise.all([
      this.prisma.cashAccount.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.cashVoucher.groupBy({ by: ['accountId', 'kind'], where: { isCancelled: false, date: { lt: start } }, _sum: { amount: true } }),
      this.prisma.cashVoucher.findMany({
        where: { isCancelled: false, date: { gte: start, lt: end } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, code: true, date: true, kind: true, category: true, description: true, amount: true, accountId: true, customer: { select: { name: true } }, supplier: { select: { name: true } } },
      }),
      this.load(Number(r.year)),
    ]);
    const kept = new Set(vouchers.slice(0, MAX_BOOK_ROWS));
    return {
      from: r.from, to: r.to, saved, setup, form: 'S2e-HKD', truncated: vouchers.length > MAX_BOOK_ROWS,
      accounts: accounts.map((a) => {
        const mine = vouchers.filter((v) => v.accountId === a.id);
        const sum = (kind: 'THU' | 'CHI') => mine.reduce((s, v) => s + (v.kind === kind ? num(v.amount) : 0), 0);
        const opening = num(a.openingBalance) + before.filter((b) => b.accountId === a.id).reduce((s, b) => s + (b.kind === 'THU' ? 1 : -1) * num(b._sum.amount), 0);
        const received = sum('THU'), paid = sum('CHI');
        return {
          id: a.id, type: a.type, name: a.name, bankName: a.bankName, accountNumber: a.accountNumber, opening, received, paid, closing: opening + received - paid,
          rows: mine.filter((v) => kept.has(v)).map((v) => ({
            date: toDay(v.date)!, id: v.id, code: v.code, description: [v.category, v.customer?.name ?? v.supplier?.name, v.description].filter(Boolean).join(' · '),
            received: v.kind === 'THU' ? num(v.amount) : 0, paid: v.kind === 'CHI' ? num(v.amount) : 0,
          })),
        };
      }).filter((a) => a.opening || a.received || a.paid),
      warnings: [] as string[],
    };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/household')
export class HouseholdBooksController {
  constructor(private readonly svc: HouseholdBooksService) {}

  @RequirePermissions('accounting.view')
  @Get('revenue')
  revenue(@Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.revenue({ from: from?.trim(), to: to?.trim() });
  }

  @RequirePermissions('accounting.view')
  @Get('income')
  income(@Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.income({ from: from?.trim(), to: to?.trim() });
  }

  @RequirePermissions('accounting.view')
  @Get('money')
  money(@Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.money({ from: from?.trim(), to: to?.trim() });
  }

  @RequirePermissions('accounting.view')
  @Get('settings/:year')
  settings(@Param('year', ParseIntPipe) year: number) {
    return this.svc.settings(year);
  }

  @RequirePermissions('accounting.manage_account')
  @Put('settings/:year')
  save(@Param('year', ParseIntPipe) year: number, @Body() dto: HouseholdSetupDto, @CurrentUser() user: AuthUser) {
    return this.svc.save(year, dto, user);
  }
}
