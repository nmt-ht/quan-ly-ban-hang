import {
  BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Injectable, Module, NotFoundException, Param, Post, Query,
  UseGuards,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { PartnerType, Prisma, VoucherKind } from '@prisma/client';
import { IsArray, IsEnum, IsNumber, IsOptional, IsPositive, Matches, Min, ValidateNested } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequireAnyPermission, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { assertOpenPeriod, documentDay } from '../../common/period-lock.js';
import { CASH_INCLUDE, cashToApi } from './cash-voucher.mapper.js';
import { overdraw } from './cash-balance.js';
import { TRANSFER_CATEGORY_NAMES } from './transfer-categories.js';
import { COUNT_CATEGORY_NAMES } from './cash-count.rules.js';
import { SYSTEM_CATEGORY, SystemCategory, systemCategoryOf } from './advance.rules.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { inOrderOf, listParam, parsePageQuery, windowStart } from '../../common/paging.js';
import { SnapshotCache } from '../../common/snapshot-cache.js';
import { PAGE_CASH_SELECT, type PageCash, pageCash, CashVoucherPageQuery, cashPageOf, cashWhere, refWhere } from './cash-voucher-page.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { assertAfterRevaluation, assertFxCovers, cancelDifferences } from '../fx/fx-book.js';
import { AccountingModule } from '../accounting/accounting.module.js';

export class AllocationDto {
  @Text(30) ref!: string; // mã chứng từ công nợ (DN…/DH…, or a phiếu hoàn tiền)
  @IsNumber() @IsPositive() amount!: number;
}

export class CashVoucherDto {
  @IsEnum(VoucherKind) kind!: VoucherKind;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(100) category!: string; // name of the loại thu chi
  @IsEnum(PartnerType) partnerType!: PartnerType;
  @OptionalText(60) partnerId?: string;
  @Text(60) accountId!: string;
  @IsNumber() @IsPositive({ message: 'Số tiền phải lớn hơn 0' }) amount!: number;
  @OptionalText(500) description?: string;
  /** Đối trừ "Chọn tay"; absent = tự động (khoản đến hạn sớm nhất trước). */
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => AllocationDto) allocations?: AllocationDto[];
  @IsOptional() @IsNumber() @Min(0) settledAmount?: number;
}

export class CancelDto {
  @OptionalText(300) reason?: string;
}

/** Phần ngoại tệ của một phiếu trên quỹ ngoại tệ (FxService, chuyển tiền). Phiếu đánh giá lại có amount = 0. */
export interface FxPart { amount: number; rate: number; revaluationId?: string }

const PREFIX: Record<VoucherKind, string> = { THU: 'PT', CHI: 'PC' };

/**
 * Phiếu thu chi. A phiếu tied to a khách hàng / nhà cung cấp settles their công nợ: allocations
 * ("Chọn tay") go to the named documents first, the rest settles the earliest due khoản (FIFO) —
 * computed when công nợ is read (common/settle.ts), never stored per khoản. Số dư quỹ follows from
 * the phiếu chưa huỷ (cashBalances).
 */
@Injectable()
export class CashVouchersService {
  /** Phiếu of the last few bộ lọc: turning the page does not read them all again. */
  private readonly listed = new SnapshotCache<PageCash[]>(3);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
  ) {}

  /**
   * Phiếu thu chi. `since`: only those dated from then (what the app loads at sign-in, Pha 1.1). `pick`: just these, by id
   * or mã. `ref`: those naming one chứng từ (đối trừ or diễn giải) — for screens showing older ones.
   */
  async findAll(since?: Date, pick?: { ids?: string[]; codes?: string[] }, ref?: string) {
    const where: Prisma.CashVoucherWhereInput = pick?.ids?.length || pick?.codes?.length
      ? { OR: [...(pick.ids?.length ? [{ id: { in: pick.ids } }] : []), ...(pick.codes?.length ? [{ code: { in: pick.codes } }] : [])] }
      : ref ? refWhere(ref) : since ? { date: { gte: since } } : {};
    const rows = await this.prisma.cashVoucher.findMany({ where, include: CASH_INCLUDE, orderBy: [{ date: 'desc' }, { code: 'desc' }] });
    return rows.map(cashToApi);
  }

  /** Danh sách phiếu thu chi theo trang (Pha 1.1), see cash-voucher-page.ts. */
  async page(q: CashVoucherPageQuery) {
    const [rows, customers, suppliers, accounts, users] = await Promise.all([
      this.listed.get(this.prisma, JSON.stringify(cashWhere(q)), async () => (await this.prisma.cashVoucher.findMany({ where: cashWhere(q), select: PAGE_CASH_SELECT })).map(pageCash)),
      this.prisma.customer.findMany({ select: { id: true, code: true, name: true, companyName: true } }),
      this.prisma.supplier.findMany({ select: { id: true, code: true, name: true } }),
      this.prisma.cashAccount.findMany({ select: { id: true, name: true, type: true } }),
      this.prisma.user.findMany({ select: { email: true, name: true } }),
    ]);
    const page = cashPageOf(rows, q, {
      partners: new Map([
        ...customers.map((c) => [c.id, `${c.code} · ${c.companyName || c.name}`] as const),
        ...suppliers.map((x) => [x.id, `${x.code} · ${x.name}`] as const),
      ]),
      accounts: new Map(accounts.map((a) => [a.id, a])),
      users: new Map(users.map((u) => [u.email, u.name])),
    });
    const full = await this.prisma.cashVoucher.findMany({ where: { id: { in: page.rows.map((v) => v.id) } }, include: CASH_INCLUDE });
    return { ...page, rows: inOrderOf(page.rows, full).map(cashToApi) };
  }

  /** Số phiếu chưa huỷ của từng tài khoản tiền và từng loại thu chi ("THU|Tên loại") trên toàn bộ lịch sử. */
  async usage() {
    const [accounts, categories] = await Promise.all([
      this.prisma.cashVoucher.groupBy({ by: ['accountId'], where: { isCancelled: false }, _count: { _all: true } }),
      this.prisma.cashVoucher.groupBy({ by: ['kind', 'category'], where: { isCancelled: false }, _count: { _all: true } }),
    ]);
    return {
      accounts: Object.fromEntries(accounts.map((r) => [r.accountId, r._count._all])),
      categories: Object.fromEntries(categories.map((r) => [`${r.kind}|${r.category}`, r._count._all])),
    };
  }

  async create(dto: CashVoucherDto, user: AuthUser) {
    await this.assertManualCategory(dto.kind, dto.category);
    return this.prisma.$transaction((tx) => this.createIn(tx, dto, user));
  }

  /** Loại thu chi của hệ thống có màn hình riêng thì không lập tay được. */
  async assertManualCategory(kind: VoucherKind, name: string): Promise<void> {
    const category = await this.prisma.cashCategory.findFirst({ where: { kind, name }, select: { code: true, name: true, kind: true } });
    const own = category && systemCategoryOf(category);
    if (own === 'fxGain' || own === 'fxLoss') {
      throw new BadRequestException('Đánh giá lại ngoại tệ lập ở Kế toán › Ngoại tệ, không lập bằng phiếu thu chi thường.');
    }
    if (TRANSFER_CATEGORY_NAMES.has(name)) {
      throw new BadRequestException('Chuyển tiền nội bộ lập ở màn hình Chuyển tiền nội bộ (Thu, chi tiền), không lập bằng phiếu thu chi thường.');
    }
    if (COUNT_CATEGORY_NAMES.has(name)) {
      throw new BadRequestException('Chênh lệch kiểm kê quỹ xử lý ở màn hình Kiểm kê quỹ (nút Xử lý chênh lệch), không lập bằng phiếu thu chi thường.');
    }
    if (own === 'advance' || own === 'refund') {
      throw new BadRequestException('Tạm ứng, hoàn ứng lập ở màn hình Tạm ứng nhân viên, không lập bằng phiếu thu chi thường.');
    }
    if (own === 'countCompensation' || own === 'countRefund') {
      throw new BadRequestException('Bồi thường thiếu quỹ, trả lại tiền thừa lập ở màn hình Kiểm kê quỹ (nút Xử lý tiếp), không lập bằng phiếu thu chi thường.');
    }
    if (own === 'disposal') {
      throw new BadRequestException('Tiền thanh lý tài sản lập ở Kế toán › Tài sản cố định (nút Thanh lý), không lập bằng phiếu thu chi thường.');
    }
    if (own === 'loanIn' || own === 'loanPrincipal' || own === 'loanInterest') {
      throw new BadRequestException('Nhận tiền vay, trả gốc và lãi vay lập ở Kế toán › Khế ước vay, không lập bằng phiếu thu chi thường.');
    }
    if (own === 'deferredIn' || own === 'deferredBack') {
      throw new BadRequestException('Doanh thu nhận trước lập ở Kế toán › Doanh thu nhận trước, không lập bằng phiếu thu chi thường.');
    }
    if (own === 'importDuty' || own === 'importVat' || own === 'importExcise' || own === 'importEnv') {
      throw new BadRequestException('Nộp thuế hàng nhập khẩu lập ở Mua hàng › Hoá đơn mua dịch vụ (tờ khai nhập khẩu), không lập bằng phiếu thu chi thường.');
    }
    // "Chi lương nhân viên" vẫn lập tay được, cho khoản lương nợ từ trước khi dùng phần mềm.
    if (own === 'insurance' || own === 'incomeTax') {
      throw new BadRequestException('Nộp bảo hiểm, thuế TNCN lập ở Kế toán › Bảng lương, không lập bằng phiếu thu chi thường.');
    }
  }

  /** Tên loại thu chi hệ thống để lập phiếu; tạo khi chưa có, đặt lại TK đối ứng khi loại trùng tên do khách tạo ghi TK khác. */
  async systemCategory(tx: Prisma.TransactionClient, key: SystemCategory): Promise<string> {
    const { account, ...c } = SYSTEM_CATEGORY[key];
    const found = (await tx.cashCategory.findUnique({ where: { code: c.code } })) ?? (await tx.cashCategory.findFirst({ where: { kind: c.kind, name: c.name } }));
    const data = { partnerType: 'KHAC' as const, isActive: true, isSystem: true, defaultAccountCode: account };
    if (!found) await tx.cashCategory.create({ data: { ...c, ...data, isDefault: false } });
    else if (found.partnerType !== 'KHAC' || !found.isActive || found.defaultAccountCode !== account) await tx.cashCategory.update({ where: { code: found.code }, data });
    return found?.name ?? c.name;
  }

  /** Lập phiếu trong một transaction có sẵn — chuyển tiền nội bộ lập hai phiếu cùng lúc. */
  async createIn(tx: Prisma.TransactionClient, dto: CashVoucherDto, user: AuthUser, fx?: FxPart) {
    {
      await documentDay(tx, dto.date, dto.kind === 'THU' ? 'Phiếu thu' : 'Phiếu chi'); // not after hôm nay, not in the closed kỳ
      const category = await tx.cashCategory.findFirst({ where: { kind: dto.kind, name: dto.category, isActive: true } });
      if (!category) throw new BadRequestException(`Loại "${dto.category}" không có hoặc đã ngừng dùng.`);
      if (category.partnerType !== dto.partnerType) throw new BadRequestException(`Loại "${category.name}" không gắn với đối tác này.`);
      const account = await tx.cashAccount.findUnique({ where: { id: dto.accountId } });
      if (!account || !account.isActive) throw new BadRequestException('Tài khoản tiền không có hoặc đã ngừng dùng.');
      if (account.currency && !fx) throw new BadRequestException(`${account.name} là quỹ ${account.currency}: thu, chi lập ở Kế toán › Ngoại tệ.`);
      if (fx && !fx.revaluationId) {
        await assertAfterRevaluation(tx, dto.date, 'Phiếu ngoại tệ');
        if (dto.kind === 'CHI') await assertFxCovers(tx, account, dto.date, fx.amount);
      }
      const overdrawn = dto.kind === 'CHI' && !fx?.revaluationId ? await overdraw(tx, account, dto.date, dto.amount, user) : '';

      let customerId: string | null = null;
      let supplierId: string | null = null;
      let refs = new Set<string>();
      if (dto.partnerType === 'KHACH_HANG') {
        if (!dto.partnerId || !(await tx.customer.findUnique({ where: { id: dto.partnerId } }))) throw new BadRequestException('Chọn khách hàng.');
        customerId = dto.partnerId;
        // What a phiếu thu may settle: the customer's orders, and money we paid back to them (phiếu chi hoàn tiền).
        refs = new Set([
          ...(await tx.salesOrder.findMany({ where: { customerId, status: { not: 'HUY' } }, select: { code: true } })).map((o) => o.code),
          ...(await tx.cashVoucher.findMany({ where: { customerId, kind: dto.kind === 'THU' ? 'CHI' : 'THU', isCancelled: false }, select: { code: true } })).map((v) => v.code),
        ]);
      } else if (dto.partnerType === 'NHA_CUNG_CAP') {
        if (!dto.partnerId || !(await tx.supplier.findUnique({ where: { id: dto.partnerId } }))) throw new BadRequestException('Chọn nhà cung cấp.');
        supplierId = dto.partnerId;
        refs = new Set([
          ...(await tx.purchaseOrder.findMany({ where: { supplierId, status: { not: 'HUY' } }, select: { code: true } })).map((o) => o.code),
          // Hoá đơn mua hàng/dịch vụ không qua kho (HM…) cũng là khoản phải trả đối trừ được.
          ...(await tx.purchaseBill.findMany({ where: { supplierId, isCancelled: false, isImport: false }, select: { code: true } })).map((b) => b.code),
          ...(await tx.cashVoucher.findMany({ where: { supplierId, kind: dto.kind === 'CHI' ? 'THU' : 'CHI', isCancelled: false }, select: { code: true } })).map((v) => v.code),
        ]);
      }

      // Chọn tay: same document twice adds up; unknown documents and more than the phiếu are refused.
      const merged = new Map<string, number>();
      for (const a of dto.partnerType === 'KHAC' ? [] : (dto.allocations ?? [])) merged.set(a.ref, (merged.get(a.ref) ?? 0) + a.amount);
      for (const ref of merged.keys()) {
        if (!refs.has(ref.split('·')[0])) throw new BadRequestException(`${ref} không phải chứng từ công nợ của đối tác này.`);
      }
      const allocated = [...merged.values()].reduce((s, x) => s + x, 0);
      if (allocated > dto.amount) throw new BadRequestException('Tổng đối trừ chọn tay vượt số tiền của phiếu.');

      const v = await tx.cashVoucher.create({
        data: {
          code: await this.sequences.nextCode(PREFIX[dto.kind], tx), date: fromDay(dto.date)!, kind: dto.kind, category: category.name,
          partnerType: dto.partnerType, customerId, supplierId, accountId: account.id, amount: dto.amount,
          fxAmount: fx?.amount ?? null, fxRate: fx?.rate ?? null, revaluationId: fx?.revaluationId ?? null,
          settledAmount: dto.partnerType === 'KHAC' ? 0 : Math.min(dto.amount, Math.max(0, dto.settledAmount ?? 0)),
          description: dto.description ?? null, createdById: user.id,
          allocations: { create: [...merged].map(([ref, amount]) => ({ ref, amount })) },
        },
        include: CASH_INCLUDE,
      });
      const partner = customerId
        ? (await tx.customer.findUnique({ where: { id: customerId }, select: { code: true, name: true } }))
        : supplierId ? (await tx.supplier.findUnique({ where: { id: supplierId }, select: { code: true, name: true } })) : null;
      await this.audit.log(tx, {
        action: 'cash_voucher.create', entityType: 'CashVoucher', entityId: v.id, entityCode: v.code,
        summary: `Lập ${dto.kind === 'THU' ? 'phiếu thu' : 'phiếu chi'} ${v.code}: ${vnd(dto.amount)}${fx?.amount ? ` (${fx.amount.toLocaleString('vi-VN')} ${account.currency})` : ''} · ${category.name}`
          + (partner ? ` · ${partner.code} ${partner.name}` : '') + ` · ${account.name}`
          + (merged.size ? ` · đối trừ chọn tay ${[...merged].map(([r, a]) => `${r} ${vnd(a)}`).join(', ')}` : '') + overdrawn,
        related: [...merged.keys(), ...(partner ? [partner.code] : [])],
      });
      await this.ledger.postCashVoucher(tx, v.id, user.id); // bút toán tiền (nếu sổ cái đã bật)
      return cashToApi(v);
    }
  }

  /**
   * Huỷ phiếu: the phiếu stays (shown as huỷ); it no longer counts in số dư quỹ or đối trừ, so công nợ reopens.
   * Huỷ a phiếu thu takes its money out of the quỹ again: refused when that leaves the quỹ âm (see overdraw).
   */
  async cancel(id: string, reason: string | undefined, user: AuthUser) {
    const transfer = await this.prisma.cashTransfer.findFirst({ where: { OR: [{ outVoucherId: id }, { inVoucherId: id }] }, select: { code: true } });
    if (transfer) throw new BadRequestException(`Phiếu này thuộc chuyển tiền nội bộ ${transfer.code} — huỷ ở màn hình Chuyển tiền nội bộ.`);
    const count = await this.prisma.cashCount.findFirst({ where: { resolutionVoucherId: id }, select: { code: true } });
    if (count) throw new BadRequestException(`Phiếu này xử lý chênh lệch của biên bản kiểm kê ${count.code} — huỷ ở màn hình Kiểm kê quỹ.`);
    const linked = await this.prisma.cashVoucher.findUnique({
      where: { id }, select: { countSettlement: { select: { count: { select: { code: true } } } }, advance: { select: { code: true } }, advanceSettlement: { select: { advance: { select: { code: true } } } }, assetDisposal: { select: { asset: { select: { code: true } } } }, payrollPayment: { select: { id: true } }, revaluationId: true,
        loanEntry: { select: { loan: { select: { code: true } } } }, loanInterest: { select: { loan: { select: { code: true } } } }, deferredRevenue: { select: { code: true } }, deferredRefund: { select: { code: true } },
        importDuty: { select: { code: true } }, importVat: { select: { code: true } }, importExcise: { select: { code: true } }, importEnv: { select: { code: true } } },
    });
    if (linked?.countSettlement) throw new BadRequestException(`Phiếu này xử lý thừa, thiếu quỹ của biên bản kiểm kê ${linked.countSettlement.count.code} — huỷ ở màn hình Kiểm kê quỹ.`);
    const advance = linked?.advance?.code ?? linked?.advanceSettlement?.advance.code;
    if (advance) throw new BadRequestException(`Phiếu này thuộc tạm ứng ${advance} — huỷ ở màn hình Tạm ứng nhân viên.`);
    if (linked?.assetDisposal) throw new BadRequestException(`Phiếu này thu tiền thanh lý tài sản ${linked.assetDisposal.asset.code} — huỷ thanh lý ở Kế toán › Tài sản cố định.`);
    if (linked?.revaluationId) throw new BadRequestException('Phiếu này do đánh giá lại ngoại tệ lập — huỷ ở Kế toán › Ngoại tệ.');
    if (linked?.payrollPayment) throw new BadRequestException('Phiếu này chi lương hoặc nộp bảo hiểm, thuế TNCN — huỷ ở Kế toán › Bảng lương.');
    const loan = linked?.loanEntry?.loan.code ?? linked?.loanInterest?.loan.code;
    if (loan) throw new BadRequestException(`Phiếu này thuộc khế ước vay ${loan} — huỷ ở Kế toán › Khế ước vay.`);
    const deferred = linked?.deferredRevenue?.code ?? linked?.deferredRefund?.code;
    if (deferred) throw new BadRequestException(`Phiếu này thuộc doanh thu nhận trước ${deferred} — huỷ ở Kế toán › Doanh thu nhận trước.`);
    const declaration = [linked?.importDuty, linked?.importVat, linked?.importExcise, linked?.importEnv].find((d) => d)?.code;
    if (declaration) throw new BadRequestException(`Phiếu này nộp thuế của tờ khai nhập khẩu ${declaration} — huỷ ở Mua hàng › Hoá đơn mua dịch vụ.`);
    return cashToApi(await this.prisma.$transaction((tx) => this.cancelIn(tx, id, reason, user)));
  }

  /** Huỷ phiếu trong một transaction có sẵn (huỷ chuyển tiền nội bộ huỷ cả hai phiếu). */
  async cancelIn(tx: Prisma.TransactionClient, id: string, reason: string | undefined, user: AuthUser) {
    {
      // Locked: two huỷ at once cannot both pass, nor both take the money out of the quỹ.
      await tx.$queryRaw`SELECT "id" FROM "CashVoucher" WHERE "id" = ${id} FOR UPDATE`;
      const v = await tx.cashVoucher.findUnique({ where: { id }, include: { account: true } });
      if (!v) throw new NotFoundException('Không tìm thấy phiếu thu chi');
      if (v.isCancelled) throw new BadRequestException(`${v.code} đã huỷ rồi.`);
      await assertOpenPeriod(tx, v.date, `Huỷ ${v.code}:`);
      if (v.account.currency && !v.revaluationId) {
        await assertAfterRevaluation(tx, toDay(v.date)!, `Huỷ ${v.code}`);
        if (v.kind === 'THU') await assertFxCovers(tx, v.account, toDay(v.date)!, v.fxAmount?.toNumber() ?? 0);
      }
      const overdrawn = v.kind === 'THU' && !v.revaluationId ? await overdraw(tx, v.account, toDay(v.date)!, v.amount.toNumber(), user, v.code) : '';
      const s = await tx.cashVoucher.update({
        where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: CASH_INCLUDE,
      });
      await this.audit.log(tx, {
        action: 'cash_voucher.cancel', entityType: 'CashVoucher', entityId: id, entityCode: v.code,
        summary: `Huỷ ${v.kind === 'THU' ? 'phiếu thu' : 'phiếu chi'} ${v.code} (${vnd(v.amount)})${reason ? `: ${reason}` : ''}${overdrawn}`,
      });
      await this.ledger.cancelCashVoucher(tx, id, user.id); // đảo bút toán tiền
      await cancelDifferences(tx, this.ledger, { voucherId: id }, user.id, `Huỷ phiếu ${v.code}`);
      await tx.bankStatementLine.updateMany({ where: { voucherId: id }, data: { voucherId: null } }); // dòng sao kê đã khớp phiếu này thành chưa khớp
      return s;
    }
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('cash-vouchers')
export class CashVouchersController {
  constructor(private readonly vouchers: CashVouchersService) {}

  // Công nợ, the dashboard and the cash-flow report read them too.
  // `?recentDays=90` (what the app loads at sign-in, Pha 1.1): the last 90 days. `?ids=` / `?codes=`: just those (at most
  // 500). `?ref=DH0001`: those naming that chứng từ.
  @RequireAnyPermission('voucher.view', 'debt.view', 'report.cashflow', 'report.dashboard')
  @Get()
  findAll(@Query('recentDays') recentDays?: string, @Query('ids') ids?: string, @Query('codes') codes?: string, @Query('ref') ref?: string) {
    return this.vouchers.findAll(windowStart(recentDays), { ids: listParam(ids), codes: listParam(codes) }, ref?.trim() || undefined);
  }

  /** Danh sách theo trang: lọc, tìm không dấu, sắp xếp, thẻ tổng của kỳ (Pha 1.1). Declared before :id routes. */
  @RequireAnyPermission('voucher.view', 'debt.view', 'report.cashflow', 'report.dashboard')
  @Get('page')
  async page(@Query() raw: Record<string, unknown>) {
    return this.vouchers.page(await parsePageQuery(CashVoucherPageQuery, raw, ['categories', 'createdBy']));
  }

  /** Số phiếu theo tài khoản tiền và loại thu chi — Thiết lập of those. */
  @RequireAnyPermission('voucher.view', 'debt.view', 'report.cashflow', 'report.dashboard')
  @Get('usage')
  usage() {
    return this.vouchers.usage();
  }

  @Post()
  create(@Body() dto: CashVoucherDto, @CurrentUser() user: AuthUser) {
    const need = dto.kind === 'THU' ? 'voucher.create_receipt' : 'voucher.create_payment';
    if (!user.permissions.includes(need)) throw new ForbiddenException(`Chức vụ của bạn chưa có quyền: ${need}`);
    return this.vouchers.create(dto, user);
  }

  @RequirePermissions('voucher.cancel')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelDto, @CurrentUser() user: AuthUser) {
    return this.vouchers.cancel(id, dto.reason, user);
  }
}

@Module({ imports: [AccountingModule], controllers: [CashVouchersController], providers: [CashVouchersService], exports: [CashVouchersService] })
export class CashVouchersModule {}
