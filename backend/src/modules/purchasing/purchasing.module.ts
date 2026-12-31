import { Body, Controller, Get, HttpCode, HttpStatus, Module, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsInt, IsISO8601, IsNumber, IsOptional, IsPositive, Matches, Max, Min, ValidateNested } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequireAnyPermission, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalDay, OptionalText, Text } from '../../common/dto.js';
import { SupplierInvoiceDto } from './supplier-invoice.dto.js';
import { PurchaseBillsController, PurchaseBillsService } from './purchase-bills.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { AccountingModule } from '../accounting/accounting.module.js';
import { PurchaseOrdersService, withoutPrices } from './purchase-orders.service.js';
import { listParam, parsePageQuery, windowStart } from '../../common/paging.js';
import { PurchaseOrderPageQuery } from './purchase-order-page.js';
import { seesPurchasePrices } from '../../common/purchase-prices.js';
import { PayablesService } from './payables.service.js';
import { PurchaseReturnsController, PurchaseReturnsService } from './purchase-returns.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MESSAGE = { message: 'Ngày phải có dạng YYYY-MM-DD' };

export class OrderLineDto {
  @Text(60) productId!: string;
  @IsNumber() @IsPositive({ message: 'Số lượng phải lớn hơn 0' }) quantity!: number;
  @IsNumber() @Min(0) unitPrice!: number;
  /** Đơn giá nguyên tệ; có thì đơn giá VND tính lại từ tỷ giá của đơn. */
  @IsOptional() @IsNumber() @Min(0) unitPriceFx?: number;
  @OptionalText(30) unitName?: string;
  @IsOptional() @IsNumber() @IsPositive() ratioToBase?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) vatRate?: number;
  @OptionalText(60) warehouseId?: string;
}

export class OrderDto {
  @Text(60) supplierId!: string;
  @Matches(DAY, DAY_MESSAGE) date!: string;
  /** Ngày nhà cung cấp hẹn giao. */
  @OptionalDay() expectedDate?: string;
  @OptionalText(1000) note?: string;
  /** Hợp đồng mua mà đơn thực hiện. */
  @OptionalText(60) contractId?: string;
  @IsOptional() @Matches(/^(?!VND)[A-Z]{3}$/, { message: 'Loại tiền là mã 3 chữ cái khác VND, VD USD' }) currency?: string;
  @IsOptional() @IsNumber() @IsPositive({ message: 'Tỷ giá phải lớn hơn 0' }) exchangeRate?: number;
  @IsArray() @ArrayMinSize(1, { message: 'Thêm ít nhất một dòng hàng' }) @ValidateNested({ each: true }) @Type(() => OrderLineDto)
  lines!: OrderLineDto[];
  @IsOptional() @IsISO8601() updatedAt?: string;
}

export class ReceiptItemDto {
  @IsInt() @Min(0) lineIndex!: number;
  @IsNumber() @Min(0) quantity!: number; // in the line's unit
  @Text(60) warehouseId!: string;
}

export class ReceiptDto extends SupplierInvoiceDto {
  @Matches(DAY, DAY_MESSAGE) date!: string;
  @OptionalText(300) note?: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => ReceiptItemDto) items!: ReceiptItemDto[];
}

export class ExpectedDateDto {
  @OptionalDay() date?: string;
}

export class CancelDto {
  @OptionalText(300) reason?: string;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('purchase-orders')
export class PurchaseOrdersController {
  constructor(private readonly orders: PurchaseOrdersService) {}

  // Reads are open to every signed-in user: stock ("sắp về"), suppliers and debts show them — giá nhập only to who may
  // see it (seesPurchasePrices); Thủ kho receives goods by quantity.
  // `?recentDays=90` (what the app loads at sign-in, Pha 1.1): open orders plus the last 90 days. `?ids=` / `?codes=`: just
  // those (at most 500), for screens showing older ones.
  @Get()
  async findAll(@CurrentUser() user: AuthUser, @Query('recentDays') recentDays?: string, @Query('ids') ids?: string, @Query('codes') codes?: string) {
    const rows = await this.orders.findAll(windowStart(recentDays), { ids: listParam(ids), codes: listParam(codes) });
    return seesPurchasePrices(user) ? rows : rows.map(withoutPrices);
  }

  /** Danh sách theo trang: lọc, tìm không dấu, sắp xếp, tổng của mọi đơn khớp (Pha 1.1). Declared before :id. */
  @Get('page')
  async page(@Query() raw: Record<string, unknown>, @CurrentUser() user: AuthUser) {
    return this.orders.page(await parsePageQuery(PurchaseOrderPageQuery, raw, ['status', 'createdBy']), seesPurchasePrices(user));
  }

  /** Số đơn nhập của từng nhà cung cấp trên toàn bộ lịch sử. */
  @Get('supplier-stats')
  supplierStats() {
    return this.orders.supplierStats();
  }

  @Get(':id')
  async findOne(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const o = await this.orders.findOne(id);
    return seesPurchasePrices(user) ? o : withoutPrices(o);
  }

  @RequirePermissions('purchase.create')
  @Post()
  create(@Body() dto: OrderDto, @CurrentUser() user: AuthUser) {
    return this.orders.create(dto, user.id);
  }

  @RequirePermissions('purchase.update')
  @Put(':id')
  update(@Param('id') id: string, @Body() dto: OrderDto) {
    return this.orders.update(id, dto);
  }

  @RequirePermissions('purchase.update')
  @Put(':id/expected-date')
  setExpectedDate(@Param('id') id: string, @Body() dto: ExpectedDateDto) {
    return this.orders.setExpectedDate(id, dto.date);
  }

  // Gửi NCC is the approval step ("Duyệt đơn nhập hàng").
  @RequirePermissions('purchase.approve')
  @Post(':id/send')
  @HttpCode(HttpStatus.OK)
  send(@Param('id') id: string) {
    return this.orders.send(id);
  }

  @RequirePermissions('purchase.receive')
  @Post(':id/receive')
  @HttpCode(HttpStatus.OK)
  async receive(@Param('id') id: string, @Body() dto: ReceiptDto, @CurrentUser() user: AuthUser) {
    const o = await this.orders.receive(id, dto, user);
    return seesPurchasePrices(user) ? o : withoutPrices(o);
  }

  // Hoá đơn về sau hàng và thường do kế toán nhập: Thủ kho (nhận hàng) hoặc người ghi sổ được bổ sung số hoá đơn.
  @RequireAnyPermission('purchase.receive', 'accounting.manual')
  @Put(':id/receipts/:receiptId/invoice')
  async setReceiptInvoice(@Param('id') id: string, @Param('receiptId') receiptId: string, @Body() dto: SupplierInvoiceDto, @CurrentUser() user: AuthUser) {
    const o = await this.orders.setReceiptInvoice(id, receiptId, dto);
    return seesPurchasePrices(user) ? o : withoutPrices(o);
  }

  @RequirePermissions('purchase.update')
  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  complete(@Param('id') id: string) {
    return this.orders.complete(id);
  }

  @RequirePermissions('purchase.cancel')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelDto) {
    return this.orders.cancel(id, dto.reason);
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('payables')
export class PayablesController {
  constructor(private readonly payables: PayablesService) {}

  /** Công nợ phải trả per supplier: open items, aging, sổ chi tiết. `?today=YYYY-MM-DD` for a past view. */
  @RequirePermissions('debt.view')
  @Get()
  rows(@Query('today') today?: string) {
    return this.payables.rows(today && DAY.test(today) ? today : undefined);
  }
}

@Module({
  imports: [InventoryModule, AccountingModule],
  controllers: [PurchaseOrdersController, PurchaseReturnsController, PurchaseBillsController, PayablesController],
  providers: [PurchaseOrdersService, PurchaseReturnsService, PurchaseBillsService, PayablesService],
  exports: [PurchaseOrdersService, PayablesService],
})
export class PurchasingModule {}
