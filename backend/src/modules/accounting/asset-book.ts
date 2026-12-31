// Sổ tài sản cố định theo mẫu Thông tư 133: S09-DNN (cả công ty, một năm), S10-DNN (từng nơi sử dụng, gồm công cụ dụng cụ), S11-DNN (thẻ từng tài sản).
// Chỉ đọc từ tài sản, khấu hao, điều chuyển, điều chỉnh, thanh lý đã ghi; không sinh bút toán.
import { BadRequestException, Controller, Get, Injectable, NotFoundException, Param, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { RequirePermissions } from '../../auth/permissions.decorator.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { monthlyOf } from './asset-adjustment.rules.js';
import { valueOf } from './asset-adjustments.js';
import { PlaceItem, placeBooks, valueOn } from './asset-book.rules.js';
import { TRANSFER_ORDER, placeAt } from './asset-place.js';

const LIVE = { isCancelled: false } as const;
const KIND_TEXT = { NANG_CAP: 'Nâng cấp', DANH_GIA_LAI: 'Đánh giá lại' } as const;

function yearRange(raw: string | undefined) {
  const today = vnDay(), year = raw?.trim() || today.slice(0, 4);
  if (!/^(19|20)\d{2}$/.test(year)) throw new BadRequestException('Năm không hợp lệ.');
  if (year > today.slice(0, 4)) throw new BadRequestException('Chọn năm không sau năm nay.');
  const end = `${year}-12-31`;
  return { year: Number(year), from: `${year}-01-01`, to: end > today ? today : end, before: `${Number(year) - 1}-12-31` };
}

@Injectable()
export class AssetBookService {
  constructor(private readonly prisma: PrismaService) {}

  private assets(id?: string) {
    return this.prisma.fixedAsset.findMany({
      where: id ? { id } : {}, orderBy: [{ usageStartDate: 'asc' }, { code: 'asc' }],
      include: {
        depreciations: { select: { period: true, amount: true }, orderBy: { period: 'asc' } }, disposals: { where: LIVE, include: { voucher: { select: { code: true } } } },
        transfers: { where: LIVE, orderBy: TRANSFER_ORDER }, adjustments: { where: LIVE, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] },
      },
    });
  }

  private facts(a: Awaited<ReturnType<AssetBookService['assets']>>[number]) {
    const d = a.disposals[0];
    return {
      now: { cost: a.cost.toNumber(), accumulated: a.accumulated.toNumber() }, start: toDay(a.usageStartDate)!,
      charges: a.depreciations.map((x) => ({ period: x.period, amount: x.amount.toNumber() })),
      changes: a.adjustments.map((x) => ({
        date: toDay(x.date)!, code: x.code, reason: `${KIND_TEXT[x.kind]}: ${x.reason}`, at: x.createdAt.getTime(),
        fromCost: x.fromCost.toNumber(), toCost: x.toCost.toNumber(), fromAccumulated: x.fromAccumulated.toNumber(), toAccumulated: x.toAccumulated.toNumber(),
      })),
      disposal: d ? { date: toDay(d.date)!, code: d.voucher?.code ?? null, reason: d.reason } : null,
    };
  }

  /** S09-DNN: biến động nguyên giá, hao mòn trong năm của từng tài sản và đối chiếu TK 211, 214. */
  async year(raw?: string) {
    const { year, from, to, before } = yearRange(raw);
    const rows = (await this.assets()).flatMap((a) => {
      const f = this.facts(a);
      if (f.start > to || (f.disposal && f.disposal.date < from)) return [];
      const isNew = f.start >= from, gone = !!f.disposal && f.disposal.date <= to;
      const first = valueOn(f.now, f.changes, f.charges, before), last = valueOn(f.now, f.changes, f.charges, to);
      const inYear = f.changes.filter((c) => c.date >= from && c.date <= to);
      const depreciation = f.charges.filter((c) => c.period.startsWith(`${year}-`) && c.period <= to.slice(0, 7)).reduce((s, c) => s + c.amount, 0);
      // Tỷ lệ khấu hao theo mức tháng đang áp dụng cuối kỳ: đã nâng cấp, đánh giá lại sau kỳ này thì lấy mức trước lần đó.
      const later = a.adjustments.find((x) => toDay(x.date)! > to);
      const level = later ? { ...valueOf(a), cost: later.fromCost.toNumber(), depreciationBase: later.previousBase?.toNumber() ?? null, depreciationMonths: later.previousMonths } : valueOf(a);
      return [{
        id: a.id, code: a.code, name: a.name, department: placeAt(a, a.transfers, to).department, usageStartDate: f.start, isNew,
        firstCost: first.cost, firstAccumulated: first.accumulated,
        rate: last.cost ? Math.round((monthlyOf(level) * 12 * 10_000) / last.cost) / 100 : 0, depreciation,
        lastCost: last.cost, lastAccumulated: last.accumulated,
        changes: inYear.map((c) => ({ date: c.date, code: c.code, reason: c.reason, cost: c.toCost - c.fromCost, accumulated: c.toAccumulated - c.fromAccumulated })),
        disposal: gone ? f.disposal : null,
      }];
    });
    const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0);
    const closing = { cost: sum((r) => (r.disposal ? 0 : r.lastCost)), accumulated: sum((r) => (r.disposal ? 0 : r.lastAccumulated)) };
    const opening = { cost: sum((r) => (r.isNew ? 0 : r.firstCost)), accumulated: sum((r) => (r.isNew ? 0 : r.firstAccumulated)) };
    return { year, from, to, rows, opening, closing, ledger: await this.ledger(year, from, to, closing) };
  }

  private async ledger(year: number, from: string, to: string, closing: { cost: number; accumulated: number }) {
    const company = await this.prisma.companyInfo.findUnique({ where: { id: 1 }, select: { ledgerStartDate: true } });
    const start = toDay(company?.ledgerStartDate ?? null);
    if (!start || start > to) return [];
    const [open, moved] = await Promise.all([
      this.prisma.openingBalance.findMany({ where: { period: String(year) } }),
      this.prisma.journalLine.groupBy({ by: ['accountCode'], where: { entry: { date: { gte: fromDay(from)!, lte: fromDay(to)! } } }, _sum: { debit: true, credit: true } }),
    ]);
    const net = (code: string) => open.filter((o) => o.accountCode.startsWith(code)).reduce((s, o) => s + o.debit.toNumber() - o.credit.toNumber(), 0)
      + moved.filter((m) => m.accountCode.startsWith(code)).reduce((s, m) => s + (m._sum.debit?.toNumber() ?? 0) - (m._sum.credit?.toNumber() ?? 0), 0);
    return [{ account: '211', book: closing.cost, ledger: net('211') }, { account: '214', book: closing.accumulated, ledger: -net('214') }]
      .map((l) => ({ ...l, difference: l.book - l.ledger }));
  }

  /** S10-DNN: tài sản cố định và công cụ dụng cụ ở từng bộ phận. */
  async places(raw?: string) {
    const { year, from, to } = yearRange(raw);
    const [assets, tools] = await Promise.all([
      this.assets(),
      this.prisma.prepaidItem.findMany({ orderBy: { code: 'asc' }, include: { transfers: { where: LIVE, orderBy: TRANSFER_ORDER }, writeOffs: { where: LIVE } } }),
    ]);
    const moves = (list: { date: Date; createdAt: Date; code: string; fromDepartment: string | null; toDepartment: string; reason: string | null }[]) => list.map((t) => ({
      type: 'move' as const, date: toDay(t.date)!, at: t.createdAt.getTime(), code: t.code, from: t.fromDepartment, to: t.toDepartment, reason: t.reason,
    }));
    const items: PlaceItem[] = [
      ...assets.map((a): PlaceItem => {
        const f = this.facts(a);
        return {
          code: a.code, name: a.name, department: a.department, cost: f.now.cost, quantity: 1, start: f.start, end: f.disposal ? { date: f.disposal.date, reason: `Thanh lý: ${f.disposal.reason}` } : null,
          events: [...moves(a.transfers), ...f.changes.map((c) => ({ type: 'change' as const, date: c.date, at: c.at, code: c.code, quantity: 0, amount: c.toCost - c.fromCost, reason: c.reason }))],
        };
      }),
      ...tools.map((t): PlaceItem => {
        const whole = t.writeOffs.find((w) => w.quantity === null);
        return {
          code: t.code, name: t.name, department: t.department, cost: t.cost.toNumber(), quantity: t.quantity, start: toDay(t.startDate)!,
          end: whole ? { date: toDay(whole.date)!, reason: `Ghi giảm: ${whole.reason}` } : null,
          events: [...moves(t.transfers), ...t.writeOffs.filter((w) => w.quantity !== null).map((w) => ({
            type: 'change' as const, date: toDay(w.date)!, at: w.createdAt.getTime(), code: '', quantity: -w.quantity!, amount: -w.costOff.toNumber(), reason: `Ghi giảm: ${w.reason}`,
          }))],
        };
      }),
    ];
    return { year, from, to, books: placeBooks(items, from, to) };
  }

  /** S11-DNN: nguyên giá hình thành thế nào và hao mòn từng năm, đến nay. */
  async card(id: string) {
    const [a] = await this.assets(id);
    if (!a) throw new NotFoundException('Không tìm thấy tài sản.');
    const f = this.facts(a), origin = valueOn(f.now, f.changes, f.charges, '0000-00-00');
    const years = new Map<string, number>();
    for (const c of f.charges) years.set(c.period.slice(0, 4), (years.get(c.period.slice(0, 4)) ?? 0) + c.amount);
    for (const c of f.changes) if (c.toAccumulated !== c.fromAccumulated) years.set(c.date.slice(0, 4), (years.get(c.date.slice(0, 4)) ?? 0) + c.toAccumulated - c.fromAccumulated);
    let total = origin.accumulated;
    return {
      id: a.id, code: a.code, name: a.name, department: a.department, usageStartDate: f.start, usefulLifeMonths: a.usefulLifeMonths, note: a.note,
      costs: [{ date: f.start, code: null, reason: 'Nguyên giá ban đầu', cost: origin.cost }, ...f.changes.filter((c) => c.toCost !== c.fromCost).map((c) => ({ date: c.date, code: c.code, reason: c.reason, cost: c.toCost - c.fromCost }))],
      openingAccumulated: origin.accumulated,
      years: [...years].sort(([x], [y]) => x.localeCompare(y)).map(([year, amount]) => ({ year, amount, total: (total += amount) })),
      disposal: f.disposal,
    };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/asset-book')
export class AssetBookController {
  constructor(private readonly svc: AssetBookService) {}

  @RequirePermissions('accounting.view')
  @Get()
  year(@Query('year') year?: string) {
    return this.svc.year(year);
  }

  @RequirePermissions('accounting.view')
  @Get('places')
  places(@Query('year') year?: string) {
    return this.svc.places(year);
  }

  @RequirePermissions('accounting.view')
  @Get('cards/:id')
  card(@Param('id') id: string) {
    return this.svc.card(id);
  }
}
