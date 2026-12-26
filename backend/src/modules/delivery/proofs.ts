import { BadRequestException, Body, Controller, Delete, Get, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { IsString, MaxLength } from 'class-validator';
import { DeliveryProof } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText } from '../../common/dto.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { parseImageDataUrl } from '../../storage/image-data.js';
import { StorageService } from '../../storage/storage.service.js';
import { assertDriver } from './trips.service.js';
import { SalesService } from '../sales/sales.service.js';

/** Mỗi đơn trên một chuyến giữ tối đa ngần này ảnh. */
const MAX_PROOFS = 6;
/** Chưa cấu hình R2 thì ảnh nằm trong cơ sở dữ liệu: trình duyệt đã thu nhỏ, lớn hơn mức này thì từ chối. */
const MAX_INLINE_BYTES = 1_500_000;

export class DeliveryProofDto {
  @IsString() @MaxLength(12_000_000, { message: 'Ảnh quá lớn' }) dataUrl!: string;
  @OptionalText(300) note?: string;
}

const toApi = (p: DeliveryProof & { trip?: { code: string } }) => ({
  id: p.id, tripId: p.tripId, tripCode: p.trip?.code, orderId: p.orderId, url: p.url, note: p.note, createdBy: p.createdByName, createdAt: p.createdAt,
});

/** Ảnh xác nhận giao hàng (hàng đã giao, biên nhận có chữ ký) chụp lúc giao từng đơn của chuyến. */
@Injectable()
export class DeliveryProofsService {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService, private readonly audit: AuditService, private readonly sales: SalesService) {}

  async ofTrip(tripId: string) {
    return (await this.prisma.deliveryProof.findMany({ where: { tripId }, orderBy: { createdAt: 'asc' } })).map(toApi);
  }

  async ofOrder(orderId: string, user: AuthUser) {
    await this.sales.orderFor(orderId, user); // người bán chỉ xem được đơn của mình
    return (await this.prisma.deliveryProof.findMany({ where: { orderId }, include: { trip: { select: { code: true } } }, orderBy: { createdAt: 'asc' } })).map(toApi);
  }

  async add(tripId: string, orderId: string, dto: DeliveryProofDto, user: AuthUser) {
    const image = parseImageDataUrl(dto.dataUrl);
    if (!this.storage.enabled && image.bytes.length > MAX_INLINE_BYTES) throw new BadRequestException('Ảnh lớn hơn 1,5MB. Chụp lại hoặc thu nhỏ ảnh.');
    await this.room(this.prisma, tripId, orderId, user); // kiểm trước khi đưa ảnh lên kho
    const url = this.storage.enabled ? await this.storage.putImage(image, undefined, 'proofs') : `data:${image.mime};base64,${image.bytes.toString('base64')}`;
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "DeliveryTrip" WHERE "id" = ${tripId} FOR UPDATE`;
      const link = await this.room(tx, tripId, orderId, user);
      const p = await tx.deliveryProof.create({ data: { tripId, orderId, url, note: dto.note ?? null, createdById: user.id, createdByName: user.name } });
      await this.audit.log(tx, { action: 'delivery_trip.proof_add', entityType: 'DeliveryTrip', entityId: tripId, entityCode: link.trip.code, related: [link.order.code], summary: `Thêm ảnh giao hàng đơn ${link.order.code} trên chuyến ${link.trip.code}${dto.note ? `: ${dto.note}` : ''}` });
      return toApi(p);
    });
  }

  async remove(tripId: string, id: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.deliveryProof.findFirst({ where: { id, tripId }, include: { trip: { select: { code: true, status: true, driverName: true } }, order: { select: { code: true } } } });
      if (!p) throw new NotFoundException('Không tìm thấy ảnh giao hàng.');
      assertDriver(p.trip, user, 'xoá ảnh giao hàng');
      if (p.trip.status === 'HOAN_TAT') throw new BadRequestException(`Chuyến ${p.trip.code} đã hoàn tất: ảnh giao hàng được giữ làm bằng chứng, không xoá được.`);
      await tx.deliveryProof.delete({ where: { id } });
      await this.audit.log(tx, { action: 'delivery_trip.proof_delete', entityType: 'DeliveryTrip', entityId: tripId, entityCode: p.trip.code, related: [p.order.code], summary: `Xoá ảnh giao hàng đơn ${p.order.code} trên chuyến ${p.trip.code}` });
      return { ok: true };
    });
  }

  private async room(db: Pick<PrismaService, 'deliveryTripOrder' | 'deliveryProof'>, tripId: string, orderId: string, user: AuthUser) {
    const link = await db.deliveryTripOrder.findUnique({ where: { tripId_orderId: { tripId, orderId } }, include: { trip: { select: { code: true, status: true, driverName: true } }, order: { select: { code: true } } } });
    if (!link) throw new NotFoundException('Đơn này không có trên chuyến.');
    assertDriver(link.trip, user, 'thêm ảnh giao hàng');
    if (link.trip.status === 'GOM_DON' || link.trip.status === 'HUY') throw new BadRequestException(`Chuyến ${link.trip.code} chưa xuất kho hoặc đã huỷ: chưa có gì để chụp.`);
    if ((await db.deliveryProof.count({ where: { tripId, orderId } })) >= MAX_PROOFS) throw new BadRequestException(`Mỗi đơn giữ tối đa ${MAX_PROOFS} ảnh giao hàng.`);
    return link;
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller()
export class DeliveryProofsController {
  constructor(private readonly svc: DeliveryProofsService) {}

  @RequirePermissions('trip.view')
  @Get('delivery-trips/:id/proofs')
  ofTrip(@Param('id') id: string) {
    return this.svc.ofTrip(id);
  }

  @RequirePermissions('trip.deliver')
  @Post('delivery-trips/:id/orders/:orderId/proofs')
  add(@Param('id') id: string, @Param('orderId') orderId: string, @Body() dto: DeliveryProofDto, @CurrentUser() user: AuthUser) {
    return this.svc.add(id, orderId, dto, user);
  }

  @RequirePermissions('trip.deliver')
  @Delete('delivery-trips/:id/proofs/:proofId')
  remove(@Param('id') id: string, @Param('proofId') proofId: string, @CurrentUser() user: AuthUser) {
    return this.svc.remove(id, proofId, user);
  }

  @RequirePermissions('order.view')
  @Get('sales-orders/:id/proofs')
  ofOrder(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.ofOrder(id, user);
  }
}
