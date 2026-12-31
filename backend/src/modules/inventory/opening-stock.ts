// Nhập tồn kho đầu kỳ từ Excel khi bắt đầu dùng phần mềm: mỗi kho một phiếu nhập kho lý do "Tồn kho đầu kỳ", giá vốn theo file.
// Phiếu không sinh bút toán: số dư các TK kho nhập ở Số dư đầu kỳ.
import { Body, Controller, HttpCode, HttpStatus, Injectable, Post, UseGuards } from '@nestjs/common';
import { Matches } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { ImportDto, ImportResult, RowError, UnchangedRow, cellText, fold, runImport } from '../../common/import.js';
import { documentDay } from '../../common/period-lock.js';
import { byStockAccount } from '../../common/stock-account.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { InventoryService, VoucherLineInput } from './inventory.service.js';
import { openingLine } from './opening-stock.rules.js';

export const OPENING_REASON = 'Tồn kho đầu kỳ';

export class OpeningStockDto extends ImportDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Chọn ngày của tồn đầu kỳ' }) date!: string;
}

@Injectable()
export class OpeningStockService {
  constructor(private readonly prisma: PrismaService, private readonly inventory: InventoryService, private readonly audit: AuditService) {}

  async run(dto: OpeningStockDto, user: AuthUser): Promise<ImportResult> {
    await documentDay(this.prisma, dto.date, OPENING_REASON);
    const [products, warehouses] = await Promise.all([
      this.prisma.product.findMany({
        select: { id: true, code: true, name: true, type: true, stockAccount: true, baseUnit: true, unitConversions: { select: { unitName: true, ratioToBaseUnit: true } } },
      }),
      this.prisma.warehouse.findMany({ select: { id: true, name: true, isActive: true } }),
    ]);
    const byCode = new Map(products.map((p) => [p.code.toUpperCase(), { ...p, unitConversions: p.unitConversions.map((u) => ({ ...u, ratioToBaseUnit: Number(u.ratioToBaseUnit) })) }]));
    const byWarehouse = new Map(warehouses.map((w) => [fold(w.name), w]));
    const seen = new Map<string, number>();
    const lines = new Map<string, VoucherLineInput[]>();
    const values: Parameters<typeof byStockAccount>[0] = [];

    const result = await runImport(this.prisma, dto, async (tx, r) => {
      const code = cellText(r.cells.code).toUpperCase(), whName = cellText(r.cells.warehouse);
      const p = byCode.get(code), w = byWarehouse.get(fold(whName));
      if (!code) throw new RowError(['thiếu Mã hàng']);
      if (!p) throw new RowError([`không có mặt hàng mã ${code}`]);
      const { line, errors } = openingLine(r.cells, p);
      if (!line && !errors.length) throw new UnchangedRow(p.code, p.name);
      if (!whName) errors.push('thiếu Kho');
      else if (!w) errors.push(`không có kho "${whName}"`);
      else if (!w.isActive) errors.push(`kho "${w.name}" đã ngừng dùng`);
      if (errors.length || !line || !w) throw new RowError(errors);

      const key = `${p.id}|${w.id}`;
      if (seen.has(key)) throw new RowError([`${p.code} ở ${w.name} đã có ở dòng ${seen.get(key)}, gộp lại một dòng`]);
      // Khoá mặt hàng: hai người cùng nhập một file thì người sau chờ, rồi thấy phiếu của người trước.
      await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${p.id} FOR UPDATE`;
      const had = await tx.warehouseVoucherLine.findFirst({
        where: { productId: p.id, voucher: { type: 'NHAP', isCancelled: false, warehouseId: w.id, reason: OPENING_REASON } }, select: { voucher: { select: { code: true } } },
      });
      if (had) throw new RowError([`${p.code} ở ${w.name} đã nhập tồn đầu kỳ ở phiếu ${had.voucher.code}. Huỷ phiếu đó trước nếu muốn nhập lại`]);

      const now = (await tx.stockLevel.findUnique({ where: { productId_warehouseId: { productId: p.id, warehouseId: w.id } } }))?.quantity.toNumber() ?? 0;

      seen.set(key, r.row);
      lines.set(w.id, [...(lines.get(w.id) ?? []), { productId: p.id, ...line, unitPrice: line.unitCost }]);
      const value = line.quantity * line.unitCost;
      values.push({ product: p, value });
      return { action: 'create', code: p.code, name: p.name, detail: `${w.name}: ${line.quantity.toLocaleString('vi-VN')} ${p.baseUnit}, giá trị ${vnd(Math.round(value))}${now ? `. Cộng thêm vào tồn đang có: ${now.toLocaleString('vi-VN')} ${p.baseUnit}` : ''}` };
    }, async (tx, res) => {
      if (!lines.size) return;
      const ids: string[] = [];
      for (const [warehouseId, own] of lines) ids.push(await this.inventory.post(tx, { type: 'NHAP', date: dto.date, warehouseId, reason: OPENING_REASON, lines: own }, user));
      await this.audit.log(tx, {
        action: 'warehouse_voucher.import', entityType: 'WarehouseVoucher', entityId: 'import',
        summary: `Nhập tồn kho đầu kỳ từ Excel: ${res.created} dòng, phiếu ${(await this.inventory.codes(tx, ids)).join(', ')}, ${res.failed} dòng lỗi bỏ qua`,
      });
    });
    const accounts = byStockAccount(values);
    return accounts.length ? { ...result, summary: `Giá trị tồn theo tài khoản kho: ${accounts.map((a) => `TK ${a.accountCode}: ${vnd(a.amount)}`).join(', ')}.` } : result;
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('warehouse-vouchers/opening')
export class OpeningStockController {
  constructor(private readonly opening: OpeningStockService) {}

  /** Cần cả quyền nhập giá: giá vốn trong file là giá trị tồn của cả kho. */
  @RequirePermissions('stock.import', 'stock.import_price')
  @Post('import')
  @HttpCode(HttpStatus.OK)
  import(@Body() dto: OpeningStockDto, @CurrentUser() user: AuthUser) {
    return this.opening.run(dto, user);
  }
}
