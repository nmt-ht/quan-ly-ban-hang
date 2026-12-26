import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { AssemblyKind, Prisma } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsNumber, IsOptional, IsPositive, Matches, Max, Min, ValidateNested } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { documentDay } from '../../common/period-lock.js';
import { seesPurchasePrices } from '../../common/purchase-prices.js';
import { fromDay, toDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { assemblyLines, partCost, partShares, splitByShare } from './assembly.rules.js';
import { InventoryService } from './inventory.service.js';

export class AssemblyLineDto {
  @Text(60) productId!: string;
  @IsNumber() @IsPositive({ message: 'Số lượng phải lớn hơn 0' }) quantity!: number;
  /** Tháo dỡ: % giá trị của hàng bị tháo mà bộ phận này nhận. Để trống hết thì phần mềm tự chia. */
  @IsOptional() @IsNumber() @Min(0) @Max(100) percent?: number;
}

export class AssemblyDto {
  @IsEnum(AssemblyKind) kind!: AssemblyKind;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(60) productId!: string;
  @IsNumber() @IsPositive({ message: 'Số lượng phải lớn hơn 0' }) quantity!: number;
  @Text(60) fromWarehouseId!: string;
  @Text(60) toWarehouseId!: string;
  @OptionalText(500) note?: string;
  @IsArray() @ArrayMinSize(1, { message: 'Thêm ít nhất một bộ phận' }) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => AssemblyLineDto)
  lines!: AssemblyLineDto[];
}

export class CancelAssemblyDto {
  @OptionalText(300) reason?: string;
}

const PRODUCT = { select: { code: true, name: true, baseUnit: true } } as const;
const INCLUDE = {
  product: PRODUCT, fromWarehouse: { select: { name: true } }, toWarehouse: { select: { name: true } },
  lines: { orderBy: { sortOrder: 'asc' }, include: { product: PRODUCT } },
  vouchers: { select: { id: true, code: true, type: true, lines: { select: { productId: true, delta: true, unitCost: true } } } },
} as const satisfies Prisma.AssemblyInclude;
type Row = Prisma.AssemblyGetPayload<{ include: typeof INCLUDE }>;

export const KIND_TEXT: Record<AssemblyKind, string> = { LAP_RAP: 'Lắp ráp', THAO_DO: 'Tháo dỡ' };
const PREFIX: Record<AssemblyKind, string> = { LAP_RAP: 'LR', THAO_DO: 'TD' };
const accountOf = (type: string) => (type === 'THANH_PHAM' ? '155' : '156');

/** `prices` false: vai trò không được xem giá vốn thì không có cột giá trị. */
const toApi = (a: Row, prices: boolean) => {
  const out = a.vouchers.find((v) => v.type === 'XUAT'), into = a.vouchers.find((v) => v.type === 'NHAP');
  const parts = a.kind === 'LAP_RAP' ? out : into;
  const costOf = (id: string) => parts?.lines.find((l) => l.productId === id)?.unitCost?.toNumber() ?? 0;
  return {
    id: a.id, code: a.code, kind: a.kind, date: toDay(a.date)!, productId: a.productId, productCode: a.product.code, productName: a.product.name, unit: a.product.baseUnit,
    quantity: a.quantity.toNumber(), fromWarehouseId: a.fromWarehouseId, fromWarehouse: a.fromWarehouse.name, toWarehouseId: a.toWarehouseId, toWarehouse: a.toWarehouse.name, note: a.note,
    isCancelled: a.isCancelled, cancelReason: a.cancelReason, createdBy: a.createdByName,
    issueId: out?.id ?? null, issueCode: out?.code ?? null, receiptId: into?.id ?? null, receiptCode: into?.code ?? null,
    value: prices ? Math.round((out?.lines ?? []).reduce((s, l) => s + l.delta.toNumber() * (l.unitCost?.toNumber() ?? 0), 0)) : null,
    lines: a.lines.map((l) => ({
      productId: l.productId, productCode: l.product.code, productName: l.product.name, unit: l.product.baseUnit, quantity: l.quantity.toNumber(),
      percent: l.share ? Math.round(l.share.toNumber() * 1e6) / 1e4 : null, unitCost: prices ? costOf(l.productId) : null,
    })),
  };
};

/**
 * Lắp ráp, tháo dỡ hàng không qua lệnh sản xuất. Lắp ráp: xuất các bộ phận theo giá bình quân, nhập hàng lắp xong với giá bằng tổng giá trị bộ phận.
 * Tháo dỡ: xuất hàng theo giá bình quân, chia giá trị đó cho các bộ phận nhập lại. Sổ cái chỉ ghi khi hàng đổi TK kho (155 ↔ 156).
 */
@Injectable()
export class AssembliesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly inventory: InventoryService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async list(user: AuthUser, from?: string, to?: string) {
    const day = /^\d{4}-\d{2}-\d{2}$/;
    const date = { ...(from && day.test(from) ? { gte: fromDay(from)! } : {}), ...(to && day.test(to) ? { lte: fromDay(to)! } : {}) };
    const rows = await this.prisma.assembly.findMany({ where: { date }, include: INCLUDE, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 1000 });
    return rows.map((a) => toApi(a, seesPurchasePrices(user)));
  }

  async create(dto: AssemblyDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const what = KIND_TEXT[dto.kind];
      const day = await documentDay(tx, dto.date, what);
      if (dto.lines.some((l) => l.productId === dto.productId)) throw new BadRequestException('Hàng được lắp hoặc tháo không thể đồng thời là một bộ phận.');
      const warehouses = await tx.warehouse.findMany({ where: { id: { in: [dto.fromWarehouseId, dto.toWarehouseId] } }, select: { id: true, name: true, isActive: true } });
      const off = warehouses.find((w) => !w.isActive);
      if (off) throw new BadRequestException(`Kho "${off.name}" đã ngừng dùng.`);
      const products = await tx.product.findMany({ where: { id: { in: [dto.productId, ...dto.lines.map((l) => l.productId)] } }, select: { id: true, code: true, name: true, type: true, avgCost: true } });
      const product = (id: string) => products.find((p) => p.id === id) ?? (() => { throw new BadRequestException('Không tìm thấy hàng hoá đã chọn.'); })();
      const main = product(dto.productId);
      for (const l of dto.lines) product(l.productId);

      const taking = dto.kind === 'THAO_DO';
      const shares = taking ? partShares(dto.lines.map((l) => ({ productId: l.productId, quantity: l.quantity, cost: product(l.productId).avgCost.toNumber(), percent: l.percent }))) : [];
      if (typeof shares === 'string') throw new BadRequestException(shares);

      const code = await this.sequences.nextCode(PREFIX[dto.kind], tx);
      const a = await tx.assembly.create({
        data: {
          code, kind: dto.kind, date: fromDay(day)!, productId: main.id, quantity: dto.quantity, fromWarehouseId: dto.fromWarehouseId, toWarehouseId: dto.toWarehouseId, note: dto.note ?? null,
          createdById: user.id, createdByName: user.name,
          lines: { create: dto.lines.map((l, i) => ({ productId: l.productId, quantity: l.quantity, share: taking ? shares[i] : null, sortOrder: i })) },
        },
      });
      const reason = `${what} ${main.name} (${code})`;
      const parts = dto.lines.map((l) => ({ productId: l.productId, quantity: l.quantity }));
      const whole = { productId: main.id, quantity: dto.quantity };
      const issueId = await this.inventory.post(tx, { type: 'XUAT', date: day, warehouseId: dto.fromWarehouseId, reason, note: dto.note, assemblyId: a.id, lines: taking ? [whole] : parts }, user);
      const issued = await tx.warehouseVoucherLine.findMany({ where: { voucherId: issueId }, select: { productId: true, delta: true, unitCost: true } });
      const byAccount = new Map<string, number>();
      for (const l of issued) {
        const account = accountOf(product(l.productId).type);
        byAccount.set(account, (byAccount.get(account) ?? 0) + l.delta.toNumber() * (l.unitCost?.toNumber() ?? 0));
      }
      const outgoing = [...byAccount].map(([account, v]) => ({ account, value: Math.round(v) }));
      const total = outgoing.reduce((s, o) => s + o.value, 0);
      // Hàng xuất chưa có giá vốn thì hàng nhập giữ giá bình quân đang có, như lệnh sản xuất không có chi phí.
      const cost = (share: number, quantity: number) => (total > 0 ? partCost(total, share, quantity) : undefined);
      await this.inventory.post(tx, {
        type: 'NHAP', date: day, warehouseId: dto.toWarehouseId, reason, note: dto.note, assemblyId: a.id,
        lines: taking ? parts.map((p, i) => ({ ...p, unitCost: cost(shares[i], p.quantity) })) : [{ ...whole, unitCost: cost(1, dto.quantity) }],
      }, user);

      if (total > 0 && (await this.ledger.isLedgerActive(tx, day))) {
        const into = taking ? dto.lines.map((l) => accountOf(product(l.productId).type)) : [accountOf(main.type)];
        const values = splitByShare(total, taking ? shares : [1]);
        const lines = assemblyLines(into.map((account, i) => ({ account, value: values[i] })), outgoing);
        if (lines.length) {
          await this.ledger.postEntry(tx, { date: day, source: 'ASSEMBLY', refType: 'Assembly', refId: a.id, createdById: user.id, description: reason, lines });
        }
      }
      const row = await tx.assembly.findUniqueOrThrow({ where: { id: a.id }, include: INCLUDE });
      await this.audit.log(tx, {
        action: 'assembly.create', entityType: 'Assembly', entityId: a.id, entityCode: code, related: [main.code, ...row.vouchers.map((v) => v.code)],
        summary: `${what} ${code}: ${dto.quantity} ${row.product.baseUnit} ${main.code} ${main.name}, ${dto.lines.length} bộ phận`,
      });
      return toApi(row, seesPurchasePrices(user));
    });
  }

  /** Huỷ: lấy lại hàng đã nhập rồi trả lại hàng đã xuất, đảo bút toán. */
  async cancel(id: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Assembly" WHERE "id" = ${id} FOR UPDATE`;
      const a = await tx.assembly.findUnique({ where: { id }, include: INCLUDE });
      if (!a) throw new NotFoundException('Không tìm thấy phiếu lắp ráp, tháo dỡ.');
      if (a.isCancelled) throw new BadRequestException(`${a.code} đã huỷ rồi.`);
      const why = `Huỷ ${KIND_TEXT[a.kind].toLowerCase()} ${a.code}${reason ? `: ${reason}` : ''}`;
      const day = await documentDay(tx, toDay(a.date)!, `Huỷ ${a.code}`);
      for (const type of ['NHAP', 'XUAT'] as const) for (const v of a.vouchers.filter((x) => x.type === type)) await this.inventory.reverse(tx, v.id, why, user);
      await this.ledger.reverseEntriesFor(tx, 'Assembly', id, { date: day, createdById: user.id, description: why });
      const row = await tx.assembly.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, { action: 'assembly.cancel', entityType: 'Assembly', entityId: id, entityCode: a.code, related: a.vouchers.map((v) => v.code), summary: `${why}, tồn kho trả về như trước` });
      return toApi(row, seesPurchasePrices(user));
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('assemblies')
export class AssembliesController {
  constructor(private readonly svc: AssembliesService) {}

  @RequirePermissions('stock.view')
  @Get()
  list(@CurrentUser() user: AuthUser, @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.list(user, from?.trim(), to?.trim());
  }

  @RequirePermissions('stock.import', 'stock.export')
  @Post()
  create(@Body() dto: AssemblyDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('stock.cancel')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelAssemblyDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancel(id, dto.reason, user);
  }
}
