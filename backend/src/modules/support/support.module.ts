import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Injectable, Module, NotFoundException, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Prisma, TicketKind, TicketResult, TicketStatus } from '@prisma/client';
import { IsBoolean, IsEnum, IsIn, IsISO8601, IsNumber, IsOptional, IsPositive, Matches } from 'class-validator';
import type { AuthUser } from '../../auth/auth.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { diff } from '../../audit/audit.diff.js';
import { AuditService } from '../../audit/audit.service.js';
import { OptionalDay, OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { orderVisibleTo } from '../sales/order-access.js';
import { closeIssue, datesIssue, daysBetween, isOpen, RESULT_LABEL, STATUS_LABEL, warrantyEnd } from './support.rules.js';

type Tx = Prisma.TransactionClient;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MESSAGE = { message: 'Ngày phải có dạng YYYY-MM-DD' };
const CLOSED_LIMIT = 300;

export class TicketDto {
  @IsEnum(TicketKind, { message: 'Chọn loại yêu cầu' }) kind!: TicketKind;
  @IsOptional() @IsBoolean() urgent?: boolean;
  @Text(200) title!: string;
  @OptionalText(3000) description?: string;
  @Text(60) customerId!: string;
  @OptionalText(120) contactName?: string;
  @OptionalText(30) contactPhone?: string;
  @OptionalText(60) orderId?: string;
  @OptionalText(60) productId?: string;
  @IsOptional() @IsNumber() @IsPositive({ message: 'Số lượng phải lớn hơn 0' }) quantity?: number;
  @OptionalText(80) serial?: string;
  @Matches(DAY, DAY_MESSAGE) receivedDate!: string;
  @OptionalDay() dueDate?: string;
  /** Bỏ trống khi có đơn và mặt hàng thì tính từ ngày giao. */
  @OptionalDay() warrantyUntil?: string;
  @OptionalDay() goodsInDate?: string;
  @OptionalDay() goodsOutDate?: string;
  @OptionalText(200) assignee?: string; // e-mail
  @IsOptional() @IsISO8601() updatedAt?: string;
}
export class TicketNoteDto {
  @Text(3000) text!: string;
  @IsOptional() @IsIn(['DANG_XU_LY', 'CHO_KHACH'], { message: 'Trạng thái không hợp lệ' }) status?: 'DANG_XU_LY' | 'CHO_KHACH';
}
export class CloseTicketDto {
  @IsEnum(TicketResult, { message: 'Chọn kết quả xử lý' }) result!: TicketResult;
  @Text(3000) resolution!: string;
  @Matches(DAY, DAY_MESSAGE) date!: string;
}
export class ReasonDto {
  @Text(300) reason!: string;
}

const INCLUDE = {
  customer: { select: { code: true, name: true, companyName: true, phone: true } },
  order: { select: { code: true } },
  product: { select: { code: true, name: true, baseUnit: true } },
  assignee: { select: { email: true, name: true } },
  createdBy: { select: { email: true, name: true } },
} as const satisfies Prisma.SupportTicketInclude;
type Row = Prisma.SupportTicketGetPayload<{ include: typeof INCLUDE }>;

const dates = (t: Row) => ({ receivedDate: toDay(t.receivedDate)!, dueDate: toDay(t.dueDate), goodsInDate: toDay(t.goodsInDate), goodsOutDate: toDay(t.goodsOutDate) });

const toApi = (t: Row) => ({
  id: t.id, code: t.code, kind: t.kind, status: t.status, urgent: t.urgent, title: t.title, description: t.description,
  customerId: t.customerId, customerCode: t.customer.code, customerName: t.customer.companyName || t.customer.name,
  contactName: t.contactName, contactPhone: t.contactPhone ?? t.customer.phone,
  orderId: t.orderId, orderCode: t.order?.code ?? null, productId: t.productId, productCode: t.product?.code ?? null, productName: t.product?.name ?? null, unit: t.product?.baseUnit ?? null,
  quantity: t.quantity?.toNumber() ?? null, serial: t.serial, ...dates(t), warrantyUntil: toDay(t.warrantyUntil),
  assignee: t.assignee?.email ?? null, assigneeName: t.assignee?.name ?? null,
  result: t.result, resolution: t.resolution, closedDate: toDay(t.closedDate), cancelReason: t.cancelReason,
  createdByName: t.createdBy.name, createdAt: t.createdAt, updatedAt: t.updatedAt,
});

const FIELDS = {
  kind: 'Loại', urgent: 'Gấp', title: 'Nội dung', description: 'Mô tả', customer: 'Khách hàng', contactName: 'Người liên hệ', contactPhone: 'Điện thoại', order: 'Đơn hàng', product: 'Mặt hàng',
  quantity: 'Số lượng', serial: 'Serial', receivedDate: 'Ngày tiếp nhận', dueDate: 'Hạn xử lý', warrantyUntil: 'Bảo hành đến', goodsInDate: 'Nhận hàng của khách', goodsOutDate: 'Trả hàng cho khách', assignee: 'Người phụ trách',
};
const described = (t: Row) => ({
  kind: t.kind, urgent: t.urgent, title: t.title, description: t.description, customer: `${t.customer.code} · ${t.customer.name}`, contactName: t.contactName, contactPhone: t.contactPhone,
  order: t.order?.code ?? null, product: t.product ? `${t.product.code} · ${t.product.name}` : null, quantity: t.quantity?.toNumber() ?? null, serial: t.serial, ...dates(t), warrantyUntil: toDay(t.warrantyUntil), assignee: t.assignee?.name ?? null,
});

/** Một lần khách nhận một mặt hàng, để lập yêu cầu và xem còn bảo hành không. */
export interface Purchase {
  orderId: string; orderCode: string; customerId: string; customerCode: string; customerName: string; phone: string | null;
  productId: string; productCode: string; productName: string; unit: string; quantity: number; returned: number;
  deliveredDate: string; warrantyMonths: number; warrantyUntil: string | null; serial: string | null; openTickets: string[];
}

@Injectable()
export class SupportService {
  constructor(private readonly prisma: PrismaService, private readonly sequences: SequenceService, private readonly audit: AuditService) {}

  /** Mọi yêu cầu đang mở, cộng các yêu cầu đã đóng gần nhất. `customerId` / `orderId`: toàn bộ của khách hoặc đơn đó. */
  async list(q: { customerId?: string; orderId?: string }) {
    const scope = { ...(q.customerId ? { customerId: q.customerId } : {}), ...(q.orderId ? { orderId: q.orderId } : {}) };
    const closed = { status: { in: ['DA_XONG' as const, 'HUY' as const] } };
    const [open, done] = await Promise.all([
      this.prisma.supportTicket.findMany({ where: { ...scope, NOT: closed }, include: INCLUDE, orderBy: { code: 'desc' } }),
      this.prisma.supportTicket.findMany({ where: { ...scope, ...closed }, include: INCLUDE, orderBy: { code: 'desc' }, ...(q.customerId || q.orderId ? {} : { take: CLOSED_LIMIT }) }),
    ]);
    return [...open, ...done].map(toApi);
  }

  async one(id: string, user: AuthUser, db: Tx | PrismaService = this.prisma) {
    const t = await db.supportTicket.findUnique({ where: { id }, include: { ...INCLUDE, notes: { orderBy: { at: 'asc' }, include: { by: { select: { name: true } } } } } });
    if (!t) throw new NotFoundException('Không tìm thấy yêu cầu hỗ trợ');
    // Phiếu trả hàng, giảm giá của đơn: việc đổi trả làm ở đơn bán, ở đây chỉ cho thấy đã có phiếu nào.
    const order = t.orderId && user.permissions.includes('order.view')
      ? await db.salesOrder.findFirst({ where: { id: t.orderId, ...orderVisibleTo(user) }, select: { returns: { where: { isCancelled: false }, select: { code: true, date: true } }, allowances: { where: { isCancelled: false }, select: { code: true, date: true } } } })
      : null;
    return {
      ...toApi(t), notes: t.notes.map((n) => ({ id: n.id, at: n.at, byName: n.by.name, text: n.text, status: n.status })),
      canOpenOrder: !!order, documents: order ? [...order.returns.map((r) => ({ kind: 'TRA_HANG', code: r.code, date: toDay(r.date)! })), ...order.allowances.map((r) => ({ kind: 'GIAM_GIA', code: r.code, date: toDay(r.date)! }))] : [],
      canNote: this.mayWork(t, user) && isOpen(t.status),
    };
  }

  /** Người phụ trách ghi được tiến độ dù không có quyền xử lý yêu cầu. */
  private mayWork(t: { assigneeId: string | null }, user: AuthUser) {
    return user.permissions.includes('ticket.manage') || t.assigneeId === user.id;
  }

  /** Tra hàng khách đã nhận, theo khách, mã đơn, số điện thoại hoặc serial. Người bán chỉ thấy đơn của mình như ở danh sách đơn. */
  async purchases(q: { customerId?: string; orderId?: string; q?: string }, user: AuthUser): Promise<Purchase[]> {
    const text = q.q?.trim() ?? '';
    if (!user.permissions.includes('order.view') || (!q.customerId && !q.orderId && text.length < 3)) return [];
    const serial = text ? await this.soldSerial(text) : null;
    const digits = text.replace(/[\s.-]/g, '');
    const search: Prisma.SalesOrderWhereInput[] = text ? [
      { code: { equals: text, mode: 'insensitive' } },
      ...(/^\+?\d{6,}$/.test(digits) ? [{ customer: { phone: { contains: digits } } }, { recipientPhone: { contains: digits } }] : []),
      ...(serial ? [{ id: { in: serial.orderIds } }] : []),
    ] : [];
    const orders = await this.prisma.salesOrder.findMany({
      where: { AND: [orderVisibleTo(user), { status: { not: 'HUY' }, lines: { some: { receivedQuantity: { gt: 0 } } } }, q.customerId ? { customerId: q.customerId } : {}, q.orderId ? { id: q.orderId } : {}, ...(search.length ? [{ OR: search }] : [])] },
      orderBy: [{ orderDate: 'desc' }, { code: 'desc' }], take: 60,
      include: {
        customer: { select: { code: true, name: true, companyName: true, phone: true } },
        deliveries: { orderBy: { date: 'asc' }, include: { lines: true } },
        lines: { orderBy: { sortOrder: 'asc' }, include: { product: { select: { code: true, name: true, baseUnit: true, type: true, warrantyMonths: true } }, returnLines: { where: { salesReturn: { isCancelled: false } }, select: { quantity: true } } } },
        supportTickets: { where: { status: { notIn: ['DA_XONG', 'HUY'] } }, select: { code: true, productId: true } },
      },
    });
    return orders.flatMap((o) => {
      const onlySerial = !!serial?.orderIds.includes(o.id) && o.code.toLowerCase() !== text.toLowerCase();
      return o.lines.filter((l) => l.product.type !== 'DICH_VU' && l.receivedQuantity.toNumber() > 0 && (!onlySerial || l.productId === serial!.productId)).flatMap((l) => {
        const ratio = l.ratioToBase.toNumber();
        const got = o.deliveries.flatMap((d) => d.lines.filter((x) => x.orderLineId === l.id && x.quantity.toNumber() > 0).map((x) => ({ date: toDay(d.date)!, quantity: x.quantity.toNumber() })));
        // Đơn cũ không lưu đợt giao, hoặc đợt giao không lưu từng dòng: lấy ngày giao ghi trên đơn.
        const parts = got.length ? got : [{ date: toDay(o.deliveries[0]?.date ?? o.deliveredDate ?? o.orderDate)!, quantity: l.receivedQuantity.toNumber() }];
        return parts.map((p, i) => ({
          orderId: o.id, orderCode: o.code, customerId: o.customerId, customerCode: o.customer.code, customerName: o.customer.companyName || o.customer.name, phone: o.customer.phone ?? o.recipientPhone,
          productId: l.productId, productCode: l.product.code, productName: l.product.name, unit: l.product.baseUnit,
          quantity: round4(p.quantity * ratio), returned: i ? 0 : round4(l.returnLines.reduce((n, r) => n + r.quantity.toNumber(), 0) * ratio),
          deliveredDate: p.date, warrantyMonths: l.product.warrantyMonths, warrantyUntil: warrantyEnd(p.date, l.product.warrantyMonths),
          serial: onlySerial ? serial!.lotNo : null, openTickets: o.supportTickets.filter((t) => t.productId === l.productId).map((t) => t.code),
        }));
      });
    }).sort((a, b) => b.deliveredDate.localeCompare(a.deliveredDate));
  }

  /** Các đơn mà lô hoặc serial này đã xuất theo (xuất thẳng, hoặc theo chuyến giao). */
  private async soldSerial(lotNo: string) {
    const lot = await this.prisma.stockLot.findFirst({ where: { lotNo: { equals: lotNo, mode: 'insensitive' } }, orderBy: { createdAt: 'desc' }, select: { id: true, lotNo: true, productId: true } });
    if (!lot) return null;
    const out = await this.prisma.stockLotMove.findMany({
      where: { lotId: lot.id, quantity: { lt: 0 }, voucherLine: { voucher: { isCancelled: false } } }, select: { voucherLine: { select: { voucher: { select: { salesOrderId: true, deliveryTripId: true } } } } },
    });
    const vouchers = out.map((m) => m.voucherLine!.voucher);
    const trips = await this.prisma.deliveryTripOrder.findMany({
      where: { tripId: { in: vouchers.flatMap((v) => (v.deliveryTripId && !v.salesOrderId ? [v.deliveryTripId] : [])) }, order: { lines: { some: { productId: lot.productId } } } }, select: { orderId: true },
    });
    return { ...lot, orderIds: [...new Set([...vouchers.flatMap((v) => v.salesOrderId ?? []), ...trips.map((t) => t.orderId)])] };
  }

  /** Mặt hàng có nhiều yêu cầu nhất trong kỳ, so với số đã giao, và thời gian xử lý. */
  async stats(from: string, to: string) {
    const range = { gte: fromDay(from)!, lte: fromDay(to)! };
    const [tickets, delivered, old] = await Promise.all([
      this.prisma.supportTicket.findMany({ where: { receivedDate: range, status: { not: 'HUY' } }, include: INCLUDE }),
      this.prisma.salesOrderDeliveryLine.findMany({ where: { delivery: { date: range, order: { status: { not: 'HUY' } } } }, select: { quantity: true, orderLine: { select: { productId: true, ratioToBase: true } } } }),
      // Đơn cũ chỉ có ngày giao trên đơn, không có đợt giao.
      this.prisma.salesOrderLine.findMany({ where: { receivedQuantity: { gt: 0 }, order: { status: { not: 'HUY' }, deliveredDate: range, deliveries: { none: {} } } }, select: { productId: true, receivedQuantity: true, ratioToBase: true } }),
    ]);
    const sold = new Map<string, number>();
    for (const d of delivered) sold.set(d.orderLine.productId, (sold.get(d.orderLine.productId) ?? 0) + d.quantity.toNumber() * d.orderLine.ratioToBase.toNumber());
    for (const l of old) sold.set(l.productId, (sold.get(l.productId) ?? 0) + l.receivedQuantity.toNumber() * l.ratioToBase.toNumber());
    const done = tickets.filter((t) => t.status === 'DA_XONG' && t.closedDate);
    const average = (rows: Row[]) => (rows.length ? Math.round((rows.reduce((n, t) => n + daysBetween(toDay(t.receivedDate)!, toDay(t.closedDate)!), 0) / rows.length) * 10) / 10 : null);
    const by = new Map<string, Row[]>();
    for (const t of tickets) if (t.productId) by.set(t.productId, [...(by.get(t.productId) ?? []), t]);
    return {
      total: tickets.length, done: done.length, averageDays: average(done),
      late: done.filter((t) => t.dueDate && t.closedDate! > t.dueDate).length,
      kinds: Object.values(TicketKind).map((kind) => ({ kind, count: tickets.filter((t) => t.kind === kind).length })),
      results: Object.values(TicketResult).map((result) => ({ result, count: done.filter((t) => t.result === result).length })),
      products: [...by].map(([productId, rows]) => ({
        productId, code: rows[0].product!.code, name: rows[0].product!.name, unit: rows[0].product!.baseUnit, count: rows.length, warranty: rows.filter((t) => t.kind === 'BAO_HANH').length,
        delivered: round4(sold.get(productId) ?? 0), averageDays: average(rows.filter((t) => done.includes(t))),
      })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)),
    };
  }

  create(dto: TicketDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const data = await this.check(tx, dto, user);
      const t = await tx.supportTicket.create({ data: { ...data, code: await this.sequences.nextCode('YC', tx), createdById: user.id }, include: INCLUDE });
      await this.audit.log(tx, {
        action: 'ticket.create', entityType: 'SupportTicket', entityId: t.id, entityCode: t.code, summary: `Lập yêu cầu hỗ trợ ${t.code} · ${t.customer.name}: ${t.title}`,
        related: [t.customer.code, ...(t.order ? [t.order.code] : [])],
      });
      return this.one(t.id, user, tx);
    });
  }

  update(id: string, dto: TicketDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const t = await this.locked(tx, id);
      if (dto.updatedAt && new Date(dto.updatedAt).getTime() !== t.updatedAt.getTime()) throw new ConflictException(`${t.code} vừa được người khác lưu. Tải lại để xem bản mới rồi sửa tiếp.`);
      if (!isOpen(t.status)) throw new BadRequestException(`${t.code} ${STATUS_LABEL[t.status].toLowerCase()}, mở lại rồi mới sửa được.`);
      const next = await tx.supportTicket.update({ where: { id }, data: await this.check(tx, dto, user, t), include: INCLUDE });
      await this.audit.log(tx, { action: 'ticket.update', entityType: 'SupportTicket', entityId: id, entityCode: t.code, summary: `Sửa yêu cầu hỗ trợ ${t.code}`, changes: diff(described(t), described(next), FIELDS) });
      return this.one(id, user, tx);
    });
  }

  /** Ghi trao đổi, kèm chuyển trạng thái nếu có. Yêu cầu mới được ghi tiến độ thì coi như đang xử lý. */
  note(id: string, dto: TicketNoteDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const t = await this.locked(tx, id);
      if (!this.mayWork(t, user)) throw new ForbiddenException('Chỉ người phụ trách hoặc người có quyền xử lý yêu cầu mới ghi được tiến độ.');
      if (!isOpen(t.status)) throw new BadRequestException(`${t.code} ${STATUS_LABEL[t.status].toLowerCase()}, mở lại rồi mới ghi tiếp được.`);
      const to = dto.status ?? (t.status === 'MOI' ? 'DANG_XU_LY' : t.status);
      return this.move(tx, t, user, dto.text, to, {}, 'ticket.note', `Ghi tiến độ ${t.code}: ${dto.text.slice(0, 200)}`);
    });
  }

  close(id: string, dto: CloseTicketDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const t = await this.locked(tx, id);
      const issue = closeIssue({ ...dates(t), status: t.status }, dto.result, dto.date, vnDay());
      if (issue) throw new BadRequestException(issue);
      return this.move(tx, t, user, `${RESULT_LABEL[dto.result]}: ${dto.resolution}`, 'DA_XONG', { result: dto.result, resolution: dto.resolution, closedDate: fromDay(dto.date) }, 'ticket.close', `Đóng yêu cầu ${t.code}, kết quả ${RESULT_LABEL[dto.result].toLowerCase()}: ${dto.resolution.slice(0, 200)}`);
    });
  }

  cancel(id: string, reason: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const t = await this.locked(tx, id);
      if (!isOpen(t.status)) throw new BadRequestException(`${t.code} ${STATUS_LABEL[t.status].toLowerCase()} rồi.`);
      if (t.goodsInDate && !t.goodsOutDate) throw new BadRequestException('Đang giữ hàng của khách. Ghi ngày trả hàng cho khách rồi mới huỷ yêu cầu.');
      return this.move(tx, t, user, `Huỷ: ${reason}`, 'HUY', { cancelReason: reason, closedDate: fromDay(vnDay()) }, 'ticket.cancel', `Huỷ yêu cầu ${t.code}: ${reason}`);
    });
  }

  reopen(id: string, reason: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const t = await this.locked(tx, id);
      if (isOpen(t.status)) throw new BadRequestException(`${t.code} đang mở.`);
      return this.move(tx, t, user, `Mở lại: ${reason}`, 'DANG_XU_LY', { result: null, resolution: null, closedDate: null, cancelReason: null }, 'ticket.reopen', `Mở lại yêu cầu ${t.code}: ${reason}`);
    });
  }

  private async move(tx: Tx, t: Row, user: AuthUser, text: string, status: TicketStatus, data: Prisma.SupportTicketUpdateInput, action: string, summary: string) {
    await tx.supportTicket.update({ where: { id: t.id }, data: { ...data, status, notes: { create: { by: { connect: { id: user.id } }, text, status: status === t.status ? null : status } } } });
    await this.audit.log(tx, { action, entityType: 'SupportTicket', entityId: t.id, entityCode: t.code, summary });
    return this.one(t.id, user, tx);
  }

  private async locked(tx: Tx, id: string): Promise<Row> {
    await tx.$queryRaw`SELECT "id" FROM "SupportTicket" WHERE "id" = ${id} FOR UPDATE`;
    const t = await tx.supportTicket.findUnique({ where: { id }, include: INCLUDE });
    if (!t) throw new NotFoundException('Không tìm thấy yêu cầu hỗ trợ');
    return t;
  }

  private async check(tx: Tx, dto: TicketDto, user: AuthUser, before?: Row) {
    const issue = datesIssue(dto, vnDay());
    if (issue) throw new BadRequestException(issue);
    if (dto.quantity && !dto.productId) throw new BadRequestException('Chọn mặt hàng trước khi ghi số lượng.');
    if (!(await tx.customer.count({ where: { id: dto.customerId } }))) throw new BadRequestException('Khách hàng không tồn tại');
    if (dto.productId && !(await tx.product.count({ where: { id: dto.productId } }))) throw new BadRequestException('Mặt hàng không tồn tại');
    let warrantyUntil = fromDay(dto.warrantyUntil);
    if (dto.orderId) {
      const o = await tx.salesOrder.findFirst({
        // Đơn đã gắn từ trước thì giữ được, dù người sửa không xem được đơn đó.
        where: { id: dto.orderId, ...(before?.orderId === dto.orderId ? {} : orderVisibleTo(user)) },
        select: { code: true, customerId: true, orderDate: true, deliveredDate: true, lines: { select: { id: true, productId: true, receivedQuantity: true, product: { select: { warrantyMonths: true } } } }, deliveries: { orderBy: { date: 'desc' }, select: { date: true, lines: { select: { orderLineId: true } } } } },
      });
      if (!o) throw new BadRequestException('Đơn hàng không tồn tại');
      if (o.customerId !== dto.customerId) throw new BadRequestException(`${o.code} là đơn của khách khác.`);
      const mine = o.lines.filter((l) => l.productId === dto.productId);
      if (dto.productId && !mine.length) throw new BadRequestException(`${o.code} không có mặt hàng này.`);
      const delivery = o.deliveries.find((d) => d.lines.some((x) => mine.some((l) => l.id === x.orderLineId))) ?? o.deliveries.at(-1);
      const received = mine.some((l) => l.receivedQuantity.toNumber() > 0);
      if (!dto.warrantyUntil && received) warrantyUntil = fromDay(warrantyEnd(toDay(delivery?.date ?? o.deliveredDate ?? o.orderDate)!, mine[0].product.warrantyMonths));
    }
    let assigneeId: string | null = null;
    if (dto.assignee) {
      const u = await tx.user.findUnique({ where: { email: dto.assignee.toLowerCase() }, select: { id: true, status: true } });
      if (!u || (u.status !== 'ACTIVE' && u.id !== before?.assigneeId)) throw new BadRequestException('Người phụ trách không tồn tại hoặc đã ngừng dùng');
      assigneeId = u.id;
    }
    return {
      kind: dto.kind, urgent: dto.urgent ?? false, title: dto.title, description: dto.description ?? null, customerId: dto.customerId, contactName: dto.contactName ?? null, contactPhone: dto.contactPhone ?? null,
      orderId: dto.orderId ?? null, productId: dto.productId ?? null, quantity: dto.quantity ?? null, serial: dto.serial ?? null, receivedDate: fromDay(dto.receivedDate)!, dueDate: fromDay(dto.dueDate), warrantyUntil,
      goodsInDate: fromDay(dto.goodsInDate), goodsOutDate: fromDay(dto.goodsOutDate), assigneeId,
    };
  }
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('support-tickets')
export class SupportController {
  constructor(private readonly svc: SupportService) {}

  @RequirePermissions('ticket.view')
  @Get()
  list(@Query('customerId') customerId?: string, @Query('orderId') orderId?: string) {
    return this.svc.list({ customerId, orderId });
  }

  @RequirePermissions('ticket.view')
  @Get('purchases')
  purchases(@CurrentUser() user: AuthUser, @Query('customerId') customerId?: string, @Query('orderId') orderId?: string, @Query('q') q?: string) {
    return this.svc.purchases({ customerId, orderId, q }, user);
  }

  @RequirePermissions('ticket.view')
  @Get('stats')
  stats(@Query('from') from: string, @Query('to') to: string) {
    if (!DAY.test(from ?? '') || !DAY.test(to ?? '')) throw new BadRequestException('Chọn khoảng ngày cần xem.');
    return this.svc.stats(from, to);
  }

  @RequirePermissions('ticket.view')
  @Get(':id')
  one(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.one(id, user);
  }

  @RequirePermissions('ticket.manage')
  @Post()
  create(@Body() dto: TicketDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('ticket.manage')
  @Put(':id')
  update(@Param('id') id: string, @Body() dto: TicketDto, @CurrentUser() user: AuthUser) {
    return this.svc.update(id, dto, user);
  }

  // Người phụ trách chỉ có quyền xem vẫn ghi được tiến độ việc của mình; dịch vụ kiểm tra.
  @RequirePermissions('ticket.view')
  @Post(':id/notes')
  @HttpCode(HttpStatus.OK)
  note(@Param('id') id: string, @Body() dto: TicketNoteDto, @CurrentUser() user: AuthUser) {
    return this.svc.note(id, dto, user);
  }

  @RequirePermissions('ticket.manage')
  @Post(':id/close')
  @HttpCode(HttpStatus.OK)
  close(@Param('id') id: string, @Body() dto: CloseTicketDto, @CurrentUser() user: AuthUser) {
    return this.svc.close(id, dto, user);
  }

  @RequirePermissions('ticket.manage')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancel(id, dto.reason, user);
  }

  @RequirePermissions('ticket.manage')
  @Post(':id/reopen')
  @HttpCode(HttpStatus.OK)
  reopen(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) {
    return this.svc.reopen(id, dto.reason, user);
  }
}

@Module({ controllers: [SupportController], providers: [SupportService] })
export class SupportModule {}
