import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsInt, IsNumber, IsOptional, IsPositive, Max, Min, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequireAnyPermission, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalDay, OptionalText, Text } from '../../common/dto.js';
import { vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { Buyer, buyerLabel, isLive, retailBuyerIssue, storedBuyer } from '../einvoice/einvoice.rules.js';
import { RetailShiftsService } from './retail-shifts.js';
import { SalesService } from './sales.service.js';

type Tx = Prisma.TransactionClient;

export const RETAIL_SOURCE = 'Bán lẻ tại quầy';

export class RetailLineDto {
  @Text(60) productId!: string;
  @Text(30) unit!: string;
  @OptionalText(30) unitName?: string;
  @IsNumber() @IsPositive({ message: 'Số lượng phải lớn hơn 0' }) quantity!: number;
  @IsNumber() @Min(0) unitPrice!: number;
  @IsOptional() @IsNumber() @Min(0) discountAmount?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) vatRate?: number;
}

/** Người mua lấy hoá đơn của một đơn bán lẻ. */
export class RetailBuyerDto {
  @OptionalText(400) companyName?: string;
  @OptionalText(200) name?: string;
  @OptionalText(20) taxCode?: string;
  @OptionalText(20) idNumber?: string;
  @OptionalText(500) address?: string;
  @OptionalText(200) email?: string;
  @OptionalText(30) phone?: string;
}

export class RetailBuyerUpdateDto {
  /** Trống = khách không lấy hoá đơn lẻ (đơn vào hoá đơn gộp theo ngày). */
  @IsOptional() @ValidateNested() @Type(() => RetailBuyerDto) buyer?: RetailBuyerDto | null;
}

/** The buyer to keep on the đơn, or a 400 saying what is missing. */
function checkedBuyer(dto: RetailBuyerDto): Buyer {
  const b = storedBuyer(dto);
  const why = retailBuyerIssue(b);
  if (why) throw new BadRequestException(why);
  return b!;
}

/** Phần khách trả vào quỹ thứ hai: ví dụ một ít tiền mặt, còn lại chuyển khoản. */
export class SecondPaymentDto {
  @Text(60) accountId!: string;
  @IsInt() @IsPositive({ message: 'Số tiền trả bằng cách thứ hai phải lớn hơn 0' }) amount!: number;
}

export class RetailSaleDto {
  @Text(60) warehouseId!: string;
  /** Quỹ nhận tiền (tiền mặt tại quầy, hoặc tài khoản ngân hàng khi khách chuyển khoản). */
  @Text(60) accountId!: string;
  /** Khách trả hai cách: phần này vào quỹ thứ hai, phần còn lại vào `accountId`. */
  @IsOptional() @ValidateNested() @Type(() => SecondPaymentDto) second?: SecondPaymentDto;
  /** Ca đang mở của quầy; trống = ca đang mở của quỹ tiền mặt nhận tiền, nếu có. */
  @OptionalText(60) shiftId?: string;
  @IsOptional() @IsNumber() @Min(0) discountAmount?: number;
  /** Tổng tiền màn hình đã báo khách: máy chủ tính lại, lệch (giá vừa đổi) thì từ chối thay vì thu sai. */
  @IsNumber() @Min(0) amount!: number;
  @OptionalDay() date?: string;
  @OptionalText(1000) note?: string;
  @IsArray() @ArrayMinSize(1, { message: 'Chưa có hàng nào trong giỏ' }) @ValidateNested({ each: true }) @Type(() => RetailLineDto)
  lines!: RetailLineDto[];
  /** Khách lấy hoá đơn: người mua ghi trên hoá đơn lẻ của đơn này. Không có = không lấy hoá đơn lẻ. */
  @IsOptional() @ValidateNested() @Type(() => RetailBuyerDto) buyer?: RetailBuyerDto;
}

/**
 * Bán lẻ tại quầy: lập đơn cho "Khách lẻ", giao toàn bộ từ một kho và thu đủ tiền vào một quỹ trong cùng một transaction,
 * qua đúng các bước của đơn thường (kiểm giá, xuất kho, phiếu thu, sổ cái). Lỗi ở bước nào thì không để lại gì.
 */
@Injectable()
export class RetailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly sales: SalesService,
    private readonly shifts: RetailShiftsService,
  ) {}

  /** Khách lẻ dùng chung; tạo khi chưa có (mỗi doanh nghiệp một dòng, chỉ mục duy nhất giữ việc này). */
  async walkIn(tx: Tx | PrismaService = this.prisma) {
    const found = await tx.customer.findFirst({ where: { isWalkIn: true }, select: { id: true, code: true, name: true, priceListId: true } });
    if (found) return found;
    const run = async (t: Tx) => {
      const c = await t.customer.create({
        data: { code: await this.sequences.nextCode('KH', t), name: 'Khách lẻ', type: 'LE', isWalkIn: true, note: 'Khách mua tại quầy không để lại thông tin' },
        select: { id: true, code: true, name: true, priceListId: true },
      });
      await this.audit.log(t, { action: 'customer.create', entityType: 'Customer', entityId: c.id, entityCode: c.code, summary: `Tạo khách lẻ ${c.code} cho bán tại quầy` });
      return c;
    };
    return tx === this.prisma ? this.prisma.$transaction(run) : run(tx as Tx);
  }

  async config() {
    const customer = await this.walkIn();
    const [list, warehouses, accounts, openShifts] = await Promise.all([
      customer.priceListId
        ? this.prisma.priceList.findUnique({ where: { id: customer.priceListId }, select: { isActive: true, items: { select: { productId: true, unitName: true, price: true } } } })
        : null,
      this.prisma.warehouse.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this.prisma.cashAccount.findMany({
        // Thông tin chuyển khoản: quầy hiện mã VietQR cho khách quét khi thu vào tài khoản ngân hàng.
        where: { isActive: true },
        select: { id: true, name: true, type: true, isDefault: true, bankName: true, bankBin: true, accountNumber: true, accountHolder: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.shifts.openShifts(),
    ]);
    // Bảng giá riêng của khách lẻ (nếu gán): màn quầy tính giá giống máy chủ mà không cần quyền xem bảng giá.
    const priceItems = list?.isActive ? list.items.map((x) => ({ productId: x.productId, unitName: x.unitName, price: x.price.toNumber() })) : [];
    return { customer, priceItems, warehouses, accounts, openShifts };
  }

  async sell(dto: RetailSaleDto, user: AuthUser) {
    if (!user.permissions.includes('voucher.create_receipt')) throw new ForbiddenException('Bán lẻ thu tiền ngay — chức vụ của bạn cần thêm quyền "Lập phiếu thu".');
    const date = dto.date ?? vnDay();
    const buyer = dto.buyer ? checkedBuyer(dto.buyer) : null;
    return this.prisma.$transaction(async (tx) => {
      const second = dto.second;
      if (second && second.accountId === dto.accountId) throw new BadRequestException('Hai cách trả phải vào hai quỹ khác nhau.');
      if (second && !(second.amount < dto.amount)) throw new BadRequestException('Phần trả bằng cách thứ hai phải nhỏ hơn tổng tiền.');
      const accountIds = [dto.accountId, ...(second ? [second.accountId] : [])];
      const warehouse = await tx.warehouse.findUnique({ where: { id: dto.warehouseId }, select: { isActive: true } });
      const accounts = await tx.cashAccount.findMany({ where: { id: { in: accountIds }, isActive: true }, select: { id: true, type: true } });
      if (!warehouse?.isActive) throw new BadRequestException('Kho bán không tồn tại hoặc đã ngừng dùng.');
      if (accounts.length !== accountIds.length) throw new BadRequestException('Quỹ nhận tiền không tồn tại hoặc đã ngừng dùng.');
      const retailShiftId = await this.shifts.attach(tx, dto.shiftId, accounts.filter((a) => a.type === 'TIEN_MAT').map((a) => a.id));
      const customer = await this.walkIn(tx);

      const order = await this.sales.createIn(tx, {
        customerId: customer.id, tagIds: [], orderDate: date, source: RETAIL_SOURCE, description: dto.note,
        discountAmount: dto.discountAmount ?? 0, payNowAccountId: dto.accountId,
        lines: dto.lines.map((l) => ({ ...l, warehouseId: dto.warehouseId })),
      }, user, { retail: true });
      if (order.totalOrder !== dto.amount) {
        throw new BadRequestException(`Tổng tiền tính lại là ${vnd(order.totalOrder)}, khác số trên màn hình ${vnd(dto.amount)} — tải lại giá rồi thanh toán lại.`);
      }
      if (buyer || retailShiftId) {
        await tx.salesOrder.update({ where: { id: order.id }, data: { retailShiftId, ...(buyer && { invoiceBuyer: buyer as unknown as Prisma.InputJsonValue }) } });
      }

      const items = order.lines.map((l, lineIndex) => ({ lineIndex, quantity: l.quantity.toNumber(), warehouseId: dto.warehouseId }));
      return this.sales.deliverIn(tx, order.id, { date, items }, user, second);
    });
  }

  /**
   * Khách quay lại xin hoá đơn (hoặc thôi không lấy) sau khi đã thanh toán: đổi người mua của một đơn bán lẻ chưa có hoá đơn.
   * Khi hoá đơn đã ghi nhận thì phải gỡ ghi nhận trước — hoá đơn đã gửi cơ quan thuế không đổi người mua ở đây.
   */
  async setBuyer(id: string, dto: RetailBuyerUpdateDto, user: AuthUser) {
    const buyer = dto.buyer ? checkedBuyer(dto.buyer) : null;
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${id} FOR UPDATE`;
      const o = await tx.salesOrder.findUnique({
        where: { id }, select: { code: true, isRetail: true, status: true, einvoices: { where: { kind: 'ORIGINAL' }, select: { status: true } } },
      });
      if (!o) throw new NotFoundException('Không tìm thấy đơn hàng');
      if (!o.isRetail) throw new BadRequestException(`${o.code} không phải đơn bán lẻ — người mua trên hoá đơn lấy theo khách hàng của đơn.`);
      if (o.status === 'HUY') throw new BadRequestException(`${o.code} đã huỷ.`);
      if (o.einvoices.some((e) => isLive(e.status))) throw new BadRequestException(`${o.code} đã có hoá đơn — gỡ ghi nhận hoá đơn trước khi đổi người mua.`);
      if (await tx.eInvoiceBatchItem.count({ where: { orderId: id, isLive: true } })) {
        throw new BadRequestException(`${o.code} đã nằm trong hoá đơn gộp theo ngày — gỡ ghi nhận hoá đơn gộp trước khi ghi người mua.`);
      }
      await tx.salesOrder.update({ where: { id }, data: { invoiceBuyer: buyer ? (buyer as unknown as Prisma.InputJsonValue) : Prisma.DbNull } });
      await this.audit.log(tx, {
        action: 'order.invoice_buyer', entityType: 'SalesOrder', entityId: id, entityCode: o.code,
        summary: buyer ? `Ghi người mua lấy hoá đơn cho ${o.code}: ${buyerLabel(buyer)}${buyer.taxCode ? ` (MST ${buyer.taxCode})` : ''}` : `Bỏ người mua lấy hoá đơn của ${o.code}`,
        actor: { id: user.id, name: user.name },
      });
      return { id, invoiceBuyer: buyer };
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('retail-sales')
export class RetailController {
  constructor(private readonly retail: RetailService) {}

  /** Khách lẻ, kho và quỹ đang dùng: đủ để mở màn bán tại quầy mà không cần quyền xem danh mục. */
  @RequirePermissions('order.retail')
  @Get('config')
  config() {
    return this.retail.config();
  }

  @RequirePermissions('order.retail')
  @Post()
  sell(@Body() dto: RetailSaleDto, @CurrentUser() user: AuthUser) {
    return this.retail.sell(dto, user);
  }

  /** Thu ngân (lúc khách quay lại) hoặc kế toán (trên trang hoá đơn bán ra). */
  @RequireAnyPermission('order.retail', 'einvoice.issue')
  @Put(':id/buyer')
  setBuyer(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RetailBuyerUpdateDto, @CurrentUser() user: AuthUser) {
    return this.retail.setBuyer(id, dto, user);
  }
}
