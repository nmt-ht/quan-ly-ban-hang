import { BadRequestException, Body, Controller, ForbiddenException, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { IsNumber, IsOptional, Matches, Max, Min } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { documentDay } from '../../common/period-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { CashVouchersService } from './cash-vouchers.module.js';

export class DisposeDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(300) reason!: string;
  /** Tiền thu được chưa thuế; 0 = bỏ đi, mất, hỏng. */
  @IsOptional() @IsNumber() @Min(0) proceeds?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) vatRate?: number;
  @OptionalText(60) accountId?: string;
  @OptionalText(200) buyerName?: string;
  @OptionalText(20) buyerTaxCode?: string;
  @OptionalText(20) invoiceSeries?: string;
  @OptionalText(30) invoiceNo?: string;
}

/**
 * Thanh lý, nhượng bán tài sản cố định. Ghi giảm: Nợ 214 hao mòn, Nợ 811 giá trị còn lại / Có 211. Có thu tiền: phiếu thu Có 711 (gồm thuế),
 * thuế GTGT đầu ra Nợ 711 / Có 3331. Nằm ở phân hệ quỹ vì phải lập phiếu thu.
 */
@Injectable()
export class AssetDisposalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly vouchers: CashVouchersService,
  ) {}

  async dispose(id: string, dto: DisposeDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "FixedAsset" WHERE "id" = ${id} FOR UPDATE`;
      const a = await tx.fixedAsset.findUnique({ where: { id }, include: { depreciations: { orderBy: { period: 'desc' }, take: 1 }, adjustments: { where: { isCancelled: false }, orderBy: { date: 'desc' }, take: 1, select: { date: true } } } });
      if (!a) throw new NotFoundException('Không tìm thấy tài sản.');
      if (a.status === 'DA_THANH_LY') throw new BadRequestException(`${a.code} đã thanh lý.`);
      const day = await documentDay(tx, dto.date, `Thanh lý ${a.code}`, [['ngày đưa vào sử dụng', toDay(a.usageStartDate)], ['ngày nâng cấp, đánh giá lại', toDay(a.adjustments[0]?.date ?? null)]]);
      const last = a.depreciations[0]?.period;
      if (last && last > day.slice(0, 7)) throw new BadRequestException(`${a.code} đã trích khấu hao đến tháng ${last.split('-').reverse().join('/')}: chọn ngày thanh lý từ tháng đó trở đi.`);
      const proceeds = Math.round(dto.proceeds ?? 0), vatRate = proceeds ? (dto.vatRate ?? 0) : 0, vat = Math.round((proceeds * vatRate) / 100);
      if (proceeds && !dto.accountId) throw new BadRequestException('Chọn quỹ hoặc tài khoản nhận tiền thanh lý.');
      if (proceeds && !user.permissions.includes('voucher.create_receipt')) throw new ForbiddenException('Thanh lý có thu tiền thì lập phiếu thu: chức vụ của bạn chưa có quyền lập phiếu thu.');
      const cost = Math.round(a.cost.toNumber()), accumulated = Math.round(a.accumulated.toNumber()), remaining = cost - accumulated;
      const voucher = proceeds ? await this.vouchers.createIn(tx, {
        kind: 'THU', date: day, category: await this.vouchers.systemCategory(tx, 'disposal'), partnerType: 'KHAC', accountId: dto.accountId!, amount: proceeds + vat,
        description: `Thu tiền thanh lý tài sản ${a.code} ${a.name}${dto.buyerName ? ` · ${dto.buyerName}` : ''}`,
      }, user) : null;
      const d = await tx.assetDisposal.create({
        data: {
          assetId: id, date: fromDay(day)!, reason: dto.reason, remaining, proceeds, vatRate, vat, buyerName: dto.buyerName ?? null, buyerTaxCode: dto.buyerTaxCode ?? null,
          invoiceSeries: dto.invoiceSeries ?? null, invoiceNo: proceeds ? (dto.invoiceNo ?? null) : null, voucherId: voucher?.id ?? null, createdById: user.id, createdByName: user.name,
        },
      });
      await tx.fixedAsset.update({ where: { id }, data: { status: 'DA_THANH_LY', disposedDate: fromDay(day) } });
      if (await this.ledger.isLedgerActive(tx, day)) {
        await this.ledger.postEntry(tx, {
          date: day, source: 'ASSET', refType: 'AssetDisposal', refId: d.id, createdById: user.id, description: `Ghi giảm tài sản cố định ${a.code} ${a.name}: ${dto.reason}`,
          lines: [
            { accountCode: '214', debit: accumulated }, { accountCode: '811', debit: remaining }, { accountCode: '211', credit: cost },
            { accountCode: '711', debit: vat }, { accountCode: '3331', credit: vat },
          ],
        });
      }
      await this.audit.log(tx, {
        action: 'fixed_asset.dispose', entityType: 'FixedAsset', entityId: id, entityCode: a.code, related: voucher ? [voucher.code] : [],
        summary: `Thanh lý ${a.code} ${a.name}: ${dto.reason}, giá trị còn lại ${vnd(remaining)}${proceeds ? `, thu ${vnd(proceeds + vat)}` : ''}`,
      });
      return { id: d.id, remaining, proceeds, vat, voucherCode: voucher?.code ?? null };
    });
  }

  /** Huỷ thanh lý: tài sản dùng lại, phiếu thu huỷ theo, bút toán được đảo. */
  async undo(id: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "FixedAsset" WHERE "id" = ${id} FOR UPDATE`;
      const d = await tx.assetDisposal.findFirst({ where: { assetId: id, isCancelled: false }, include: { asset: { select: { code: true } }, voucher: { select: { code: true } } } });
      if (!d) throw new BadRequestException('Tài sản này chưa thanh lý.');
      if (d.voucherId && !user.permissions.includes('voucher.cancel')) throw new ForbiddenException(`Huỷ thanh lý sẽ huỷ phiếu thu ${d.voucher?.code}: chức vụ của bạn chưa có quyền huỷ phiếu.`);
      const why = `Huỷ thanh lý tài sản ${d.asset.code}${reason ? `: ${reason}` : ''}`;
      const day = await documentDay(tx, toDay(d.date)!, `Huỷ thanh lý ${d.asset.code}`);
      if (d.voucherId) await this.vouchers.cancelIn(tx, d.voucherId, why, user);
      await this.ledger.reverseEntriesFor(tx, 'AssetDisposal', d.id, { date: day, createdById: user.id, description: why });
      await tx.assetDisposal.update({ where: { id: d.id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() } });
      await tx.fixedAsset.update({ where: { id }, data: { status: 'DANG_DUNG', disposedDate: null } });
      await this.audit.log(tx, { action: 'fixed_asset.dispose_undo', entityType: 'FixedAsset', entityId: id, entityCode: d.asset.code, summary: why, related: d.voucher ? [d.voucher.code] : [] });
      return { ok: true };
    });
  }
}

export class UndoDisposalDto {
  @OptionalText(300) reason?: string;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/assets')
export class AssetDisposalsController {
  constructor(private readonly svc: AssetDisposalsService) {}

  @RequirePermissions('accounting.manual')
  @Post(':id/dispose')
  @HttpCode(HttpStatus.OK)
  dispose(@Param('id') id: string, @Body() dto: DisposeDto, @CurrentUser() user: AuthUser) {
    return this.svc.dispose(id, dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post(':id/dispose/undo')
  @HttpCode(HttpStatus.OK)
  undo(@Param('id') id: string, @Body() dto: UndoDisposalDto, @CurrentUser() user: AuthUser) {
    return this.svc.undo(id, dto.reason, user);
  }
}
