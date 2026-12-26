import { randomBytes } from 'node:crypto';
import { BadRequestException, Controller, Delete, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { toDay, vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { SalesService } from '../sales/sales.service.js';

const TOKEN = /^[A-Za-z0-9_-]{24}$/;

/**
 * Link theo dõi đơn gửi cho khách: ai có link cũng xem được, không cần đăng nhập. Vì vậy chỉ trả về tiến độ, tên hàng và số lượng; không có giá,
 * công nợ, tên hay địa chỉ người nhận, tài xế. Thu hồi link thì địa chỉ cũ hết tác dụng.
 */
@Injectable()
export class OrderTrackingService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly sales: SalesService) {}

  async link(orderId: string, user: AuthUser) {
    await this.sales.orderFor(orderId, user);
    const l = await this.prisma.orderTrackingLink.findUnique({ where: { orderId } });
    return { token: l?.token ?? null, createdBy: l?.createdByName ?? null, createdAt: l?.createdAt ?? null };
  }

  /** Link của đơn; đã có thì trả về link cũ để link gửi khách trước đó vẫn dùng được. */
  async create(orderId: string, user: AuthUser) {
    const order = await this.sales.orderFor(orderId, user);
    if (order.status === 'HUY') throw new BadRequestException(`Đơn ${order.code} đã huỷ.`);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${orderId} FOR UPDATE`;
      const old = await tx.orderTrackingLink.findUnique({ where: { orderId } });
      const l = old ?? (await tx.orderTrackingLink.create({ data: { orderId, token: randomBytes(18).toString('base64url'), createdByName: user.name } }));
      await this.audit.log(tx, { action: 'sales_order.tracking_link', entityType: 'SalesOrder', entityId: orderId, entityCode: order.code, summary: `${old ? 'Lấy lại' : 'Tạo'} link theo dõi đơn ${order.code}` });
      return { token: l.token, createdBy: l.createdByName, createdAt: l.createdAt };
    });
  }

  async revoke(orderId: string, user: AuthUser) {
    const order = await this.sales.orderFor(orderId, user);
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.orderTrackingLink.deleteMany({ where: { orderId } });
      if (!count) throw new BadRequestException(`Đơn ${order.code} chưa có link theo dõi.`);
      await this.audit.log(tx, { action: 'sales_order.tracking_revoke', entityType: 'SalesOrder', entityId: orderId, entityCode: order.code, summary: `Thu hồi link theo dõi đơn ${order.code}` });
      return { ok: true };
    });
  }

  async track(token: string) {
    const link = TOKEN.test(token) ? await this.prisma.orderTrackingLink.findUnique({
      where: { token },
      select: {
        order: {
          select: {
            code: true, orderDate: true, neededByDate: true, status: true,
            lines: { orderBy: { sortOrder: 'asc' }, select: { unit: true, unitName: true, quantity: true, receivedQuantity: true, product: { select: { name: true } } } },
            deliveries: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], select: { date: true } },
            deliveryTripOrders: { where: { confirmedAt: null, trip: { status: 'DA_XUAT_KHO' } }, select: { trip: { select: { shippedAt: true, date: true } } } },
          },
        },
      },
    }) : null;
    if (!link) throw new NotFoundException('Link theo dõi không đúng hoặc đã được thu hồi.');
    const o = link.order, company = await this.prisma.companyInfo.findUnique({ where: { id: 1 }, select: { name: true, phone: true, logo: true } });
    return {
      company: { name: company?.name ?? '', phone: company?.phone ?? null, logo: company?.logo ?? null },
      code: o.code, orderDate: toDay(o.orderDate)!, neededByDate: toDay(o.neededByDate), status: o.status,
      lines: o.lines.map((l) => ({ name: l.product.name, unit: l.unitName ?? l.unit, quantity: l.quantity.toNumber(), received: l.receivedQuantity.toNumber() })),
      onTheWay: o.deliveryTripOrders.map((x) => (x.trip.shippedAt ? vnDay(x.trip.shippedAt) : toDay(x.trip.date)!)).sort(),
      delivered: [...new Set(o.deliveries.map((d) => toDay(d.date)!))],
    };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('sales-orders/:id/tracking-link')
export class OrderTrackingLinkController {
  constructor(private readonly svc: OrderTrackingService) {}

  @RequirePermissions('order.view')
  @Get()
  link(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.link(id, user);
  }

  @RequirePermissions('order.update')
  @Post()
  @HttpCode(HttpStatus.OK)
  create(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.create(id, user);
  }

  @RequirePermissions('order.update')
  @Delete()
  revoke(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.revoke(id, user);
  }
}

/** Không đăng nhập: khách mở link theo dõi. */
@Controller('tracking')
export class OrderTrackingController {
  constructor(private readonly svc: OrderTrackingService) {}

  @Get(':token')
  track(@Param('token') token: string) {
    return this.svc.track(token);
  }
}
