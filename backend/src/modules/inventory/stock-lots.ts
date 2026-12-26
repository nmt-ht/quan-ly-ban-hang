// Lô, hạn dùng, serial của các mặt hàng bật theo dõi. Mọi phiếu kho (mua, bán, chuyến giao, sản xuất, lắp ráp, lập tay) đều đi qua
// InventoryService.post: ở đó hàng ra tự lấy lô hết hạn trước, hàng khách trả về lấy lại lô đã xuất; phần không tự xác định được thì nằm ở
// danh sách "Chờ ghi lô". Ghi hay sửa lô không đổi số tồn, giá vốn và sổ cái.
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsNumber, IsOptional, IsPositive, IsString, Matches, MaxLength, ValidateIf, ValidateNested } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequireAnyPermission, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { OptionalDay, OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { orderVisibleTo } from '../sales/order-access.js';
import { LotPick, LotStock, cleanPicks, pickByExpiry, pickReturned } from './lot.rules.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
const EPS = 0.00005;
const dmy = (d: string) => d.split('-').reverse().join('/');
const PAGE = 500;

export class LotPickDto {
  @Text(60) lotNo!: string;
  @IsNumber() @IsPositive() quantity!: number;
  @OptionalDay() expiryDate?: string;
}
export class LotPicksDto {
  @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => LotPickDto) lots!: LotPickDto[];
}
export class OpeningLotsDto extends LotPicksDto {
  @Text(60) productId!: string;
  @Text(60) warehouseId!: string;
}
export class LotUpdateDto {
  @IsOptional() @Text(60) lotNo?: string;
  /** null = bỏ hạn dùng. */
  @IsOptional() @ValidateIf((o: LotUpdateDto) => o.expiryDate !== null) @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) expiryDate?: string | null;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

const LINE = {
  product: { select: { id: true, code: true, name: true, baseUnit: true, trackMode: true } },
  voucher: { select: { id: true, code: true, type: true, date: true, warehouseId: true, targetWarehouseId: true, isCancelled: true, salesOrderId: true, deliveryTripId: true } },
  lotMoves: { include: { lot: { select: { lotNo: true, expiryDate: true } } }, orderBy: { createdAt: 'asc' } },
} as const satisfies Prisma.WarehouseVoucherLineInclude;
type Line = Prisma.WarehouseVoucherLineGetPayload<{ include: typeof LINE }>;

/** + khi dòng này đưa hàng vào kho của phiếu, − khi lấy ra (chuyển kho: xét kho xuất). */
const signOf = (l: { delta: Prisma.Decimal; voucher: { type: string } }) => (l.voucher.type === 'XUAT' || l.voucher.type === 'CHUYEN' ? -1 : l.delta.toNumber() < 0 ? -1 : 1);

@Injectable()
export class StockLotsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Tồn từng lô ở từng kho của một mặt hàng, lô vào trước đứng trước; bỏ qua các dòng của `exceptLine`. */
  private balances(db: Db, productId: string, exceptLine?: string): Promise<(LotStock & { lotId: string; warehouseId: string })[]> {
    return db.$queryRaw`
      SELECT t."id" AS "lotId", t."lotNo", to_char(t."expiryDate", 'YYYY-MM-DD') AS "expiryDate", m."warehouseId", SUM(m."quantity")::float8 AS "quantity"
      FROM "StockLotMove" m JOIN "StockLot" t ON t."id" = m."lotId"
      LEFT JOIN "WarehouseVoucherLine" l ON l."id" = m."voucherLineId" LEFT JOIN "WarehouseVoucher" v ON v."id" = l."voucherId"
      WHERE t."productId" = ${productId} AND (v."id" IS NULL OR NOT v."isCancelled") AND (${exceptLine ?? null}::text IS NULL OR m."voucherLineId" IS DISTINCT FROM ${exceptLine ?? null})
      GROUP BY t."id", m."warehouseId" ORDER BY t."createdAt", t."lotNo"`;
  }

  private async lockProduct(tx: Tx, id: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${id} FOR UPDATE`;
  }

  // ---------- lúc lập phiếu kho ----------

  /** Ghi lô cho phiếu vừa lập: lô người dùng chọn, không chọn thì tự lấy. */
  async post(tx: Tx, voucherId: string, picked: Map<string, LotPick[]>, userId: string): Promise<void> {
    const lines = await tx.warehouseVoucherLine.findMany({ where: { voucherId, product: { trackMode: { not: 'KHONG' } } }, include: LINE });
    if (!lines.length) return;
    const by = (await tx.user.findUnique({ where: { id: userId }, select: { name: true } }))?.name ?? '';
    for (const l of lines) {
      const mine = picked.get(l.productId);
      const lots = mine?.length ? mine : await this.guess(tx, l);
      if (lots.length) await this.assign(tx, l, lots, by);
    }
  }

  private async guess(tx: Tx, l: Line): Promise<LotPick[]> {
    const v = l.voucher, quantity = Math.abs(l.delta.toNumber()), serial = l.product.trackMode === 'SERIAL';
    // Serial phải ghi đúng chiếc đã đưa, máy không đoán được; kiểm kê thì chỉ người đếm biết lô nào lệch.
    if (v.type === 'XUAT' || v.type === 'CHUYEN') {
      return serial ? [] : pickByExpiry((await this.balances(tx, l.productId)).filter((b) => b.warehouseId === v.warehouseId), quantity, toDay(v.date)!);
    }
    if (v.type !== 'NHAP' || !(v.salesOrderId || v.deliveryTripId)) return [];
    const trips = v.deliveryTripId ? [v.deliveryTripId] : (await tx.deliveryTripOrder.findMany({ where: { orderId: v.salesOrderId! }, select: { tripId: true } })).map((t) => t.tripId);
    const moves = await tx.stockLotMove.findMany({
      where: { lot: { productId: l.productId }, voucherLine: { voucher: { isCancelled: false, OR: [...(v.salesOrderId ? [{ salesOrderId: v.salesOrderId }] : []), { deliveryTripId: { in: trips } }] } } },
      include: { lot: { select: { lotNo: true } } }, orderBy: { createdAt: 'asc' },
    });
    const out = new Map<string, number>();
    for (const m of moves) out.set(m.lot.lotNo, r4((out.get(m.lot.lotNo) ?? 0) - m.quantity.toNumber()));
    return pickReturned([...out].map(([lotNo, q]) => ({ lotNo, expiryDate: null, quantity: q })), quantity, serial);
  }

  /** Thay toàn bộ lô của một dòng phiếu. Khoá mặt hàng trước khi gọi. */
  private async assign(tx: Tx, l: Line, picks: LotPick[], by: string): Promise<void> {
    const v = l.voucher, serial = l.product.trackMode === 'SERIAL', what = serial ? 'Serial' : 'Lô', incoming = signOf(l) > 0;
    const clean = cleanPicks(picks, Math.abs(l.delta.toNumber()), serial);
    if (typeof clean === 'string') throw new BadRequestException(`${l.product.code}: ${clean}`);
    await tx.stockLotMove.deleteMany({ where: { voucherLineId: l.id } });
    for (const p of clean) {
      let lot = await tx.stockLot.findFirst({ where: { productId: l.productId, lotNo: { equals: p.lotNo, mode: 'insensitive' } } });
      if (!incoming && !lot) throw new BadRequestException(`${l.product.code}: ${what.toLowerCase()} ${p.lotNo} chưa từng nhập kho.`);
      lot = lot ? await this.withExpiry(tx, lot, p, what) : await tx.stockLot.create({ data: { productId: l.productId, lotNo: p.lotNo, expiryDate: fromDay(p.expiryDate ?? undefined) } });
      const move = (warehouseId: string, quantity: number) => ({ lotId: lot.id, voucherLineId: l.id, warehouseId, quantity, createdByName: by });
      await tx.stockLotMove.createMany({ data: [move(v.warehouseId, incoming ? p.quantity : -p.quantity), ...(v.type === 'CHUYEN' && v.targetWarehouseId ? [move(v.targetWarehouseId, p.quantity)] : [])] });
    }
    await this.check(tx, l.product, [...clean.map((p) => p.lotNo), ...l.lotMoves.map((m) => m.lot.lotNo)]);
  }

  private async withExpiry(tx: Tx, lot: { id: string; productId: string; lotNo: string; expiryDate: Date | null; note: string | null; createdAt: Date }, p: LotPick, what: string) {
    const had = toDay(lot.expiryDate);
    if (!p.expiryDate || p.expiryDate === had) return lot;
    if (had) throw new BadRequestException(`${what} ${lot.lotNo} đã ghi hạn dùng ${dmy(had)}. Sửa hạn dùng ở danh sách lô nếu ghi sai.`);
    return tx.stockLot.update({ where: { id: lot.id }, data: { expiryDate: fromDay(p.expiryDate) } });
  }

  /** Sau khi ghi: không lô nào âm, không serial nào nằm trong kho hai lần. */
  private async check(tx: Tx, product: { id: string; code: string; trackMode: string }, lotNos: string[]): Promise<void> {
    const names = new Set(lotNos.map((x) => x.toLowerCase()));
    const rows = (await this.balances(tx, product.id)).filter((b) => names.has(b.lotNo.toLowerCase()));
    const serial = product.trackMode === 'SERIAL';
    const short = rows.find((b) => b.quantity < -EPS);
    if (short) {
      const name = (await tx.warehouse.findUnique({ where: { id: short.warehouseId }, select: { name: true } }))?.name ?? '';
      throw new BadRequestException(serial ? `${product.code}: serial ${short.lotNo} không có ở ${name}.` : `${product.code}: lô ${short.lotNo} ở ${name} không đủ, thiếu ${r4(-short.quantity).toLocaleString('vi-VN')}.`);
    }
    if (!serial) return;
    for (const n of names) {
      if (rows.filter((b) => b.lotNo.toLowerCase() === n).reduce((s, b) => s + b.quantity, 0) > 1 + EPS) throw new BadRequestException(`${product.code}: serial ${rows.find((b) => b.lotNo.toLowerCase() === n)!.lotNo} đang có trong kho rồi.`);
    }
  }

  // ---------- màn hình ----------

  /** Tồn theo lô và theo kho; phần tồn chưa ghi lô của mọi mặt hàng (không theo bộ lọc). `all` = gồm lô đã hết hàng (để tra serial đã bán). */
  async list(q: { q?: string; productId?: string; all?: string }) {
    const text = q.q?.trim() ? `%${q.q.trim().replace(/[\\%_]/g, '\\$&')}%` : null;
    const [rows, unassigned] = await Promise.all([
      this.prisma.$queryRaw<{ lotId: string; productId: string; lotNo: string; expiryDate: string | null; note: string | null; warehouseId: string | null; quantity: number }[]>`
        SELECT t."id" AS "lotId", t."productId", t."lotNo", to_char(t."expiryDate", 'YYYY-MM-DD') AS "expiryDate", t."note", b."warehouseId", COALESCE(b.q, 0)::float8 AS "quantity"
        FROM "StockLot" t JOIN "Product" p ON p."id" = t."productId"
        LEFT JOIN (
          SELECT m."lotId", m."warehouseId", SUM(m."quantity") AS q FROM "StockLotMove" m
          LEFT JOIN "WarehouseVoucherLine" l ON l."id" = m."voucherLineId" LEFT JOIN "WarehouseVoucher" v ON v."id" = l."voucherId"
          WHERE v."id" IS NULL OR NOT v."isCancelled" GROUP BY 1, 2 HAVING ABS(SUM(m."quantity")) > 0.00005
        ) b ON b."lotId" = t."id"
        WHERE (${q.productId ?? null}::text IS NULL OR t."productId" = ${q.productId ?? null})
          AND (${text}::text IS NULL OR t."lotNo" ILIKE ${text} OR p."code" ILIKE ${text} OR p."name" ILIKE ${text})
          AND (${!!q.all} OR b.q IS NOT NULL)
        ORDER BY t."expiryDate" ASC NULLS LAST, p."code", t."lotNo" LIMIT ${PAGE + 1}`,
      this.unassigned(this.prisma),
    ]);
    return { rows: rows.slice(0, PAGE), more: rows.length > PAGE, unassigned };
  }

  private unassigned(db: Db, productId?: string): Promise<{ productId: string; warehouseId: string; quantity: number }[]> {
    return db.$queryRaw`
      SELECT s."productId", s."warehouseId", (s."quantity" - COALESCE(b.q, 0))::float8 AS "quantity"
      FROM "StockLevel" s JOIN "Product" p ON p."id" = s."productId" AND p."trackMode" <> 'KHONG'
      LEFT JOIN (
        SELECT t."productId", m."warehouseId", SUM(m."quantity") AS q FROM "StockLotMove" m JOIN "StockLot" t ON t."id" = m."lotId"
        LEFT JOIN "WarehouseVoucherLine" l ON l."id" = m."voucherLineId" LEFT JOIN "WarehouseVoucher" v ON v."id" = l."voucherId"
        WHERE v."id" IS NULL OR NOT v."isCancelled" GROUP BY 1, 2
      ) b ON b."productId" = s."productId" AND b."warehouseId" = s."warehouseId"
      WHERE ABS(s."quantity" - COALESCE(b.q, 0)) > 0.00005 AND (${productId ?? null}::text IS NULL OR s."productId" = ${productId ?? null})
      ORDER BY p."code"`;
  }

  /** Dòng phiếu kho lập từ khi bật theo dõi mà chưa ghi đủ lô. */
  pending(): Promise<{ lineId: string; voucherId: string; code: string; type: string; date: string; productId: string; warehouseId: string; quantity: number; assigned: number }[]> {
    return this.prisma.$queryRaw`
      SELECT l."id" AS "lineId", v."id" AS "voucherId", v."code", v."type"::text AS "type", to_char(v."date", 'YYYY-MM-DD') AS "date", l."productId", v."warehouseId",
        (CASE WHEN v."type" IN ('XUAT', 'CHUYEN') THEN -l."delta" ELSE l."delta" END)::float8 AS "quantity", COALESCE(a.q, 0)::float8 AS "assigned"
      FROM "WarehouseVoucherLine" l JOIN "WarehouseVoucher" v ON v."id" = l."voucherId" JOIN "Product" p ON p."id" = l."productId"
      LEFT JOIN LATERAL (SELECT ABS(SUM(m."quantity")) AS q FROM "StockLotMove" m WHERE m."voucherLineId" = l."id" AND m."warehouseId" = v."warehouseId") a ON TRUE
      WHERE p."trackMode" <> 'KHONG' AND NOT v."isCancelled" AND v."createdAt" >= p."trackedFrom" AND ABS(l."delta") - COALESCE(a.q, 0) > 0.00005
      ORDER BY v."date", v."createdAt", l."sortOrder" LIMIT ${PAGE}`;
  }

  /** Số lô còn tồn đã quá hạn, và sắp hết hạn trước ngày `soon`. */
  async expiring(today: string, soon: string): Promise<{ expired: number; soon: number }> {
    const [row] = await this.prisma.$queryRaw<{ expired: number; soon: number }[]>`
      SELECT COUNT(*) FILTER (WHERE x."expiryDate" < ${fromDay(today)!})::int AS "expired", COUNT(*) FILTER (WHERE x."expiryDate" >= ${fromDay(today)!})::int AS "soon" FROM (
        SELECT t."expiryDate" FROM "StockLot" t JOIN "StockLotMove" m ON m."lotId" = t."id"
        LEFT JOIN "WarehouseVoucherLine" l ON l."id" = m."voucherLineId" LEFT JOIN "WarehouseVoucher" v ON v."id" = l."voucherId"
        WHERE t."expiryDate" <= ${fromDay(soon)!} AND (v."id" IS NULL OR NOT v."isCancelled") GROUP BY t."id" HAVING SUM(m."quantity") > 0.00005
      ) x`;
    return row;
  }

  /** Các dòng có theo dõi lô của một phiếu kho: đã ghi gì, còn lấy được lô nào. */
  async voucher(id: string) {
    const v = await this.prisma.warehouseVoucher.findUnique({ where: { id }, select: { id: true, code: true, type: true, isCancelled: true } });
    if (!v) throw new NotFoundException('Không tìm thấy phiếu kho');
    const lines = await this.prisma.warehouseVoucherLine.findMany({ where: { voucherId: id, delta: { not: 0 }, product: { trackMode: { not: 'KHONG' } } }, include: LINE, orderBy: { sortOrder: 'asc' } });
    return {
      ...v,
      lines: await Promise.all(lines.map(async (l) => ({
        lineId: l.id, product: l.product, incoming: signOf(l) > 0, quantity: Math.abs(l.delta.toNumber()),
        lots: l.lotMoves.filter((m) => m.warehouseId === l.voucher.warehouseId).map((m) => ({ lotNo: m.lot.lotNo, expiryDate: toDay(m.lot.expiryDate), quantity: Math.abs(m.quantity.toNumber()) })),
        available: signOf(l) > 0 ? [] : (await this.balances(this.prisma, l.productId, l.id)).filter((b) => b.warehouseId === l.voucher.warehouseId && b.quantity > EPS)
          .map((b) => ({ lotNo: b.lotNo, expiryDate: b.expiryDate, quantity: r4(b.quantity) })),
      }))),
    };
  }

  async setLine(lineId: string, dto: LotPicksDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.warehouseVoucherLine.findUnique({ where: { id: lineId }, select: { productId: true } });
      if (!found) throw new NotFoundException('Không tìm thấy dòng phiếu kho.');
      await this.lockProduct(tx, found.productId);
      const l = await tx.warehouseVoucherLine.findUniqueOrThrow({ where: { id: lineId }, include: LINE });
      if (l.product.trackMode === 'KHONG') throw new BadRequestException(`${l.product.code} không theo dõi lô, serial.`);
      if (l.voucher.isCancelled) throw new BadRequestException(`${l.voucher.code} đã huỷ.`);
      await this.assign(tx, l, dto.lots, user.name);
      await this.audit.log(tx, {
        action: 'stock_lot.assign', entityType: 'WarehouseVoucher', entityId: l.voucher.id, entityCode: l.voucher.code, related: [l.product.code],
        summary: dto.lots.length ? `Ghi ${l.product.trackMode === 'SERIAL' ? 'serial' : 'lô'} ${l.voucher.code} · ${l.product.code}: ${this.text(dto.lots)}` : `Bỏ ghi lô ${l.voucher.code} · ${l.product.code}`,
      });
      return { ok: true };
    });
  }

  private text = (lots: LotPick[]) => lots.slice(0, 5).map((x) => `${x.lotNo.trim()} (${x.quantity})`).join(', ') + (lots.length > 5 ? ` và ${lots.length - 5} dòng khác` : '');

  /** Ghi lô cho hàng đang tồn sẵn từ trước khi theo dõi: không quá số tồn chưa ghi lô của kho. */
  async opening(dto: OpeningLotsDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockProduct(tx, dto.productId);
      const p = await tx.product.findUnique({ where: { id: dto.productId }, select: { id: true, code: true, trackMode: true } });
      if (!p) throw new NotFoundException('Không tìm thấy hàng hoá');
      if (p.trackMode === 'KHONG') throw new BadRequestException(`${p.code} không theo dõi lô, serial.`);
      const serial = p.trackMode === 'SERIAL';
      const room = Math.max(0, (await this.unassigned(tx, p.id)).find((u) => u.warehouseId === dto.warehouseId)?.quantity ?? 0);
      if (!dto.lots.length || room <= EPS) throw new BadRequestException(dto.lots.length ? `${p.code}: kho này không còn hàng nào chưa ghi lô.` : 'Nhập ít nhất một lô.');
      const clean = cleanPicks(dto.lots, r4(room), serial);
      if (typeof clean === 'string') throw new BadRequestException(`${p.code}: ${clean}`);
      for (const x of clean) {
        const old = await tx.stockLot.findFirst({ where: { productId: p.id, lotNo: { equals: x.lotNo, mode: 'insensitive' } } });
        const lot = old ? await this.withExpiry(tx, old, x, serial ? 'Serial' : 'Lô') : await tx.stockLot.create({ data: { productId: p.id, lotNo: x.lotNo, expiryDate: fromDay(x.expiryDate ?? undefined) } });
        await tx.stockLotMove.create({ data: { lotId: lot.id, warehouseId: dto.warehouseId, quantity: x.quantity, createdByName: user.name } });
      }
      await this.check(tx, p, clean.map((x) => x.lotNo));
      await this.audit.log(tx, { action: 'stock_lot.opening', entityType: 'Product', entityId: p.id, entityCode: p.code, summary: `Ghi ${serial ? 'serial' : 'lô'} cho hàng đang tồn ${p.code}: ${this.text(clean)}` });
      return { ok: true };
    });
  }

  async removeOpening(moveId: string) {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.stockLotMove.findUnique({ where: { id: moveId }, include: { lot: { include: { product: { select: { id: true, code: true, trackMode: true } } } } } });
      if (!found) throw new NotFoundException('Không tìm thấy lần ghi lô.');
      if (found.voucherLineId) throw new BadRequestException('Lô này thuộc một phiếu kho: sửa ở phiếu kho.');
      const p = found.lot.product;
      await this.lockProduct(tx, p.id);
      await tx.stockLotMove.deleteMany({ where: { id: moveId } });
      await this.check(tx, p, [found.lot.lotNo]);
      await this.audit.log(tx, { action: 'stock_lot.opening_remove', entityType: 'Product', entityId: p.id, entityCode: p.code, summary: `Bỏ ghi lô ${found.lot.lotNo} (${found.quantity.toNumber()}) cho hàng tồn sẵn ${p.code}` });
      return { ok: true };
    });
  }

  async update(id: string, dto: LotUpdateDto) {
    return this.prisma.$transaction(async (tx) => {
      const lot = await tx.stockLot.findUnique({ where: { id }, include: { product: { select: { code: true } } } });
      if (!lot) throw new NotFoundException('Không tìm thấy lô.');
      if (dto.lotNo && dto.lotNo !== lot.lotNo) {
        const same = await tx.stockLot.findFirst({ where: { productId: lot.productId, id: { not: id }, lotNo: { equals: dto.lotNo, mode: 'insensitive' } }, select: { id: true } });
        if (same) throw new BadRequestException(`${lot.product.code} đã có lô ${dto.lotNo}.`);
      }
      const saved = await tx.stockLot.update({
        where: { id },
        data: { lotNo: dto.lotNo, ...(dto.expiryDate !== undefined && { expiryDate: dto.expiryDate ? fromDay(dto.expiryDate) : null }), ...(dto.note !== undefined && { note: dto.note.trim() || null }) },
      });
      const day = toDay(saved.expiryDate);
      await this.audit.log(tx, { action: 'stock_lot.update', entityType: 'Product', entityId: lot.productId, entityCode: lot.product.code, summary: `Sửa lô ${lot.lotNo}${saved.lotNo !== lot.lotNo ? ` thành ${saved.lotNo}` : ''} của ${lot.product.code}, hạn dùng ${day ? dmy(day) : 'không ghi'}` });
      return { ok: true };
    });
  }

  /** Lô này vào từ đâu, ra cho ai. Tên khách chỉ hiện với đơn người dùng được xem, tên nhà cung cấp cần quyền xem đơn mua. */
  async history(id: string, user: AuthUser) {
    const lot = await this.prisma.stockLot.findUnique({ where: { id }, include: { product: { select: { code: true, name: true, baseUnit: true, trackMode: true, warrantyMonths: true } } } });
    if (!lot) throw new NotFoundException('Không tìm thấy lô.');
    const moves = await this.prisma.stockLotMove.findMany({
      where: { lotId: id }, orderBy: { createdAt: 'asc' },
      include: { voucherLine: { select: { voucher: { select: { id: true, code: true, type: true, date: true, reason: true, isCancelled: true, salesOrderId: true, deliveryTripId: true, purchaseOrderId: true } } } } },
    });
    const vouchers = moves.flatMap((m) => (m.voucherLine ? [m.voucherLine.voucher] : []));
    const ids = (key: 'salesOrderId' | 'deliveryTripId' | 'purchaseOrderId') => [...new Set(vouchers.flatMap((v) => v[key] ?? []))];
    const can = (p: string) => user.permissions.includes(p);
    const trips = ids('deliveryTripId');
    const [orders, purchases] = await Promise.all([
      can('order.view') ? this.prisma.salesOrder.findMany({
        where: { AND: [orderVisibleTo(user), { OR: [{ id: { in: ids('salesOrderId') } }, { deliveryTripOrders: { some: { tripId: { in: trips } } }, lines: { some: { productId: lot.productId } } }] }] },
        select: { id: true, code: true, customer: { select: { name: true } }, deliveryTripOrders: { select: { tripId: true } } },
      }) : [],
      can('purchase.view') ? this.prisma.purchaseOrder.findMany({ where: { id: { in: ids('purchaseOrderId') } }, select: { id: true, code: true, supplier: { select: { name: true } } } }) : [],
    ]);
    const partner = (v: (typeof vouchers)[number]) => {
      if (v.purchaseOrderId) return purchases.filter((o) => o.id === v.purchaseOrderId).map((o) => `${o.supplier.name} (${o.code})`);
      return orders.filter((o) => o.id === v.salesOrderId || (v.deliveryTripId && o.deliveryTripOrders.some((t) => t.tripId === v.deliveryTripId))).map((o) => `${o.customer.name} (${o.code})`);
    };
    return {
      id: lot.id, lotNo: lot.lotNo, expiryDate: toDay(lot.expiryDate), note: lot.note, product: { id: lot.productId, ...lot.product },
      moves: moves.map((m) => {
        const v = m.voucherLine?.voucher;
        return {
          id: m.id, opening: !v, voucherId: v?.id ?? null, code: v?.code ?? null, type: v?.type ?? null, cancelled: v?.isCancelled ?? false, date: v ? toDay(v.date)! : vnDay(m.createdAt),
          warehouseId: m.warehouseId, quantity: m.quantity.toNumber(), reason: v?.reason ?? null, partners: v ? partner(v) : [], createdByName: m.createdByName,
        };
      }),
    };
  }
}

const WRITE = ['stock.import', 'stock.export', 'stock.adjust'];

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('stock-lots')
export class StockLotsController {
  constructor(private readonly svc: StockLotsService) {}

  @RequirePermissions('stock.view')
  @Get()
  list(@Query('q') q?: string, @Query('productId') productId?: string, @Query('all') all?: string) {
    return this.svc.list({ q, productId: productId || undefined, all });
  }

  @RequirePermissions('stock.view')
  @Get('pending')
  pending() {
    return this.svc.pending();
  }

  @RequirePermissions('stock.view')
  @Get('voucher/:id')
  voucher(@Param('id') id: string) {
    return this.svc.voucher(id);
  }

  @RequirePermissions('stock.view')
  @Get(':id/history')
  history(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.history(id, user);
  }

  @RequireAnyPermission(...WRITE)
  @Put('lines/:lineId')
  setLine(@Param('lineId') lineId: string, @Body() dto: LotPicksDto, @CurrentUser() user: AuthUser) {
    return this.svc.setLine(lineId, dto, user);
  }

  @RequireAnyPermission(...WRITE)
  @Post('opening')
  @HttpCode(HttpStatus.OK)
  opening(@Body() dto: OpeningLotsDto, @CurrentUser() user: AuthUser) {
    return this.svc.opening(dto, user);
  }

  @RequireAnyPermission(...WRITE)
  @Delete('opening/:moveId')
  removeOpening(@Param('moveId') moveId: string) {
    return this.svc.removeOpening(moveId);
  }

  @RequireAnyPermission(...WRITE)
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: LotUpdateDto) {
    return this.svc.update(id, dto);
  }
}
