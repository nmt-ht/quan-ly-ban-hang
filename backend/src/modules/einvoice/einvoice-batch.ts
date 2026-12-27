// Hoá đơn gộp theo ngày (bán lẻ): các đợt giao bán lẻ trong một ngày mà khách không lấy hoá đơn lẻ được lập thành một hoá đơn
// "Người mua không lấy hoá đơn" trên cổng của nhà cung cấp. Ở đây: liệt kê phần còn phải gộp, xuất dữ liệu hoá đơn đã gộp dòng,
// ghi nhận số hoá đơn (EInvoiceBatch + EInvoiceBatchItem) và gỡ ghi nhận cả hoá đơn gộp.
import {
  BadRequestException, Body, ConflictException, Controller, Get, HttpCode, HttpStatus, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query, UseGuards,
} from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { assertOpenPeriod } from '../../common/period-lock.js';
import { toDay, vnDay } from '../../common/text.js';
import { orderVisibleTo } from '../sales/order-access.js';
import { INVOICE_NUMBER, NO_BUYER, ProviderInvoice, SERIES, batchRef, mergeInvoices, numberKey, seriesIssue } from './einvoice.rules.js';
import { EInvoiceModule, EInvoiceService, lineCuts } from './einvoice.module.js';
import { assertNotAdjusted, invoiceNumberHolder, lockInvoiceNumber } from './einvoice-guards.js';

type Db = Prisma.TransactionClient | PrismaService;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ITEMS = 2000;
const LIVE_STATUS = { notIn: ['FAILED', 'VOID'] };

export class DailyExportDto {
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @IsArray() @ArrayMinSize(1, { message: 'Chưa chọn đợt giao nào' }) @ArrayMaxSize(MAX_ITEMS) @IsUUID('all', { each: true }) deliveryIds!: string[];
}

export class DailyRecordDto extends DailyExportDto {
  @IsIn(['1', '2']) templateCode!: '1' | '2';
  @Matches(SERIES, { message: 'Ký hiệu hoá đơn không đúng dạng (ví dụ C26TAA)' }) series!: string;
  @Matches(INVOICE_NUMBER, { message: 'Số hoá đơn gồm 1–8 chữ số' }) number!: string;
  @Matches(DAY, { message: 'Ngày hoá đơn phải có dạng YYYY-MM-DD' }) issueDate!: string;
}

export class DailyVoidDto {
  @IsString() @MinLength(3, { message: 'Nhập lý do gỡ (ít nhất 3 ký tự)' }) @MaxLength(300) reason!: string;
}

export const batchToApi = (b: { id: string; status: string; templateCode: string; series: string; number: string; date: Date; issueDate: Date; taxable: Prisma.Decimal; vat: Prisma.Decimal; total: Prisma.Decimal; reason: string | null; _count: { items: number } }) => ({
  id: b.id, status: b.status, templateCode: b.templateCode, series: b.series, number: b.number, date: toDay(b.date)!, issueDate: toDay(b.issueDate)!,
  taxable: b.taxable.toNumber(), vat: b.vat.toNumber(), total: b.total.toNumber(), reason: b.reason, orderCount: b._count.items,
});

@Injectable()
export class EInvoiceBatchService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly einvoices: EInvoiceService) {}

  /** Đợt giao bán lẻ ngày `date` của khách không lấy hoá đơn lẻ, chưa có hoá đơn lẻ và chưa nằm trong hoá đơn gộp nào còn hiệu lực. */
  private async pending(db: Db, date: string, user: AuthUser) {
    const rows = await db.salesOrderDelivery.findMany({
      where: {
        date: new Date(`${date}T00:00:00Z`), lines: { some: {} },
        einvoices: { none: { kind: 'ORIGINAL', status: LIVE_STATUS } },
        batchItems: { none: { isLive: true } },
        order: {
          isRetail: true, status: { not: 'HUY' }, invoiceBuyer: { equals: Prisma.DbNull }, ...orderVisibleTo(user),
          einvoices: { none: { kind: 'ORIGINAL', deliveryId: null, status: LIVE_STATUS } },
        },
      },
      select: {
        id: true, amount: true, createdAt: true, lines: { select: { orderLineId: true, quantity: true } },
        order: {
          select: {
            id: true, code: true,
            returns: { where: { isCancelled: false }, select: { amount: true, lines: { select: { orderLineId: true, quantity: true, amount: true } } } },
            allowances: { where: { isCancelled: false }, select: { amount: true, lines: { select: { orderLineId: true, taxable: true, vat: true } } } },
          },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    // Hàng khách đã trả và phần giảm giá không lên hoá đơn; đơn đã trả hết hàng thì không còn gì để gộp.
    return rows.flatMap((d) => {
      const { returned } = lineCuts(d.order);
      if (!d.lines.some((l) => l.quantity.toNumber() - (returned.get(l.orderLineId)?.quantity ?? 0) > 0.00005)) return [];
      const reduced = [...d.order.returns, ...d.order.allowances].reduce((s, x) => s + x.amount.toNumber(), 0);
      const amount = d.amount.toNumber() - reduced;
      return amount > 0 ? [{ id: d.id, amount, reduced, createdAt: d.createdAt, order: { id: d.order.id, code: d.order.code } }] : [];
    });
  }

  async day(date: string, user: AuthUser) {
    const [items, batches] = await Promise.all([
      this.pending(this.prisma, date, user),
      this.prisma.eInvoiceBatch.findMany({ where: { date: new Date(`${date}T00:00:00Z`) }, include: { _count: { select: { items: true } } }, orderBy: { createdAt: 'asc' } }),
    ]);
    const rows = items.map((d) => ({ deliveryId: d.id, orderId: d.order.id, orderCode: d.order.code, amount: d.amount, reduced: d.reduced, at: d.createdAt.toISOString() }));
    return { date, items: rows, total: rows.reduce((s, r) => s + r.amount, 0), batches: batches.map(batchToApi) };
  }

  /** The hoá đơn gộp of the chosen đợt giao, as it goes on the cổng; refused when one of them is no longer waiting for one. */
  private async merged(date: string, deliveryIds: string[], user: AuthUser, db: Db = this.prisma) {
    const pending = await this.pending(db, date, user);
    const byId = new Map(pending.map((d) => [d.id, d]));
    const gone = deliveryIds.filter((id) => !byId.has(id));
    if (gone.length) throw new ConflictException(`${gone.length} đợt giao không còn chờ hoá đơn gộp ngày này (đã có hoá đơn hoặc đơn đã đổi) — tải lại danh sách.`);
    const chosen = deliveryIds.map((id) => byId.get(id)!);
    const built = await this.einvoices.exportData(chosen.map((d) => ({ orderId: d.order.id, deliveryId: d.id })), user, { net: true });
    const bad = built.filter((b) => !b.invoice);
    if (bad.length) throw new BadRequestException(`Không gộp được ${bad.length} đợt giao: ${bad.slice(0, 3).map((b) => b.error).join('; ')}`);
    const invoices = built.map((b) => b.invoice as ProviderInvoice);
    if (invoices.some((i) => i.currency !== 'VND')) throw new BadRequestException('Hoá đơn gộp chỉ dành cho đơn bán lẻ bằng VND.');
    const m = mergeInvoices(invoices);
    // Đơn trả một phần: tiền trả và tiền còn lại làm tròn riêng từng dòng nên có thể lệch 1 ₫ mỗi dòng; đơn khác phải khớp đúng.
    const booked = chosen.reduce((s, d) => s + d.amount, 0);
    const slack = chosen.reduce((s, d, i) => s + (d.reduced ? invoices[i].lines.length : 0), 0);
    if (Math.abs(m.total - booked) > slack) throw new BadRequestException(`Tổng hoá đơn gộp ${m.total.toLocaleString('vi-VN')} ₫ khác số đã ghi công nợ ${booked.toLocaleString('vi-VN')} ₫ — kiểm tra lại các đợt giao.`);
    return { m, chosen: chosen.map((d, i) => ({ ...d, amount: invoices[i].total })) };
  }

  async exportData(dto: DailyExportDto, user: AuthUser) {
    const { m, chosen } = await this.merged(dto.date, dto.deliveryIds, user);
    return {
      ref: batchRef(dto.date), orderCode: `Gộp ${chosen.length} đơn bán lẻ`, deliveryCount: chosen.length,
      invoice: { issueDate: dto.date, buyer: NO_BUYER, lines: m.lines, groups: m.groups, taxable: m.taxable, vatAmount: m.vatAmount, total: m.total },
    };
  }

  /** Ghi nhận số of the hoá đơn gộp lập on the cổng for exactly the đợt giao that were exported. */
  async record(dto: DailyRecordDto, user: AuthUser) {
    const number = dto.number.trim();
    if (numberKey(number) === '0') throw new BadRequestException('Số hoá đơn bắt đầu từ 1.');
    if (dto.issueDate > vnDay()) throw new BadRequestException(`Ngày hoá đơn ${dto.issueDate} sau hôm nay.`);
    if (dto.issueDate < dto.date) throw new BadRequestException(`Ngày hoá đơn ${dto.issueDate} trước ngày bán ${dto.date}.`);
    const why = seriesIssue(dto.series, dto.issueDate);
    if (why) throw new BadRequestException(why);
    if (new Set(dto.deliveryIds).size !== dto.deliveryIds.length) throw new BadRequestException('Danh sách đợt giao bị trùng.');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const orderIds = [...new Set((await tx.salesOrderDelivery.findMany({ where: { id: { in: dto.deliveryIds } }, select: { orderId: true } })).map((d) => d.orderId))].sort();
        for (const id of orderIds) await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${id} FOR UPDATE`;
        await lockInvoiceNumber(tx, dto.templateCode, dto.series, number);
        const holder = await invoiceNumberHolder(tx, dto.templateCode, dto.series, number);
        if (holder) throw new ConflictException(`Hoá đơn ${dto.templateCode}${dto.series} số ${number} đã ghi nhận cho ${holder}.`);
        await assertOpenPeriod(tx, dto.issueDate, 'Hoá đơn điện tử');
        const { m, chosen } = await this.merged(dto.date, dto.deliveryIds, user, tx);
        const batch = await tx.eInvoiceBatch.create({
          data: {
            date: new Date(`${dto.date}T00:00:00Z`), templateCode: dto.templateCode, series: dto.series, number,
            issueDate: new Date(`${dto.issueDate}T00:00:00Z`), buyer: NO_BUYER as unknown as Prisma.InputJsonValue,
            lines: m.lines as unknown as Prisma.InputJsonValue, groups: m.groups as unknown as Prisma.InputJsonValue,
            taxable: m.taxable, vat: m.vatAmount, total: m.total, createdById: user.id,
            items: { create: chosen.map((d) => ({ deliveryId: d.id, orderId: d.order.id, amount: d.amount })) },
          },
          include: { _count: { select: { items: true } } },
        });
        await this.audit.log(tx, {
          action: 'einvoice.batch_record', entityType: 'EInvoiceBatch', entityId: batch.id, entityCode: `${dto.templateCode}${dto.series}-${number}`,
          summary: `Ghi nhận hoá đơn gộp ${dto.templateCode}${dto.series} số ${number} cho ${chosen.length} đơn bán lẻ ngày ${dto.date} · ${m.total.toLocaleString('vi-VN')} ₫`,
          actor: { id: user.id, name: user.name },
        });
        return batchToApi(batch);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Hoá đơn gộp này (hoặc một đợt giao trong đó) vừa được người khác ghi nhận.');
      throw e;
    }
  }

  /** Gỡ ghi nhận cả hoá đơn gộp (nhập nhầm, huỷ trên cổng, hoặc khách đòi hoá đơn lẻ): các đợt giao trở lại danh sách chờ gộp. */
  async void(id: string, dto: DailyVoidDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "EInvoiceBatch" WHERE "id" = ${id} FOR UPDATE`;
      const b = await tx.eInvoiceBatch.findUnique({ where: { id }, include: { _count: { select: { items: true } } } });
      if (!b) throw new NotFoundException('Không tìm thấy hoá đơn gộp');
      if (b.status !== 'ISSUED') throw new BadRequestException('Hoá đơn gộp này đã được gỡ.');
      await assertNotAdjusted(tx, { originalBatchId: id }, 'gỡ ghi nhận');
      await assertOpenPeriod(tx, b.issueDate, 'Hoá đơn điện tử');
      const reason = dto.reason.trim();
      const done = await tx.eInvoiceBatch.update({ where: { id }, data: { status: 'VOID', reason }, include: { _count: { select: { items: true } } } });
      await tx.eInvoiceBatchItem.updateMany({ where: { batchId: id }, data: { isLive: false } });
      await this.audit.log(tx, {
        action: 'einvoice.batch_void', entityType: 'EInvoiceBatch', entityId: id, entityCode: `${b.templateCode}${b.series}-${b.number}`,
        summary: `Gỡ ghi nhận hoá đơn gộp ${b.templateCode}${b.series} số ${b.number} (${b._count.items} đơn bán lẻ ngày ${toDay(b.date)}): ${reason}`,
        actor: { id: user.id, name: user.name },
      });
      return batchToApi(done);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('einvoice/daily')
export class EInvoiceBatchController {
  constructor(private readonly batches: EInvoiceBatchService) {}

  @RequirePermissions('einvoice.view')
  @Get()
  day(@Query('date') date: string | undefined, @CurrentUser() user: AuthUser) {
    const d = date ?? vnDay();
    if (!DAY.test(d)) throw new BadRequestException('Ngày phải có dạng YYYY-MM-DD');
    return this.batches.day(d, user);
  }

  @RequirePermissions('einvoice.view')
  @Post('export-data')
  @HttpCode(HttpStatus.OK)
  exportData(@Body() dto: DailyExportDto, @CurrentUser() user: AuthUser) {
    return this.batches.exportData(dto, user);
  }

  @RequirePermissions('einvoice.issue')
  @Post('record')
  @HttpCode(HttpStatus.OK)
  record(@Body() dto: DailyRecordDto, @CurrentUser() user: AuthUser) {
    return this.batches.record(dto, user);
  }

  @RequirePermissions('einvoice.issue')
  @Post(':id/void')
  @HttpCode(HttpStatus.OK)
  void(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DailyVoidDto, @CurrentUser() user: AuthUser) {
    return this.batches.void(id, dto, user);
  }
}

@Module({
  imports: [EInvoiceModule],
  controllers: [EInvoiceBatchController],
  providers: [EInvoiceBatchService],
})
export class EInvoiceBatchModule {}
