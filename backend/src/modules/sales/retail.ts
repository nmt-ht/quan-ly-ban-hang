import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Post, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsNumber, IsOptional, IsPositive, Max, Min, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalDay, OptionalText, Text } from '../../common/dto.js';
import { vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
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

export class RetailSaleDto {
  @Text(60) warehouseId!: string;
  /** Quỹ nhận tiền (tiền mặt tại quầy, hoặc tài khoản ngân hàng khi khách chuyển khoản). */
  @Text(60) accountId!: string;
  @IsOptional() @IsNumber() @Min(0) discountAmount?: number;
  /** Tổng tiền màn hình đã báo khách: máy chủ tính lại, lệch (giá vừa đổi) thì từ chối thay vì thu sai. */
  @IsNumber() @Min(0) amount!: number;
  @OptionalDay() date?: string;
  @OptionalText(1000) note?: string;
  @IsArray() @ArrayMinSize(1, { message: 'Chưa có hàng nào trong giỏ' }) @ValidateNested({ each: true }) @Type(() => RetailLineDto)
  lines!: RetailLineDto[];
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
    const [list, warehouses, accounts] = await Promise.all([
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
    ]);
    // Bảng giá riêng của khách lẻ (nếu gán): màn quầy tính giá giống máy chủ mà không cần quyền xem bảng giá.
    const priceItems = list?.isActive ? list.items.map((x) => ({ productId: x.productId, unitName: x.unitName, price: x.price.toNumber() })) : [];
    return { customer, priceItems, warehouses, accounts };
  }

  async sell(dto: RetailSaleDto, user: AuthUser) {
    if (!user.permissions.includes('voucher.create_receipt')) throw new ForbiddenException('Bán lẻ thu tiền ngay — chức vụ của bạn cần thêm quyền "Lập phiếu thu".');
    const date = dto.date ?? vnDay();
    return this.prisma.$transaction(async (tx) => {
      const [warehouse, account] = await Promise.all([
        tx.warehouse.findUnique({ where: { id: dto.warehouseId }, select: { isActive: true } }),
        tx.cashAccount.findUnique({ where: { id: dto.accountId }, select: { isActive: true } }),
      ]);
      if (!warehouse?.isActive) throw new BadRequestException('Kho bán không tồn tại hoặc đã ngừng dùng.');
      if (!account?.isActive) throw new BadRequestException('Quỹ nhận tiền không tồn tại hoặc đã ngừng dùng.');
      const customer = await this.walkIn(tx);

      const order = await this.sales.createIn(tx, {
        customerId: customer.id, tagIds: [], orderDate: date, source: RETAIL_SOURCE, description: dto.note,
        discountAmount: dto.discountAmount ?? 0, payNowAccountId: dto.accountId,
        lines: dto.lines.map((l) => ({ ...l, warehouseId: dto.warehouseId })),
      }, user, { retail: true });
      if (order.totalOrder !== dto.amount) {
        throw new BadRequestException(`Tổng tiền tính lại là ${vnd(order.totalOrder)}, khác số trên màn hình ${vnd(dto.amount)} — tải lại giá rồi thanh toán lại.`);
      }

      const items = order.lines.map((l, lineIndex) => ({ lineIndex, quantity: l.quantity.toNumber(), warehouseId: dto.warehouseId }));
      return this.sales.deliverIn(tx, order.id, { date, items }, user);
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
}
