// Chênh lệch kiểm kê kho trên sổ cái: lúc lưu phiếu, hàng thiếu ghi Nợ 1381 / Có 155,156 và hàng thừa Nợ 155,156 / Có 3381; kế toán xử lý
// sau, thiếu tính vào giá vốn (Nợ 632 / Có 1381), thừa vào thu nhập khác (Nợ 3381 / Có 711). Huỷ phiếu đảo cả hai.
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../../auth/auth.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { documentDay } from '../../common/period-lock.js';
import { fromDay, toDay } from '../../common/text.js';
import { stockAccountOf } from '../../common/stock-account.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { stocktakeLines } from './stocktake.rules.js';

type Tx = Prisma.TransactionClient;
export const RESOLUTION = 'StocktakeResolution';

@Injectable()
export class StocktakeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  /** Ghi chênh lệch của phiếu vừa lưu. Không chênh lệch, hàng chưa có giá vốn hoặc sổ cái chưa bật thì không ghi gì. */
  async post(tx: Tx, voucherId: string, userId: string): Promise<void> {
    const v = await tx.warehouseVoucher.findUniqueOrThrow({ where: { id: voucherId }, include: { lines: { include: { product: { select: { type: true, stockAccount: true } } } } } });
    const day = toDay(v.date)!;
    if (!(await this.ledger.isLedgerActive(tx, day))) return;
    const lines = stocktakeLines(v.lines.map((l) => ({
      account: stockAccountOf(l.product), delta: l.delta.toNumber(), unitCost: l.unitCost?.toNumber() ?? 0,
    })));
    if (!lines.length) return;
    await this.ledger.postEntry(tx, {
      date: day, source: 'STOCKTAKE', refType: 'WarehouseVoucher', refId: v.id, createdById: userId,
      description: `Chênh lệch kiểm kê ${v.code}${v.reason ? ` - ${v.reason}` : ''}`, lines,
    });
  }

  /** Huỷ phiếu kiểm kê: đảo bút toán xử lý (nếu có) rồi bút toán chênh lệch. */
  async reverse(tx: Tx, v: { id: string; code: string; date: Date; diffResolutionId: string | null; diffResolvedDate: Date | null }, userId: string): Promise<void> {
    if (v.diffResolutionId) await this.undo(tx, v, userId);
    await this.ledger.reverseEntriesFor(tx, 'WarehouseVoucher', v.id, { date: toDay(v.date)!, createdById: userId, description: `Huỷ phiếu kiểm kê ${v.code}` });
  }

  private async undo(tx: Tx, v: { id: string; code: string; diffResolutionId: string | null; diffResolvedDate: Date | null }, userId: string): Promise<void> {
    await this.ledger.reverseEntriesFor(tx, RESOLUTION, v.diffResolutionId!, {
      date: toDay(v.diffResolvedDate)!, createdById: userId, description: `Huỷ xử lý chênh lệch kiểm kê ${v.code}`,
    });
    await tx.warehouseVoucher.update({ where: { id: v.id }, data: { diffResolutionId: null, diffResolvedDate: null, diffResolvedBy: null } });
  }

  /** Giá trị thiếu, thừa đang ghi trên sổ cái của phiếu (0 cả hai = phiếu không ghi sổ). */
  private async amounts(tx: Tx | PrismaService, voucherId: string): Promise<{ shortage: number; surplus: number }> {
    const rows = await tx.journalLine.findMany({
      where: { accountCode: { in: ['1381', '3381'] }, entry: { refType: 'WarehouseVoucher', refId: voucherId, source: 'STOCKTAKE' } },
      select: { accountCode: true, debit: true, credit: true },
    });
    const net = (code: string) => rows.filter((r) => r.accountCode === code).reduce((s, r) => s + r.debit.toNumber() - r.credit.toNumber(), 0);
    return { shortage: net('1381'), surplus: 0 - net('3381') };
  }

  private async load(tx: Tx | PrismaService, id: string) {
    const v = await tx.warehouseVoucher.findUnique({ where: { id } });
    if (!v || v.type !== 'KIEM_KE') throw new NotFoundException('Không tìm thấy phiếu kiểm kê');
    return v;
  }

  async difference(id: string) {
    const v = await this.load(this.prisma, id);
    return { ...(v.isCancelled ? { shortage: 0, surplus: 0 } : await this.amounts(this.prisma, id)), resolvedDate: toDay(v.diffResolvedDate), resolvedBy: v.diffResolvedBy };
  }

  async resolve(id: string, date: string, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "WarehouseVoucher" WHERE "id" = ${id} FOR UPDATE`;
      const v = await this.load(tx, id);
      if (v.isCancelled) throw new BadRequestException(`${v.code} đã huỷ.`);
      if (v.diffResolutionId) throw new BadRequestException(`Chênh lệch của ${v.code} đã xử lý rồi.`);
      const { shortage, surplus } = await this.amounts(tx, id);
      if (!shortage && !surplus) throw new BadRequestException(`${v.code} không có chênh lệch nào đã ghi sổ để xử lý.`);
      const day = await documentDay(tx, date, `Xử lý chênh lệch ${v.code}`, [['ngày kiểm kê', toDay(v.date)]]);
      const resolutionId = randomUUID();
      await this.ledger.postEntry(tx, {
        date: day, source: 'STOCKTAKE', refType: RESOLUTION, refId: resolutionId, createdById: user.id,
        description: `Xử lý chênh lệch kiểm kê ${v.code}`,
        lines: [
          { accountCode: '632', debit: shortage }, { accountCode: '1381', credit: shortage },
          { accountCode: '3381', debit: surplus }, { accountCode: '711', credit: surplus },
        ],
      });
      await tx.warehouseVoucher.update({ where: { id }, data: { diffResolutionId: resolutionId, diffResolvedDate: fromDay(day), diffResolvedBy: user.name } });
      await this.audit.log(tx, {
        action: 'warehouse_voucher.resolve_difference', entityType: 'WarehouseVoucher', entityId: id, entityCode: v.code,
        summary: `Xử lý chênh lệch kiểm kê ${v.code}: ${[shortage && `thiếu ${vnd(shortage)} vào giá vốn`, surplus && `thừa ${vnd(surplus)} vào thu nhập khác`].filter(Boolean).join(', ')}`,
      });
    });
    return this.difference(id);
  }

  async unresolve(id: string, user: AuthUser) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "WarehouseVoucher" WHERE "id" = ${id} FOR UPDATE`;
      const v = await this.load(tx, id);
      if (!v.diffResolutionId) throw new BadRequestException(`Chênh lệch của ${v.code} chưa xử lý.`);
      await this.undo(tx, v, user.id);
      await this.audit.log(tx, {
        action: 'warehouse_voucher.unresolve_difference', entityType: 'WarehouseVoucher', entityId: id, entityCode: v.code,
        summary: `Huỷ xử lý chênh lệch kiểm kê ${v.code}, chênh lệch trở lại chờ xử lý`,
      });
    });
    return this.difference(id);
  }
}
