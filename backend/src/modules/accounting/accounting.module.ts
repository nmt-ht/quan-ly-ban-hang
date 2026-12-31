import {
  BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, Module, NotFoundException, Param, Post, Query, UseGuards,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsNumber, IsOptional, IsString, Matches, Min, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { documentDay } from '../../common/period-lock.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { groupMove, unmappedIncome } from './account-groups.js';
import { PayablesService } from '../purchasing/payables.service.js';
import { AssetTransfersController, AssetTransfersService } from './asset-transfers.js';
import { AssetAdjustmentsController, AssetAdjustmentsService } from './asset-adjustments.js';
import { AssetBookController, AssetBookService } from './asset-book.js';
import { AssetCountsController, AssetCountsService } from './asset-counts.js';
import { ToolTransfersController, ToolTransfersService } from './tool-transfers.js';
import { ToolCountsController, ToolCountsService } from './tool-counts.js';
import { BudgetController, BudgetService } from './budget.js';
import { FinancialRatiosController, FinancialRatiosService } from './financial-ratios.js';
import { LedgerService } from './ledger.service.js';
import { FixedAssetsController, FixedAssetsService } from './fixed-assets.js';
import { PrepaidItemsController, PrepaidItemsService } from './prepaid-items.js';
import { ProductionAccountingService, ProductionCostsController, ProductionCostsService } from './production-accounting.js';
import { InsuranceController, InsuranceService } from './insurance.js';
import { EmployeesController, PayrollController, PayrollService } from './payroll.js';
import { PieceworkController, TimesheetsController, TimesheetsService } from './timesheets.js';
import { CostAllocationsController, CostAllocationsService } from './cost-allocations.js';
import { BooksController, BooksService, yearOf } from './books.js';
import { VatController, VatService } from './vat.js';
import { CashFlowController, CashFlowService } from './cash-flow.js';
import { PeriodClosingController, PeriodClosingService } from './period-closing.js';
import { CorporateTaxController, CorporateTaxService } from './corporate-tax.js';
import { StatementsController, StatementsService } from './statements.js';
import { StockBookController, StockBookService } from './stock-book.js';
import { HouseholdBooksController, HouseholdBooksService } from './household-books.js';
import { CostingController, CostingService } from './costing.js';
import { PartnerOpeningsController, PartnerOpeningsService } from './partner-openings.js';
import { AccountsController, AccountsService } from './accounts.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const num = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : 0);
const periodRange = (period: string) => ({ start: fromDay(`${period}-01-01`)!, end: fromDay(`${Number(period) + 1}-01-01`)! });

// ---------- DTOs ----------
class ManualLineDto {
  @Text(10) accountCode!: string;
  @IsNumber() @Min(0) debit = 0;
  @IsNumber() @Min(0) credit = 0;
  @OptionalText(200) description?: string;
}
class ManualEntryDto {
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @OptionalText(300) description?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => ManualLineDto) lines!: ManualLineDto[];
}
class OpeningRowDto {
  @Text(10) accountCode!: string;
  @IsNumber() @Min(0) debit = 0;
  @IsNumber() @Min(0) credit = 0;
}
class OpeningBalancesDto {
  @Matches(/^\d{4}$/, { message: 'Kỳ phải là năm, ví dụ 2026' }) period!: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => OpeningRowDto) rows!: OpeningRowDto[];
}
class LedgerSettingsDto {
  @IsOptional() @IsString() ledgerStartDate?: string | null; // 'YYYY-MM-DD' để bật, '' hoặc null để tắt
}

@Injectable()
export class AccountingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  accounts() {
    return this.prisma.account.findMany({ orderBy: { code: 'asc' } });
  }

  async settings() {
    const c = await this.prisma.companyInfo.findUnique({ where: { id: 1 }, select: { ledgerStartDate: true } });
    return { ledgerStartDate: toDay(c?.ledgerStartDate ?? null) };
  }

  async setSettings(dto: LedgerSettingsDto) {
    const d = dto.ledgerStartDate && DAY.test(dto.ledgerStartDate) ? fromDay(dto.ledgerStartDate) : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.companyInfo.update({ where: { id: 1 }, data: { ledgerStartDate: d } });
      await this.audit.log(tx, { action: 'accounting.settings', entityType: 'CompanyInfo', entityId: '1', summary: `Ngày bật sổ kế toán: ${d ? toDay(d) : 'tắt'}` });
    });
    return this.settings();
  }

  /** Sổ nhật ký chung: bút toán + các dòng, theo khoảng ngày (mặc định toàn bộ, mới nhất trước). */
  async journal(from?: string, to?: string) {
    const where: Prisma.JournalEntryWhereInput = {};
    if (from || to) where.date = { ...(from ? { gte: fromDay(from)! } : {}), ...(to ? { lt: new Date(fromDay(to)!.getTime() + 86_400_000) } : {}) };
    const entries = await this.prisma.journalEntry.findMany({
      where, orderBy: [{ date: 'desc' }, { code: 'desc' }], take: 500,
      include: { lines: { include: { account: { select: { name: true } } } } },
    });
    return entries.map((e) => ({
      id: e.id, code: e.code, date: toDay(e.date), description: e.description, source: e.source, isReversal: e.isReversal,
      lines: e.lines.map((l) => ({ accountCode: l.accountCode, accountName: l.account.name, debit: num(l.debit), credit: num(l.credit), description: l.description })),
    }));
  }

  /** Sổ cái một tài khoản + số dư luỹ kế. */
  async ledgerOf(code: string, period: string) {
    const account = await this.prisma.account.findUnique({ where: { code } });
    if (!account) throw new NotFoundException('Tài khoản không tồn tại.');
    const ob = await this.prisma.openingBalance.findUnique({ where: { accountCode_period: { accountCode: code, period } } });
    const openNo = num(ob?.debit), openCo = num(ob?.credit);
    const { start, end } = periodRange(period);
    const rows = await this.prisma.journalLine.findMany({
      where: { accountCode: code, entry: { date: { gte: start, lt: end } } },
      include: { entry: { select: { code: true, date: true, description: true } } },
      orderBy: [{ entry: { date: 'asc' } }, { entryId: 'asc' }],
    });
    let bal = account.normalSide === 'NO' ? openNo - openCo : openCo - openNo;
    const items = rows.map((r) => {
      const debit = num(r.debit), credit = num(r.credit);
      bal += account.normalSide === 'NO' ? debit - credit : credit - debit;
      return { date: toDay(r.entry.date), code: r.entry.code, description: r.entry.description, debit, credit, balance: bal };
    });
    return { account, openingNo: openNo, openingCo: openCo, period, rows: items };
  }

  /** Bảng cân đối số phát sinh của kỳ. */
  async trialBalance(period: string) {
    const { start, end } = periodRange(period);
    const [accounts, movements, openings] = await Promise.all([
      this.prisma.account.findMany({ where: { isDetail: true }, orderBy: { code: 'asc' } }),
      this.prisma.journalLine.groupBy({ by: ['accountCode'], where: { entry: { date: { gte: start, lt: end } } }, _sum: { debit: true, credit: true } }),
      this.prisma.openingBalance.findMany({ where: { period } }),
    ]);
    const mv = new Map(movements.map((m) => [m.accountCode, { d: num(m._sum.debit), c: num(m._sum.credit) }]));
    const ob = new Map(openings.map((o) => [o.accountCode, { d: num(o.debit), c: num(o.credit) }]));
    const tot = { od: 0, oc: 0, pd: 0, pc: 0, cd: 0, cc: 0 };
    const data = [];
    for (const a of accounts) {
      const o = ob.get(a.code) ?? { d: 0, c: 0 };
      const m = mv.get(a.code) ?? { d: 0, c: 0 };
      const net = (a.normalSide === 'NO' ? o.d - o.c : o.c - o.d) + (a.normalSide === 'NO' ? m.d - m.c : m.c - m.d);
      let cd = 0, cc = 0;
      if (a.normalSide === 'NO') { if (net >= 0) cd = net; else cc = -net; } else { if (net >= 0) cc = net; else cd = -net; }
      if (o.d || o.c || m.d || m.c || cd || cc) {
        data.push({ code: a.code, name: a.name, openingNo: o.d, openingCo: o.c, debit: m.d, credit: m.c, closingNo: cd, closingCo: cc });
        tot.od += o.d; tot.oc += o.c; tot.pd += m.d; tot.pc += m.c; tot.cd += cd; tot.cc += cc;
      }
    }
    return { period, rows: data, totals: tot };
  }

  /**
   * Gộp số liệu kỳ: phát sinh Nợ/Có và số dư đầu kỳ theo từng TK. `revenue` / `expense` bỏ qua bút toán kết chuyển (source
   * CLOSING) nên báo cáo kết quả kinh doanh vẫn đủ số liệu sau khi kết chuyển; `closing` và `unclosedProfit` tính cả bút toán
   * kết chuyển: lãi lỗ đã kết chuyển nằm ở 421, phần chưa kết chuyển còn ở các TK doanh thu, chi phí.
   */
  private async periodMaps(period: string) {
    const { start, end } = periodRange(period);
    const inYear = { date: { gte: start, lt: end } };
    const [accounts, movements, operating, openings] = await Promise.all([
      this.prisma.account.findMany({ where: { isDetail: true } }),
      this.prisma.journalLine.groupBy({ by: ['accountCode'], where: { entry: inYear }, _sum: { debit: true, credit: true } }),
      this.prisma.journalLine.groupBy({ by: ['accountCode'], where: { entry: { ...inYear, source: { not: 'CLOSING' } } }, _sum: { debit: true, credit: true } }),
      this.prisma.openingBalance.findMany({ where: { period } }),
    ]);
    const all = new Map(movements.map((m) => [m.accountCode, { d: num(m._sum.debit), c: num(m._sum.credit) }]));
    const mv = new Map(operating.map((m) => [m.accountCode, { d: num(m._sum.debit), c: num(m._sum.credit) }]));
    const ob = new Map(openings.map((o) => [o.accountCode, { d: num(o.debit), c: num(o.credit) }]));
    const sideOf = new Map(accounts.map((a) => [a.code, a.normalSide]));
    // Net phát sinh theo chiều doanh thu (Có−Nợ) / chi phí (Nợ−Có)
    const operatingMoves = Object.fromEntries(mv);
    const revenue = (code: string) => { const m = groupMove(operatingMoves, code); return m.c - m.d; };
    const expense = (code: string) => { const m = groupMove(operatingMoves, code); return m.d - m.c; };
    // Lãi lỗ còn nằm ở các TK doanh thu, chi phí (chưa kết chuyển sang 421)
    const unclosedProfit = accounts.reduce((s, a) => {
      const m = all.get(a.code) ?? { d: 0, c: 0 };
      return a.kind === 'DOANH_THU' ? s + m.c - m.d : a.kind === 'CHI_PHI' ? s - (m.d - m.c) : s;
    }, 0);
    // Số dư cuối kỳ của TK và các TK chi tiết tự thêm của nó, theo chiều số dư thường của TK chuẩn
    const [openAll, moveAll] = [Object.fromEntries(ob), Object.fromEntries(all)];
    const closing = (code: string) => {
      const side = sideOf.get(code); if (!side) return 0;
      const o = groupMove(openAll, code); const m = groupMove(moveAll, code);
      return (side === 'NO' ? o.d - o.c : o.c - o.d) + (side === 'NO' ? m.d - m.c : m.c - m.d);
    };
    return { revenue, expense, closing, unclosedProfit, unmapped: unmappedIncome(accounts, operatingMoves) };
  }

  /** Báo cáo Kết quả hoạt động kinh doanh (B02-DNN, TT133). */
  async incomeStatement(period: string) {
    const { revenue, expense, unmapped } = await this.periodMaps(period);
    const doanhThu = revenue('511');
    // Các khoản giảm trừ doanh thu (521: chiết khấu thương mại, hàng bán bị trả lại, giảm giá hàng bán).
    const giamTru = expense('521');
    const doanhThuThuan = doanhThu - giamTru;
    const giaVon = expense('632');
    const loiNhuanGop = doanhThuThuan - giaVon;
    const dtTaiChinh = revenue('515');
    const cpTaiChinh = expense('635');
    const cpQuanLy = expense('642') + expense('641'); // TT133 gộp chi phí bán hàng và quản lý vào một chỉ tiêu
    const lnThuan = loiNhuanGop + dtTaiChinh - cpTaiChinh - cpQuanLy;
    const thuNhapKhac = revenue('711');
    const chiPhiKhac = expense('811');
    const lnKhac = thuNhapKhac - chiPhiKhac;
    const lnTruocThue = lnThuan + lnKhac;
    const thueTNDN = expense('821');
    const lnSauThue = lnTruocThue - thueTNDN;
    const items = [
      { label: '1. Doanh thu bán hàng và cung cấp dịch vụ', amount: doanhThu },
      { label: '- Các khoản giảm trừ doanh thu', amount: giamTru },
      { label: '2. Doanh thu thuần', amount: doanhThuThuan, strong: true },
      { label: '3. Giá vốn hàng bán', amount: giaVon },
      { label: '4. Lợi nhuận gộp', amount: loiNhuanGop, strong: true },
      { label: '5. Doanh thu hoạt động tài chính', amount: dtTaiChinh },
      { label: '6. Chi phí tài chính', amount: cpTaiChinh },
      { label: '7. Chi phí quản lý kinh doanh', amount: cpQuanLy },
      { label: '8. Lợi nhuận thuần từ hoạt động kinh doanh', amount: lnThuan, strong: true },
      { label: '9. Thu nhập khác', amount: thuNhapKhac },
      { label: '10. Chi phí khác', amount: chiPhiKhac },
      { label: '11. Lợi nhuận khác', amount: lnKhac },
      { label: '12. Tổng lợi nhuận kế toán trước thuế', amount: lnTruocThue, strong: true },
      { label: '13. Chi phí thuế thu nhập doanh nghiệp', amount: thueTNDN },
      { label: '14. Lợi nhuận sau thuế TNDN', amount: lnSauThue, strong: true },
    ];
    return { period, items, profitAfterTax: lnSauThue, unmapped };
  }

  /** Bảng cân đối kế toán (B01-DNN, TT133) — rút gọn theo các TK đang dùng. */
  async balanceSheet(period: string) {
    const { closing, unclosedProfit } = await this.periodMaps(period);
    const assets = [
      { label: 'Tiền (111, 112, 113)', amount: closing('111') + closing('112') + closing('113') },
      { label: 'Phải thu của khách hàng (131)', amount: closing('131') },
      { label: 'Tạm ứng (141)', amount: closing('141') },
      { label: 'Tài sản thiếu chờ xử lý (1381)', amount: closing('1381') },
      { label: 'Thuế GTGT được khấu trừ (133)', amount: closing('133') },
      { label: 'Hàng tồn kho (152,153,154,155,156)', amount: ['152', '153', '154', '155', '156'].reduce((s, c) => s + closing(c), 0) },
      { label: 'Tài sản cố định (211 − 214)', amount: closing('211') - closing('214') },
      { label: 'Chi phí trả trước (242)', amount: closing('242') },
    ];
    const resources = [
      { label: 'Phải trả người bán (331)', amount: closing('331') },
      { label: 'Thuế và các khoản phải nộp NN (3331, 3332, 3333, 3334, 3335, 3338)', amount: ['3331', '3332', '3333', '3334', '3335', '3338'].reduce((s, c) => s + closing(c), 0) },
      { label: 'Chi phí phải trả (335)', amount: closing('335') },
      { label: 'Phải trả người lao động (334)', amount: closing('334') },
      { label: 'Phải trả, phải nộp khác (3381, 3382, 3383, 3384, 3385)', amount: ['3381', '3382', '3383', '3384', '3385'].reduce((s, c) => s + closing(c), 0) },
      { label: 'Doanh thu chưa thực hiện (3387)', amount: closing('3387') },
      { label: 'Vay và nợ thuê tài chính (341)', amount: closing('341') },
      { label: 'Vốn đầu tư của chủ sở hữu (411)', amount: closing('411') },
      { label: 'Lợi nhuận sau thuế chưa phân phối (421)', amount: closing('421') + unclosedProfit },
    ];
    const totalAssets = assets.reduce((s, a) => s + a.amount, 0);
    const totalResources = resources.reduce((s, r) => s + r.amount, 0);
    return { period, assets, resources, totalAssets, totalResources, balanced: Math.round(totalAssets - totalResources) === 0 };
  }

  async openingBalances(period: string) {
    const [accounts, existing] = await Promise.all([
      this.prisma.account.findMany({ where: { isDetail: true }, orderBy: { code: 'asc' } }),
      this.prisma.openingBalance.findMany({ where: { period } }),
    ]);
    const by = new Map(existing.map((o) => [o.accountCode, o]));
    return {
      period,
      rows: accounts.map((a) => ({ code: a.code, name: a.name, kind: a.kind, normalSide: a.normalSide, debit: num(by.get(a.code)?.debit), credit: num(by.get(a.code)?.credit) })),
    };
  }

  async saveOpeningBalances(dto: OpeningBalancesDto, _user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      const carriedFrom = Number(dto.period) - 1;
      if (await tx.fiscalYearClose.findUnique({ where: { year: carriedFrom } })) {
        throw new BadRequestException(`Số dư đầu năm ${dto.period} lấy từ cuối năm ${carriedFrom} đã đóng sổ. Mở lại năm ${carriedFrom} nếu cần sửa.`);
      }
      await this.assertPartnerTotals(tx, dto);
      for (const r of dto.rows) {
        await tx.openingBalance.upsert({
          where: { accountCode_period: { accountCode: r.accountCode, period: dto.period } },
          update: { debit: r.debit, credit: r.credit },
          create: { accountCode: r.accountCode, period: dto.period, debit: r.debit, credit: r.credit },
        });
      }
      await this.audit.log(tx, { action: 'accounting.opening', entityType: 'OpeningBalance', entityId: dto.period, summary: `Cập nhật số dư đầu kỳ ${dto.period}` });
    });
    return this.openingBalances(dto.period);
  }

  /** TK 131 / 331 đã nhập số dư theo đối tượng: không cho sửa số tổng khác tổng các đối tượng (dòng không đổi thì bỏ qua). */
  private async assertPartnerTotals(tx: Prisma.TransactionClient, dto: OpeningBalancesDto) {
    const [partners, saved] = await Promise.all([
      tx.partnerOpeningBalance.groupBy({ by: ['accountCode'], where: { period: dto.period }, _sum: { debit: true, credit: true } }),
      tx.openingBalance.findMany({ where: { period: dto.period } }),
    ]);
    for (const p of partners) {
      const r = dto.rows.find((x) => x.accountCode === p.accountCode);
      const old = saved.find((x) => x.accountCode === p.accountCode);
      if (!r || (r.debit === num(old?.debit) && r.credit === num(old?.credit))) continue;
      if (Math.round(r.debit - r.credit) === Math.round(num(p._sum.debit) - num(p._sum.credit))) continue;
      const who = p.accountCode === '131' ? 'khách hàng' : 'nhà cung cấp';
      throw new BadRequestException(`Số dư đầu kỳ TK ${p.accountCode} đã nhập theo từng ${who}: dư Nợ ${vnd(num(p._sum.debit))}, dư Có ${vnd(num(p._sum.credit))}. Sửa ở mục theo ${who}, không sửa số tổng ở đây.`);
    }
  }

  /** Các TK Nợ / Có của một chứng từ, để in lên chứng từ. Bút toán đảo không tính. */
  async documentAccounts(refType: string, refId: string) {
    const lines = await this.prisma.journalLine.findMany({ where: { entry: { refType, refId, isReversal: false } }, select: { accountCode: true, debit: true, credit: true } });
    const codes = (side: 'debit' | 'credit') => [...new Set(lines.filter((l) => l[side].toNumber() > 0).map((l) => l.accountCode))].sort();
    return { debit: codes('debit'), credit: codes('credit') };
  }

  async createManual(dto: ManualEntryDto, user: AuthUser) {
    const id = await this.prisma.$transaction(async (tx) => {
      await documentDay(tx, dto.date, 'Bút toán');
      const entryId = await this.ledger.postEntry(tx, {
        date: dto.date, description: dto.description ?? null, source: 'MANUAL', createdById: user.id,
        lines: dto.lines.map((l) => ({ accountCode: l.accountCode, debit: l.debit, credit: l.credit, description: l.description ?? null })),
      });
      const total = dto.lines.reduce((s, l) => s + (l.debit || 0), 0);
      const e = await tx.journalEntry.findUnique({ where: { id: entryId }, select: { code: true } });
      await this.audit.log(tx, { action: 'journal.create', entityType: 'JournalEntry', entityId: entryId, entityCode: e!.code, summary: `Nhập bút toán ${e!.code}: ${vnd(total)}${dto.description ? ` · ${dto.description}` : ''}` });
      return entryId;
    });
    return { id };
  }

  async reverse(id: string, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      const entry = await tx.journalEntry.findUnique({ where: { id }, include: { lines: true } });
      if (!entry) throw new NotFoundException('Không tìm thấy bút toán.');
      if (entry.isReversal) throw new NotFoundException('Không thể đảo một bút toán đảo.');
      if (entry.source === 'CIT') throw new BadRequestException('Bút toán thuế TNDN không đảo riêng lẻ được: dùng Huỷ ở Kế toán › Thuế TNDN.');
      if (entry.source === 'CLOSING') throw new BadRequestException('Bút toán kết chuyển không đảo riêng lẻ được: dùng Huỷ kết chuyển ở Kế toán › Kết chuyển cuối kỳ.');
      if (entry.source === 'ADVANCE') throw new BadRequestException('Bút toán quyết toán tạm ứng không đảo riêng lẻ được: huỷ lần quyết toán ở Quỹ › Tạm ứng nhân viên.');
      if (entry.source === 'ASSET') throw new BadRequestException('Bút toán ghi giảm, nâng cấp, đánh giá lại tài sản và công cụ dụng cụ không đảo riêng lẻ được: huỷ ở Kế toán › Tài sản cố định hoặc Công cụ dụng cụ.');
      if (entry.refType === 'CashTransfer') throw new BadRequestException('Bút toán này thuộc một lần bán ngoại tệ: huỷ ở Thu, chi tiền › Chuyển tiền nội bộ.');
      if (entry.refType === 'FxDifference' || entry.refType === 'FxRevaluation') throw new BadRequestException('Bút toán chênh lệch tỷ giá không đảo riêng lẻ được: huỷ phiếu thu chi hoặc lần đánh giá lại ở Kế toán › Ngoại tệ.');
      if (entry.source === 'LOAN') throw new BadRequestException('Bút toán lãi vay không đảo riêng lẻ được: huỷ trích lãi hoặc huỷ lần trả nợ ở Kế toán › Khế ước vay.');
      if (entry.source === 'DEFERRED') throw new BadRequestException('Bút toán doanh thu nhận trước không đảo riêng lẻ được: huỷ ở Kế toán › Doanh thu nhận trước.');
      if (entry.source === 'ASSEMBLY') throw new BadRequestException('Bút toán lắp ráp, tháo dỡ không đảo riêng lẻ được: huỷ phiếu ở Kho › Lắp ráp, tháo dỡ.');
      if (entry.source === 'STOCK_ACCOUNT') throw new BadRequestException('Bút toán đổi tài khoản kho không đảo riêng lẻ được: chọn lại tài khoản kho cũ trên mặt hàng.');
      if (entry.source === 'CASH_COUNT') throw new BadRequestException('Bút toán xử lý thừa, thiếu quỹ không đảo riêng lẻ được: huỷ lần xử lý ở Thu, chi tiền › Kiểm kê quỹ.');
      if (entry.refType === 'CostAllocation') throw new BadRequestException('Bút toán phân bổ chi phí sản xuất không đảo riêng lẻ được: huỷ phân bổ ở Kế toán › Giá thành sản xuất.');
      if (entry.refType === 'PayrollPayment') throw new BadRequestException('Bút toán nộp bảo hiểm không đảo riêng lẻ được: huỷ lần nộp ở Kế toán › Bảng lương.');
      if (entry.refType === 'Depreciation') throw new BadRequestException('Bút toán khấu hao không đảo riêng lẻ được: dùng Huỷ kỳ này ở Kế toán › Tài sản cố định.');
      if (entry.refType === 'PrepaidAllocation') throw new BadRequestException('Bút toán phân bổ không đảo riêng lẻ được: dùng Huỷ kỳ này ở Kế toán › Công cụ dụng cụ.');
      if (entry.source === 'COSTING') throw new BadRequestException('Bút toán điều chỉnh giá xuất kho không đảo riêng lẻ được: dùng Huỷ tính giá ở Kế toán › Tính giá xuất kho.');
      if (entry.source === 'STOCKTAKE') throw new BadRequestException('Bút toán kiểm kê không đảo riêng lẻ được: huỷ xử lý chênh lệch hoặc huỷ phiếu kiểm kê ở Kho › Chứng từ kho.');
      const day = toDay(entry.date)!;
      await this.ledger.postEntry(tx, {
        date: day, source: 'REVERSAL', refType: entry.refType ?? 'JournalEntry', refId: entry.refId ?? entry.id,
        createdById: user.id, isReversal: true, description: `Đảo bút toán ${entry.code}`,
        lines: entry.lines.map((l) => ({ accountCode: l.accountCode, debit: l.credit.toNumber(), credit: l.debit.toNumber(), partnerType: l.partnerType, customerId: l.customerId, supplierId: l.supplierId, description: `Đảo: ${l.description ?? ''}`.trim() })),
      });
      await this.audit.log(tx, { action: 'journal.reverse', entityType: 'JournalEntry', entityId: entry.id, entityCode: entry.code, summary: `Đảo bút toán ${entry.code}` });
    });
    return { ok: true };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting')
export class AccountingController {
  constructor(private readonly svc: AccountingService) {}

  @RequirePermissions('accounting.view')
  @Get('accounts')
  accounts() {
    return this.svc.accounts();
  }

  @RequirePermissions('accounting.view')
  @Get('settings')
  settings() {
    return this.svc.settings();
  }

  @RequirePermissions('accounting.manage_account')
  @Post('settings')
  setSettings(@Body() dto: LedgerSettingsDto) {
    return this.svc.setSettings(dto);
  }

  @RequirePermissions('accounting.view')
  @Get('journal')
  journal(@Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.journal(from?.trim() || undefined, to?.trim() || undefined);
  }

  @RequirePermissions('accounting.view')
  @Get('ledger/:code')
  ledger(@Param('code') code: string, @Query('period') period?: string) {
    return this.svc.ledgerOf(code, yearOf(period));
  }

  @RequirePermissions('accounting.view')
  @Get('trial-balance')
  trialBalance(@Query('period') period?: string) {
    return this.svc.trialBalance(yearOf(period));
  }

  @RequirePermissions('accounting.view')
  @Get('income-statement')
  incomeStatement(@Query('period') period?: string) {
    return this.svc.incomeStatement(yearOf(period));
  }

  @RequirePermissions('accounting.view')
  @Get('balance-sheet')
  balanceSheet(@Query('period') period?: string) {
    return this.svc.balanceSheet(yearOf(period));
  }

  @RequirePermissions('accounting.view')
  @Get('opening-balances')
  openingBalances(@Query('period') period?: string) {
    return this.svc.openingBalances(yearOf(period));
  }

  @RequirePermissions('accounting.view')
  @Get('document-accounts/:refType/:refId')
  documentAccounts(@Param('refType') refType: string, @Param('refId') refId: string) {
    return this.svc.documentAccounts(refType, refId);
  }

  @RequirePermissions('accounting.opening')
  @Post('opening-balances')
  saveOpening(@Body() dto: OpeningBalancesDto, @CurrentUser() user: AuthUser) {
    return this.svc.saveOpeningBalances(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post('journal')
  createManual(@Body() dto: ManualEntryDto, @CurrentUser() user: AuthUser) {
    return this.svc.createManual(dto, user);
  }

  @RequirePermissions('accounting.reverse')
  @Post('journal/:id/reverse')
  @HttpCode(HttpStatus.OK)
  reverse(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.reverse(id, user);
  }
}

@Module({
  controllers: [InsuranceController, AssetBookController, ToolTransfersController, ToolCountsController, BudgetController, FinancialRatiosController, CostAllocationsController, AssetTransfersController, AssetAdjustmentsController, AssetCountsController, AccountingController, AccountsController, PeriodClosingController, CorporateTaxController, StatementsController, FixedAssetsController, PrepaidItemsController, ProductionCostsController, EmployeesController, PayrollController, TimesheetsController, PieceworkController, BooksController, VatController, CashFlowController, StockBookController, PartnerOpeningsController, CostingController, HouseholdBooksController],
  providers: [InsuranceService, AssetBookService, ToolTransfersService, ToolCountsService, BudgetService, FinancialRatiosService, CostAllocationsService, AssetTransfersService, AssetAdjustmentsService, AssetCountsService, AccountingService, AccountsService, PeriodClosingService, CorporateTaxService, StatementsService, LedgerService, FixedAssetsService, PrepaidItemsService, ProductionAccountingService, ProductionCostsService, PayrollService, TimesheetsService, BooksService, VatService, PayablesService, CashFlowService, StockBookService, PartnerOpeningsService, CostingService, HouseholdBooksService],
  exports: [LedgerService, ProductionAccountingService, BudgetService, StockBookService],
})
export class AccountingModule {}
