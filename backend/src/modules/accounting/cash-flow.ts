import { BadRequestException, Controller, Get, Injectable, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { RequirePermissions } from '../../auth/permissions.decorator.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { fromDay } from '../../common/text.js';
import { CASH_ACCOUNTS, buildStatement, classifyEntries } from './cash-flow.rules.js';
import { OtherMove, indirectItems, indirectOperating } from './cash-flow-indirect.rules.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Dòng của TK tiền và TK chi tiết tự thêm của nó. */
const CASH_LINES = CASH_ACCOUNTS.map((c) => ({ accountCode: { startsWith: c } }));
const num = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : 0);
const nextDay = (d: string) => new Date(fromDay(d)!.getTime() + 86_400_000);

/**
 * Báo cáo lưu chuyển tiền tệ (B03-DNN) từ sổ cái. Phương pháp trực tiếp phân loại các bút toán có tiền (111, 112, 113) theo tài
 * khoản đối ứng. Tiền đầu kỳ = số dư đầu năm đã nhập + biến động từ đầu năm đến trước kỳ; tiền cuối kỳ phải khớp số dư tiền trên sổ cái
 * (`check`). Khoảng ngày nằm trong một năm. Phương pháp gián tiếp chỉ khác phần hoạt động kinh doanh: đi từ lợi nhuận trước thuế, mã 20 bằng nhau.
 */
@Injectable()
export class CashFlowService {
  constructor(private readonly prisma: PrismaService) {}

  /** Số dư các TK tiền (Nợ − Có) cuối ngày `until` (hoặc trước `from` khi `exclusive`): số dư đầu năm + phát sinh từ đầu năm. */
  private async cashBalance(year: string, lt: Date): Promise<number> {
    const [ob, mv] = await Promise.all([
      this.prisma.openingBalance.findMany({ where: { OR: CASH_LINES, period: year } }),
      this.prisma.journalLine.aggregate({
        where: { OR: CASH_LINES, entry: { date: { gte: fromDay(`${year}-01-01`)!, lt } } }, _sum: { debit: true, credit: true },
      }),
    ]);
    return ob.reduce((s, o) => s + num(o.debit) - num(o.credit), 0) + num(mv._sum.debit) - num(mv._sum.credit);
  }

  async statement(from?: string, to?: string, method?: string) {
    if (method && method !== 'direct' && method !== 'indirect') throw new BadRequestException('Phương pháp phải là trực tiếp hoặc gián tiếp.');
    if (!from || !to || !DAY.test(from) || !DAY.test(to)) throw new BadRequestException('Chọn kỳ báo cáo (từ ngày – đến ngày).');
    if (from > to) throw new BadRequestException('Từ ngày phải trước đến ngày.');
    if (from.slice(0, 4) !== to.slice(0, 4)) throw new BadRequestException('Chọn khoảng trong cùng một năm (số dư đầu kỳ nhập theo năm).');
    const year = from.slice(0, 4);
    const gte = fromDay(from)!, lt = nextDay(to);

    const entries = await this.prisma.journalEntry.findMany({
      where: { date: { gte, lt }, lines: { some: { OR: CASH_LINES } } },
      select: { refType: true, refId: true, lines: { select: { accountCode: true, debit: true, credit: true } } },
    });
    // Phiếu thu tiền thanh lý tài sản cố định ghi Có 711 nhưng thuộc hoạt động đầu tư (mã số 22).
    const disposals = new Set((await this.prisma.assetDisposal.findMany({ where: { voucherId: { not: null } }, select: { voucherId: true } })).map((d) => d.voucherId));
    const cashEntries = entries.map((e) => e.lines.map((l) => ({
      accountCode: l.accountCode, debit: num(l.debit), credit: num(l.credit), indicator: e.refType === 'CashVoucher' && disposals.has(e.refId) ? '22' : undefined,
    })));
    const result = classifyEntries(cashEntries);
    const opening = await this.cashBalance(year, gte);
    const s = buildStatement(result, opening);
    const ledgerClosing = await this.cashBalance(year, lt);
    const indirect = method === 'indirect';
    const items = indirect ? [...indirectItems(indirectOperating(cashEntries, await this.otherMoves(gte, lt))), ...s.items.filter((i) => i.code > '20')] : s.items;
    return { from, to, method: indirect ? 'indirect' : 'direct', items, net: s.net, opening, closing: s.closing, check: { ledgerClosing, difference: ledgerClosing - s.closing } };
  }

  /** Phát sinh Có − Nợ của các bút toán không có dòng tiền, trừ bút toán kết chuyển (có TK 911), cộng theo loại chứng từ và tài khoản. */
  private otherMoves(gte: Date, lt: Date): Promise<OtherMove[]> {
    return this.prisma.$queryRaw<OtherMove[]>`
      WITH e AS (SELECT "id", "refType" FROM "JournalEntry" WHERE "date" >= ${gte}::date AND "date" < ${lt}::date)
      SELECT e."refType", l."accountCode", sum(l."credit" - l."debit")::float8 AS "amount" FROM e JOIN "JournalLine" l ON l."entryId" = e."id"
      WHERE NOT EXISTS (SELECT 1 FROM "JournalLine" x WHERE x."entryId" = e."id" AND (x."accountCode" LIKE '111%' OR x."accountCode" LIKE '112%' OR x."accountCode" LIKE '113%' OR x."accountCode" LIKE '911%'))
      GROUP BY 1, 2`;
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/cash-flow')
export class CashFlowController {
  constructor(private readonly svc: CashFlowService) {}

  @RequirePermissions('accounting.view')
  @Get()
  statement(@Query('from') from?: string, @Query('to') to?: string, @Query('method') method?: string) {
    return this.svc.statement(from?.trim(), to?.trim(), method?.trim() || undefined);
  }
}
