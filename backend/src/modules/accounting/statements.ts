import { BadRequestException, Controller, Get, Injectable, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { RequirePermissions } from '../../auth/permissions.decorator.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { fromDay, toDay } from '../../common/text.js';
import { BooksService } from './books.js';
import {
  IncomeInput, PositionInput, buildFinancialPosition, buildIncomeStatement, isBalanced, isMapped,
} from './statements.rules.js';
import { Moves, buildNotes } from './notes.rules.js';
import { groupMove, unmappedIncome } from './account-groups.js';
import { LoanShape, loanShape, longTermPrincipal } from './loan.rules.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const num = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : 0);
const nextDay = (d: string) => new Date(fromDay(d)!.getTime() + 86_400_000);
const BALANCE_KINDS = ['TAI_SAN', 'NO_PHAI_TRA', 'VON_CSH'];

/** Cùng ngày năm trước (29/02 → 28/02). */
export function yearBefore(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const dim = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return `${y - 1}-${String(m).padStart(2, '0')}-${String(Math.min(d, dim)).padStart(2, '0')}`;
}

/**
 * Báo cáo tài chính theo mẫu TT133, đọc từ sổ cái: B01b-DNN (tình hình tài chính tại một ngày) và B02-DNN (kết quả kinh doanh
 * trong một khoảng ngày, kèm kỳ trước = cùng khoảng năm trước). B03-DNN do CashFlowService trả. Quy tắc nằm ở statements.rules.ts.
 */
@Injectable()
export class StatementsService {
  constructor(private readonly prisma: PrismaService, private readonly books: BooksService) {}

  /** Số dư cuối kỳ (`date`) và đầu năm cho B01b-DNN / B09-DNN: số đầu năm = số dư đầu năm đã nhập; cuối kỳ = đầu năm + phát sinh đến hết `date`. */
  private async positions(date: string) {
    const year = date.slice(0, 4);
    const yearStart = `${year}-01-01`;
    const [accounts, openings, moves, ar, ap, openAr, openAp, loans] = await Promise.all([
      this.prisma.account.findMany({ where: { isDetail: true }, select: { code: true, kind: true } }),
      this.prisma.openingBalance.findMany({ where: { period: year } }),
      this.prisma.journalLine.groupBy({ by: ['accountCode'], where: { entry: { date: { gte: fromDay(yearStart)!, lt: nextDay(date) } } }, _sum: { debit: true, credit: true } }),
      this.books.partnerSummary({ code: '131', from: yearStart, to: date }),
      this.books.partnerSummary({ code: '331', from: yearStart, to: date }),
      this.books.openingSides('131', year),
      this.books.openingSides('331', year),
      this.loans(),
    ]);
    const open: Record<string, number> = {};
    for (const o of openings) open[o.accountCode] = num(o.debit) - num(o.credit);
    const net: Record<string, number> = { ...open };
    const move = new Map(moves.map((m) => [m.accountCode, num(m._sum.debit) - num(m._sum.credit)]));
    for (const [code, v] of move) net[code] = (net[code] ?? 0) + v;

    let unclosedProfit = 0;
    for (const a of accounts) {
      const v = move.get(a.code) ?? 0; // Nợ − Có trong năm
      if (a.kind === 'DOANH_THU' || a.kind === 'CHI_PHI') unclosedProfit -= v; // doanh thu: Có − Nợ; chi phí: −(Nợ − Có)
    }

    const current: PositionInput = {
      net, receivable: { debit: ar.totals.closingNo, credit: ar.totals.closingCo }, payable: { debit: ap.totals.closingNo, credit: ap.totals.closingCo }, unclosedProfit,
      longTermLoans: longTermPrincipal(loans, date),
    };
    const opening: PositionInput = { net: open, unclosedProfit: 0, receivable: openAr, payable: openAp, longTermLoans: longTermPrincipal(loans, `${Number(year) - 1}-12-31`) };
    const moveSides: Moves = Object.fromEntries(moves.map((m) => [m.accountCode, { d: num(m._sum.debit), c: num(m._sum.credit) }]));
    return { yearStart, accounts, net, current, opening, moves: moveSides };
  }

  private async loans(): Promise<LoanShape[]> {
    return (await this.prisma.loan.findMany({ where: { isCancelled: false }, include: { entries: true } })).map(loanShape);
  }

  /** Chi phí lãi vay trong khoảng ngày (TK 635): lãi trả, trừ phần đã trích trước, cộng lãi trích; null khi công ty không dùng khế ước vay. */
  private async loanInterest(from: string, to: string): Promise<number | null> {
    const [used, info] = await Promise.all([
      this.prisma.loan.count({ where: { isCancelled: false } }), this.prisma.companyInfo.findUnique({ where: { id: 1 }, select: { ledgerStartDate: true } }),
    ]);
    if (!used || !info?.ledgerStartDate) return null;
    const start = fromDay(from)!, booked = info.ledgerStartDate > start ? info.ledgerStartDate : start;
    const date = { gte: booked, lt: nextDay(to) };
    const [paid, accrued] = await Promise.all([
      this.prisma.loanEntry.aggregate({ where: { isCancelled: false, date }, _sum: { interest: true, accrued: true } }), this.prisma.loanAccrual.aggregate({ where: { date }, _sum: { amount: true } }),
    ]);
    return num(paid._sum.interest) - num(paid._sum.accrued) + num(accrued._sum.amount);
  }

  /** B01b-DNN tại ngày `date`. */
  async financialPosition(date?: string) {
    if (!date || !DAY.test(date)) throw new BadRequestException('Chọn ngày lập báo cáo.');
    const { yearStart, accounts, net, current, opening } = await this.positions(date);
    const lines = buildFinancialPosition(current, opening);
    const unmapped = accounts
      .filter((a) => BALANCE_KINDS.includes(a.kind) && !isMapped(a.code) && Math.round(net[a.code] ?? 0) !== 0)
      .map((a) => a.code);
    return { date, openingDate: yearStart, lines, balanced: isBalanced(lines), unmapped };
  }

  /** Phát sinh Nợ / Có theo tài khoản trong khoảng ngày, bỏ bút toán kết chuyển. */
  private async incomeMoves(from: string, to: string): Promise<Moves> {
    const rows = await this.prisma.journalLine.groupBy({
      by: ['accountCode'],
      where: { entry: { source: { not: 'CLOSING' }, date: { gte: fromDay(from)!, lt: nextDay(to) } } },
      _sum: { debit: true, credit: true },
    });
    return Object.fromEntries(rows.map((r) => [r.accountCode, { d: num(r._sum.debit), c: num(r._sum.credit) }]));
  }

  /** B09-DNN tại ngày `date`: số liệu mục V (cuối kỳ | đầu năm) và VI (từ đầu năm | cùng kỳ năm trước). */
  async notes(date?: string) {
    if (!date || !DAY.test(date)) throw new BadRequestException('Chọn ngày lập báo cáo.');
    const { yearStart, current, opening, moves } = await this.positions(date);
    const [paidRows, income, incomePrior, info] = await Promise.all([
      this.prisma.journalLine.groupBy({
        by: ['accountCode'],
        where: { accountCode: { startsWith: '333' }, entry: { source: 'CASH_VOUCHER', date: { gte: fromDay(yearStart)!, lt: nextDay(date) } } },
        _sum: { debit: true },
      }),
      this.incomeMoves(yearStart, date),
      this.incomeMoves(yearBefore(yearStart), yearBefore(date)),
      this.prisma.companyInfo.findUnique({ where: { id: 1 }, select: { ledgerStartDate: true, costingMethod: true } }),
    ]);
    const paid = Object.fromEntries(paidRows.map((r) => [r.accountCode, num(r._sum.debit)]));
    const { balance, income: incomeNotes } = buildNotes({ current, opening, moves, paid, income, incomePrior });
    return { date, yearStart, ledgerStartDate: toDay(info?.ledgerStartDate ?? null), costingMethod: info?.costingMethod ?? 'TUC_THOI', balance, income: incomeNotes };
  }

  /** Các chỉ tiêu gốc của B02, gộp theo đầu số hiệu TK để TK chi tiết tự thêm (6421…) cũng được tính. */
  private incomeInput(moves: Moves): IncomeInput {
    const revenue = (code: string) => { const m = groupMove(moves, code); return m.c - m.d; };
    const expense = (code: string) => { const m = groupMove(moves, code); return m.d - m.c; };
    return {
      revenue: revenue('511'), deductions: expense('521'), cogs: expense('632'), financeIncome: revenue('515'), financeExpense: expense('635'),
      management: expense('641') + expense('642'), otherIncome: revenue('711'), otherExpense: expense('811'), incomeTax: expense('821'),
    };
  }

  /** B02-DNN cho khoảng ngày, bỏ bút toán kết chuyển, kèm kỳ trước (cùng khoảng năm trước). */
  async incomeStatement(from?: string, to?: string) {
    if (!from || !to || !DAY.test(from) || !DAY.test(to)) throw new BadRequestException('Chọn kỳ báo cáo (từ ngày – đến ngày).');
    if (from > to) throw new BadRequestException('Từ ngày phải trước đến ngày.');
    const priorFrom = yearBefore(from);
    const priorTo = yearBefore(to);
    const [current, prior, accounts, interest, priorInterest] = await Promise.all([
      this.incomeMoves(from, to), this.incomeMoves(priorFrom, priorTo),
      this.prisma.account.findMany({ where: { kind: { in: ['DOANH_THU', 'CHI_PHI'] } }, select: { code: true, kind: true } }),
      this.loanInterest(from, to), this.loanInterest(priorFrom, priorTo),
    ]);
    return {
      from, to, priorFrom, priorTo,
      lines: buildIncomeStatement({ ...this.incomeInput(current), loanInterest: interest }, { ...this.incomeInput(prior), loanInterest: priorInterest }),
      unmapped: unmappedIncome(accounts, current),
    };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/statements')
export class StatementsController {
  constructor(private readonly svc: StatementsService) {}

  @RequirePermissions('accounting.view')
  @Get('financial-position')
  financialPosition(@Query('date') date?: string) {
    return this.svc.financialPosition(date?.trim());
  }

  @RequirePermissions('accounting.view')
  @Get('notes')
  notes(@Query('date') date?: string) {
    return this.svc.notes(date?.trim());
  }

  @RequirePermissions('accounting.view')
  @Get('income-statement')
  incomeStatement(@Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.incomeStatement(from?.trim(), to?.trim());
  }
}
