// Hoá đơn điều chỉnh và thay thế lập trên cổng của nhà cung cấp, ghi nhận số tại đây. Điều chỉnh: theo phiếu trả hàng hoặc phiếu giảm giá lập
// sau hoá đơn, số tiền lấy từ phiếu nên bảng kê bán ra khớp thuế phải nộp trên sổ cái. Thay thế: cùng số tiền, sửa thông tin người mua hoặc
// nội dung ghi sai; hoá đơn cũ chuyển sang "Đã thay thế".
import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, HttpStatus, Injectable, Module, NotFoundException, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { OptionalText } from '../../common/dto.js';
import { assertOpenPeriod } from '../../common/period-lock.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { lockOrderFor, orderVisibleTo } from '../sales/order-access.js';
import { ALLOWANCE_KIND } from '../sales/allowances.js';
import { CutLine, adjustData, needsAdjust, returnTaxable } from './adjust.rules.js';
import { EXTERNAL_PROVIDER, INVOICE_NUMBER, NO_BUYER, SERIES, buyerIssue, buyerLabel, isLive, numberKey, seriesIssue, storedBuyer } from './einvoice.rules.js';
import { assertNotAdjusted, invoiceNumberHolder, lockInvoiceNumber } from './einvoice-guards.js';
import { einvoiceToApi } from './einvoice.module.js';

type Db = Prisma.TransactionClient | PrismaService;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LIVE = { notIn: ['FAILED', 'VOID'] };
const json = (v: unknown) => v as Prisma.InputJsonValue;
const vnDate = (d: string) => d.split('-').reverse().join('/');

class InvoiceNoDto {
  @IsIn(['1', '2']) templateCode!: '1' | '2';
  @Matches(SERIES, { message: 'Ký hiệu hoá đơn không đúng dạng (ví dụ C26TAA)' }) series!: string;
  @Matches(INVOICE_NUMBER, { message: 'Số hoá đơn gồm 1–8 chữ số' }) number!: string;
  @Matches(DAY, { message: 'Ngày hoá đơn phải có dạng YYYY-MM-DD' }) issueDate!: string;
}

export class AdjustRefDto {
  @IsIn(['RETURN', 'ALLOWANCE']) source!: 'RETURN' | 'ALLOWANCE';
  @IsUUID() sourceId!: string;
}

export class AdjustExportDto {
  @IsArray() @ArrayMinSize(1, { message: 'Chưa chọn phiếu nào' }) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => AdjustRefDto) items!: AdjustRefDto[];
}

export class AdjustRecordDto extends InvoiceNoDto {
  /** Phiếu trả hàng (TH…) hoặc phiếu giảm giá (GG…). */
  @IsIn(['RETURN', 'ALLOWANCE']) source!: 'RETURN' | 'ALLOWANCE';
  @IsUUID() sourceId!: string;
  /** Hoá đơn được điều chỉnh khi đơn có nhiều hoá đơn; trống = hoá đơn gần nhất. */
  @IsOptional() @IsUUID() originalId?: string;
}

export class ReplaceBuyerDto {
  @OptionalText(400) companyName?: string;
  @OptionalText(200) name?: string;
  @OptionalText(20) taxCode?: string;
  @OptionalText(500) address?: string;
  @OptionalText(200) email?: string;
}

export class ReplaceRecordDto extends InvoiceNoDto {
  @IsUUID() originalId!: string;
  @IsString() @MinLength(3, { message: 'Nhập lý do thay thế (ít nhất 3 ký tự)' }) @MaxLength(300) reason!: string;
  /** Người mua trên hoá đơn mới; trống = như hoá đơn cũ. */
  @IsOptional() @ValidateNested() @Type(() => ReplaceBuyerDto) buyer?: ReplaceBuyerDto;
}

const NO = { templateCode: true, series: true, number: true } as const;
const ORDER = {
  select: {
    id: true, code: true, status: true, isRetail: true, invoiceBuyer: true, customer: { select: { name: true, companyName: true } },
    einvoices: {
      where: { kind: { in: ['ORIGINAL', 'REPLACE'] }, status: { in: ['ISSUED', 'REPLACED'] } }, orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }],
      select: { id: true, kind: true, status: true, issueDate: true, createdAt: true, buyer: true, total: true, ...NO },
    },
    deliveries: { select: { batchItems: { where: { isLive: true }, select: { batch: { select: { id: true, issueDate: true, createdAt: true, total: true, ...NO } } } } } },
  },
} as const satisfies Prisma.SalesOrderDefaultArgs;
const LINE = { orderLine: { select: { unit: true, unitName: true, vatRate: true, product: { select: { name: true } } } } } as const;
const RETURN = { order: ORDER, lines: { orderBy: { sortOrder: 'asc' }, include: LINE } } as const satisfies Prisma.SalesReturnInclude;
const ALLOWANCE = { order: ORDER } as const satisfies Prisma.SalesAllowanceInclude;

type OrderRow = Prisma.SalesOrderGetPayload<typeof ORDER>;
interface Original { id: string; batch: boolean; label: string; issueDate: string; total: number; buyer: unknown }
interface Doc { source: 'RETURN' | 'ALLOWANCE'; id: string; code: string; date: string; reason: string; amount: number; createdAt: Date; order: OrderRow }

/** Các hoá đơn còn hiệu lực của đơn, gần nhất trước: cái nào cũng có thể là hoá đơn được điều chỉnh. */
function originalsOf(o: OrderRow): Original[] {
  const label = (x: { templateCode: string; series: string; number: string | null }) => `${x.templateCode}${x.series} số ${x.number ?? ''}`;
  return [
    ...o.einvoices.filter((e) => e.status === 'ISSUED').map((e) => ({ id: e.id, batch: false, label: label(e), issueDate: toDay(e.issueDate)!, total: e.total.toNumber(), buyer: e.buyer })),
    ...o.deliveries.flatMap((d) => d.batchItems).map(({ batch: b }) => ({ id: b.id, batch: true, label: `${label(b)} (gộp)`, issueDate: toDay(b.issueDate)!, total: b.total.toNumber(), buyer: NO_BUYER })),
  ];
}

function needs(d: Pick<Doc, 'createdAt' | 'order'>): boolean {
  const o = d.order;
  if (o.status === 'HUY') return false;
  const at = [...o.einvoices.filter((e) => e.kind === 'ORIGINAL').map((e) => e.createdAt), ...o.deliveries.flatMap((x) => x.batchItems).map((x) => x.batch.createdAt)];
  return needsAdjust(d, at, o.isRetail && !storedBuyer(o.invoiceBuyer) && o.deliveries.length === 1);
}

@Injectable()
export class EInvoiceAdjustService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** Phiếu trả hàng, giảm giá lập trong khoảng ngày, đơn đã có hoá đơn mà phiếu chưa có hoá đơn điều chỉnh. Cũ nhất trước. */
  async pending(q: { from: string; to: string; search?: string }, user: AuthUser) {
    const where = {
      isCancelled: false, amount: { gt: 0 }, date: { gte: fromDay(q.from)!, lte: fromDay(q.to)! }, einvoices: { none: { kind: 'ADJUST', status: LIVE } },
      order: {
        AND: [orderVisibleTo(user)], status: { not: 'HUY' as const },
        OR: [{ einvoices: { some: { kind: 'ORIGINAL', status: { in: ['ISSUED', 'REPLACED'] } } } }, { deliveries: { some: { batchItems: { some: { isLive: true } } } } }],
      },
    };
    const [returns, allowances] = await Promise.all([
      this.prisma.salesReturn.findMany({ where, include: { order: ORDER } }),
      this.prisma.salesAllowance.findMany({ where, include: { order: ORDER } }),
    ]);
    const search = (q.search ?? '').trim().toLowerCase();
    const docs: Doc[] = [
      ...returns.map((r) => ({ ...r, source: 'RETURN' as const, date: toDay(r.date)!, amount: r.amount.toNumber() })),
      ...allowances.map((a) => ({ ...a, source: 'ALLOWANCE' as const, date: toDay(a.date)!, amount: a.amount.toNumber() })),
    ];
    const items = docs.filter(needs).map((d) => {
      const originals = originalsOf(d.order);
      const buyer = storedBuyer(originals[0]?.buyer);
      return {
        source: d.source, sourceId: d.id, code: d.code, date: d.date, reason: d.reason, amount: d.amount, orderId: d.order.id, orderCode: d.order.code,
        customerName: buyer ? buyerLabel(buyer) : d.order.customer.companyName?.trim() || d.order.customer.name,
        originals: originals.map(({ buyer: _b, ...x }) => x),
      };
    }).filter((i) => !search || `${i.code} ${i.orderCode} ${i.customerName}`.toLowerCase().includes(search));
    items.sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code));
    return { from: q.from, to: q.to, items };
  }

  /** Những điều kiện chung của một số hoá đơn mới ghi nhận từ cổng; giữ khoá số đó đến hết giao dịch. */
  private async checkNumber(tx: Prisma.TransactionClient, dto: InvoiceNoDto): Promise<string> {
    const number = dto.number.trim();
    if (numberKey(number) === '0') throw new BadRequestException('Số hoá đơn bắt đầu từ 1.');
    if (dto.issueDate > vnDay()) throw new BadRequestException(`Ngày hoá đơn ${vnDate(dto.issueDate)} sau hôm nay.`);
    const why = seriesIssue(dto.series, dto.issueDate);
    if (why) throw new BadRequestException(why);
    await lockInvoiceNumber(tx, dto.templateCode, dto.series, number);
    const holder = await invoiceNumberHolder(tx, dto.templateCode, dto.series, number);
    if (holder) throw new ConflictException(`Hoá đơn ${dto.templateCode}${dto.series} số ${number} đã ghi nhận cho ${holder}.`);
    await assertOpenPeriod(tx, dto.issueDate, 'Hoá đơn điện tử');
    return number;
  }

  private async write<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(work);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Hoá đơn này vừa được người khác ghi nhận.');
      throw e;
    }
  }

  private async cuts(db: Db, source: Doc['source'], id: string): Promise<{ doc: Doc; lines: CutLine[] }> {
    if (source === 'RETURN') {
      const r = await db.salesReturn.findUnique({ where: { id }, include: RETURN });
      if (!r || r.isCancelled) throw new NotFoundException('Phiếu trả hàng không còn hiệu lực — tải lại danh sách.');
      return {
        doc: { ...r, source, date: toDay(r.date)!, amount: r.amount.toNumber() },
        lines: r.lines.map((l) => {
          const rate = l.orderLine.vatRate.toNumber(), amount = l.amount.toNumber(), taxable = returnTaxable(amount, rate, l.taxable?.toNumber() ?? null);
          return { name: l.orderLine.product.name, unit: l.orderLine.unitName ?? l.orderLine.unit, quantity: l.quantity.toNumber(), taxable, vat: amount - taxable, vatRate: rate };
        }),
      };
    }
    const a = await db.salesAllowance.findUnique({ where: { id }, include: { ...ALLOWANCE, lines: { orderBy: { sortOrder: 'asc' } } } });
    if (!a || a.isCancelled) throw new NotFoundException('Phiếu giảm giá không còn hiệu lực — tải lại danh sách.');
    const byId = new Map((await db.salesOrderLine.findMany({ where: { id: { in: a.lines.map((l) => l.orderLineId) } }, select: { id: true, ...LINE.orderLine.select } })).map((l) => [l.id, l]));
    return {
      doc: { ...a, source, date: toDay(a.date)!, amount: a.amount.toNumber() },
      lines: a.lines.map((l) => {
        const line = byId.get(l.orderLineId);
        return { name: `${ALLOWANCE_KIND[a.kind].label}: ${line?.product.name ?? ''}`, unit: '', quantity: null, taxable: l.taxable.toNumber(), vat: l.vat.toNumber(), vatRate: line?.vatRate.toNumber() ?? 0 };
      }),
    };
  }

  /** Nội dung các hoá đơn điều chỉnh để lập trên cổng: số lượng và tiền ghi âm, cùng dạng với dữ liệu xuất của hoá đơn gốc. */
  async exportData(dto: AdjustExportDto, user: AuthUser) {
    const visible = new Set((await this.prisma.salesOrder.findMany({
      where: { AND: [orderVisibleTo(user)], OR: [{ returns: { some: { id: { in: dto.items.map((i) => i.sourceId) } } } }, { allowances: { some: { id: { in: dto.items.map((i) => i.sourceId) } } } }] }, select: { id: true },
    })).map((o) => o.id));
    const out: { orderId: string; ref: string; orderCode: string; originalNo?: string; invoice?: object; error?: string }[] = [];
    for (const it of dto.items) {
      const { doc, lines } = await this.cuts(this.prisma, it.source, it.sourceId);
      if (!visible.has(doc.order.id)) throw new NotFoundException('Không tìm thấy đơn hàng');
      const [original] = originalsOf(doc.order), d = adjustData(lines);
      const head = { orderId: doc.order.id, ref: doc.code, orderCode: doc.order.code };
      if (!original || !needs(doc)) out.push({ ...head, error: `${doc.code} không cần hoá đơn điều chỉnh.` });
      else out.push({ ...head, originalNo: `${original.label} ngày ${vnDate(original.issueDate)}`, invoice: { issueDate: vnDay(), buyer: storedBuyer(original.buyer) ?? NO_BUYER, lines: d.lines, taxable: d.taxable, vatAmount: d.vat, total: d.total } });
    }
    return out;
  }

  /** Ghi nhận số hoá đơn điều chỉnh giảm cho một phiếu trả hàng hoặc giảm giá. */
  async recordAdjust(dto: AdjustRecordDto, user: AuthUser) {
    return this.write(async (tx) => {
      const { doc: seen } = await this.cuts(tx, dto.source, dto.sourceId);
      await lockOrderFor(tx, seen.order.id, user);
      for (const o of originalsOf(seen.order).filter((x) => x.batch)) await tx.$queryRaw`SELECT "id" FROM "EInvoiceBatch" WHERE "id" = ${o.id} FOR UPDATE`;
      // Đọc lại sau khi khoá: phiếu hoặc hoá đơn có thể vừa bị huỷ.
      const { doc, lines } = await this.cuts(tx, dto.source, dto.sourceId);
      const part = dto.source === 'RETURN' ? { returnId: doc.id } : { allowanceId: doc.id };
      const before = await tx.eInvoice.findMany({ where: { kind: 'ADJUST', ...part }, select: { status: true } });
      if (before.some((x) => isLive(x.status))) throw new ConflictException(`${doc.code} đã có hoá đơn điều chỉnh.`);
      if (!needs(doc)) throw new BadRequestException(`${doc.code} không cần hoá đơn điều chỉnh: đơn ${doc.order.code} chưa có hoá đơn, hoặc hoá đơn đã trừ phiếu này.`);
      const originals = originalsOf(doc.order);
      const original = dto.originalId ? originals.find((x) => x.id === dto.originalId) : originals[0];
      if (!original) throw new BadRequestException('Hoá đơn được điều chỉnh không còn hiệu lực — tải lại danh sách.');
      const floor = original.issueDate > doc.date ? original.issueDate : doc.date;
      if (dto.issueDate < floor) throw new BadRequestException(`Ngày hoá đơn điều chỉnh không được trước ${vnDate(floor)} (ngày hoá đơn gốc và ngày phiếu ${doc.code}).`);
      const number = await this.checkNumber(tx, dto);
      const d = adjustData(lines);
      if (d.total !== -doc.amount) throw new BadRequestException(`${doc.code}: tổng các dòng khác số tiền của phiếu — kiểm tra lại phiếu trước khi ghi nhận.`);
      const row = await tx.eInvoice.create({
        data: {
          kind: 'ADJUST', status: 'ISSUED', orderId: doc.order.id, ...part, ...(original.batch ? { originalBatchId: original.id } : { originalId: original.id }),
          partnerKey: `${doc.order.code}-${doc.code}-A${before.length + 1}`.slice(0, 50), provider: EXTERNAL_PROVIDER, templateCode: dto.templateCode, series: dto.series, number,
          issueDate: fromDay(dto.issueDate)!, buyer: json(original.buyer), lines: json(d.lines), taxable: d.taxable, vat: d.vat, total: d.total,
          reason: `${doc.code}: ${doc.reason}`, createdById: user.id,
        },
      });
      await this.audit.log(tx, {
        action: 'einvoice.adjust', entityType: 'EInvoice', entityId: row.id, entityCode: doc.order.code, related: [doc.code],
        summary: `Ghi nhận hoá đơn điều chỉnh ${dto.templateCode}${dto.series} số ${number} cho ${doc.code} (điều chỉnh hoá đơn ${original.label}) · ${d.total.toLocaleString('vi-VN')} ₫`,
        actor: { id: user.id, name: user.name },
      });
      return einvoiceToApi(row);
    });
  }

  /** Ghi nhận số hoá đơn thay thế một hoá đơn ghi sai; số tiền giữ nguyên, kê khai vào kỳ của hoá đơn gốc. */
  async recordReplace(dto: ReplaceRecordDto, user: AuthUser) {
    return this.write(async (tx) => {
      const seen = await tx.eInvoice.findUnique({ where: { id: dto.originalId }, select: { orderId: true } });
      if (!seen) throw new NotFoundException('Không tìm thấy hoá đơn điện tử');
      await lockOrderFor(tx, seen.orderId, user);
      const old = await tx.eInvoice.findUniqueOrThrow({ where: { id: dto.originalId }, include: { order: { select: { code: true } } } });
      const oldNo = `${old.templateCode}${old.series} số ${old.number ?? ''}`;
      if (old.status !== 'ISSUED' || old.provider !== EXTERNAL_PROVIDER) throw new BadRequestException('Chỉ thay thế được hoá đơn đã ghi nhận từ cổng ngoài và còn hiệu lực.');
      if (old.kind === 'ADJUST') throw new BadRequestException('Hoá đơn điều chỉnh ghi sai thì gỡ ghi nhận rồi ghi lại, không lập hoá đơn thay thế.');
      await assertNotAdjusted(tx, { originalId: old.id }, 'thay thế');
      if (dto.issueDate < toDay(old.issueDate)!) throw new BadRequestException(`Ngày hoá đơn thay thế không được trước ngày hoá đơn gốc ${vnDate(toDay(old.issueDate)!)}.`);
      const was = storedBuyer(old.buyer);
      const buyer = dto.buyer ? storedBuyer({ idNumber: was?.idNumber, phone: was?.phone, ...dto.buyer }) : was;
      if (dto.buyer) {
        const why = buyer ? buyerIssue(buyer) : 'Nhập họ tên người mua hoặc tên đơn vị trên hoá đơn thay thế.';
        if (why) throw new BadRequestException(why);
      }
      const number = await this.checkNumber(tx, dto);
      const attempt = (await tx.eInvoice.count({ where: { kind: 'REPLACE', originalId: old.id } })) + 1;
      await tx.eInvoice.update({ where: { id: old.id }, data: { status: 'REPLACED' } });
      const reason = dto.reason.trim();
      const row = await tx.eInvoice.create({
        data: {
          kind: 'REPLACE', status: 'ISSUED', orderId: old.orderId, deliveryId: old.deliveryId, originalId: old.id, partnerKey: `${old.order.code}-O${old.id.slice(0, 8)}-R${attempt}`.slice(0, 50),
          provider: EXTERNAL_PROVIDER, templateCode: dto.templateCode, series: dto.series, number, issueDate: fromDay(dto.issueDate)!, periodDate: old.periodDate ?? old.issueDate,
          buyer: json(buyer ?? old.buyer), lines: json(old.lines), taxable: old.taxable, vat: old.vat, total: old.total,
          currency: old.currency, exchangeRate: old.exchangeRate, totalFx: old.totalFx, reason, createdById: user.id,
        },
      });
      await this.audit.log(tx, {
        action: 'einvoice.replace', entityType: 'EInvoice', entityId: row.id, entityCode: old.order.code,
        summary: `Ghi nhận hoá đơn ${dto.templateCode}${dto.series} số ${number} thay thế hoá đơn ${oldNo} của ${old.order.code}: ${reason}`,
        actor: { id: user.id, name: user.name },
      });
      return einvoiceToApi(row);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('einvoice/adjustments')
export class EInvoiceAdjustController {
  constructor(private readonly adjustments: EInvoiceAdjustService) {}

  @RequirePermissions('einvoice.view')
  @Get()
  pending(@CurrentUser() user: AuthUser, @Query('from') from?: string, @Query('to') to?: string, @Query('search') search?: string) {
    const end = to || vnDay(), start = from || toDay(new Date(fromDay(DAY.test(end) ? end : vnDay())!.getTime() - 31 * 86_400_000))!;
    if (!DAY.test(start) || !DAY.test(end)) throw new BadRequestException('Ngày phải có dạng YYYY-MM-DD');
    if (start > end) throw new BadRequestException('Từ ngày phải trước đến ngày.');
    return this.adjustments.pending({ from: start, to: end, search }, user);
  }

  @RequirePermissions('einvoice.view')
  @Post('export-data')
  @HttpCode(HttpStatus.OK)
  exportData(@Body() dto: AdjustExportDto, @CurrentUser() user: AuthUser) {
    return this.adjustments.exportData(dto, user);
  }

  @RequirePermissions('einvoice.issue')
  @Post('record')
  @HttpCode(HttpStatus.OK)
  record(@Body() dto: AdjustRecordDto, @CurrentUser() user: AuthUser) {
    return this.adjustments.recordAdjust(dto, user);
  }

  @RequirePermissions('einvoice.issue')
  @Post('replace')
  @HttpCode(HttpStatus.OK)
  replace(@Body() dto: ReplaceRecordDto, @CurrentUser() user: AuthUser) {
    return this.adjustments.recordReplace(dto, user);
  }
}

@Module({ controllers: [EInvoiceAdjustController], providers: [EInvoiceAdjustService], exports: [EInvoiceAdjustService] })
export class EInvoiceAdjustModule {}
