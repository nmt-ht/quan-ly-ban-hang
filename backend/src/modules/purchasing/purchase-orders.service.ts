import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, PurchaseOrderStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { checkContractLink } from '../contracts/contract-link.js';
import { InventoryService, StockActor, VoucherLineInput } from '../inventory/inventory.service.js';
import { LedgerService, PostEntryInput } from '../accounting/ledger.service.js';
import { StockProduct, byStockAccount } from '../../common/stock-account.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { AuditService } from '../../audit/audit.service.js';
import { PURCHASE_RETURN_INCLUDE, purchaseReturnToApi } from './purchase-returns.js';
import { assertNotOnAdvance, cleanSupplierInvoice } from './supplier-invoice.dto.js';
import { documentDay } from '../../common/period-lock.js';
import { OPEN_STATUSES, PurchaseOrderPageQuery, purchasePageOf, purchaseWhere } from './purchase-order-page.js';
import { diff, vnd } from '../../audit/audit.diff.js';
import {
  LineNumbers, STATUS_LABEL, canCancel, canComplete, canEdit, canReceive, canSend, receivedValueOf, round4, statusAfterReceipt,
  taxBreakdownOf, totalValueOf,
} from './purchase-order.rules.js';

type Tx = Prisma.TransactionClient;

export interface OrderLineInput {
  productId: string;
  quantity: number; // in unitName
  unitPrice: number; // per unitName
  unitPriceFx?: number;
  unitName?: string;
  ratioToBase?: number;
  vatRate?: number;
  warehouseId?: string;
}

export interface OrderInput {
  supplierId: string;
  date: string; // YYYY-MM-DD
  note?: string;
  /** Ngày nhà cung cấp hẹn giao. */
  expectedDate?: string;
  /** Hợp đồng mua mà đơn này thực hiện; phải của đúng nhà cung cấp và còn đang thực hiện. */
  contractId?: string;
  /** Mua bằng ngoại tệ: mã tiền và tỷ giá; cùng có hoặc cùng không. */
  currency?: string;
  exchangeRate?: number;
  lines: OrderLineInput[];
  /** The updatedAt the editor loaded; a different one on the server means someone else saved first. */
  updatedAt?: string;
}

export interface ReceiptInput {
  date: string;
  note?: string;
  /** Hoá đơn GTGT của NCC cho lần nhận này (có thể bổ sung sau). */
  invoiceSeries?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  items: { lineIndex: number; quantity: number; warehouseId: string }[];
}

const INCLUDE = {
  lines: { orderBy: { sortOrder: 'asc' } },
  createdBy: { select: { email: true } },
  returns: { include: PURCHASE_RETURN_INCLUDE, orderBy: { createdAt: 'asc' } },
  receipts: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] },
} as const satisfies Prisma.PurchaseOrderInclude;

type Row = Prisma.PurchaseOrderGetPayload<{ include: typeof INCLUDE }>;

const numbers = (l: Row['lines'][number]): LineNumbers => ({
  quantity: l.quantity.toNumber(), unitPrice: l.unitPrice.toNumber(), receivedQuantity: l.receivedQuantity.toNumber(), vatRate: l.vatRate.toNumber(),
});

/** The frontend's PurchaseOrder: day-only dates, creator e-mail, totals derived from the lines. */
export function orderToApi({ lines, createdBy, createdById: _c, date, sentDate, expectedDate, receivedDate, returns, receipts, ...o }: Row) {
  const nums = lines.map(numbers);
  return {
    ...o,
    // Từng lần nhận hàng và hoá đơn GTGT của NCC kèm theo (bổ sung được sau khi hoá đơn về).
    receipts: receipts.map((r) => ({
      id: r.id, date: toDay(r.date)!, amount: r.amount.toNumber() as number | null,
      invoiceSeries: r.invoiceSeries, invoiceNo: r.invoiceNo, invoiceDate: toDay(r.invoiceDate),
    })),
    date: toDay(date)!,
    sentDate: toDay(sentDate),
    expectedDate: toDay(expectedDate),
    receivedDate: toDay(receivedDate),
    createdBy: createdBy.email,
    totalValue: totalValueOf(nums),
    receivedValue: receivedValueOf(nums),
    // Trả lại hàng mua: every phiếu TLM…, and the value of the ones not huỷ — công nợ = receivedValue − returnedValue.
    returns: returns.map(purchaseReturnToApi),
    returnedValue: returns.filter((r) => !r.isCancelled).reduce((s, r) => s + r.amount.toNumber(), 0) as number | null,
    lines: lines.map(({ orderId: _o, sortOrder: _s, ...l }) => l),
  };
}

function assertExpected(expected: string | undefined, ordered: string) {
  if (!expected) return;
  if (toDay(fromDay(expected)) !== expected) throw new BadRequestException('Ngày hẹn giao không hợp lệ.');
  if (expected < ordered) throw new BadRequestException('Ngày hẹn giao không được trước ngày đặt hàng.');
}

/** A đơn nhập without giá nhập: đơn giá and the money totals are null. */
export function withoutPrices(o: ReturnType<typeof orderToApi>) {
  return {
    ...o, totalValue: null, receivedValue: null, returnedValue: null, lines: o.lines.map((l) => ({ ...l, unitPrice: null, unitPriceFx: null })),
    receipts: o.receipts.map((r) => ({ ...r, amount: null })),
    returns: o.returns.map((r) => ({ ...r, amount: null, lines: r.lines.map((l) => ({ ...l, amount: null })) })),
  };
}

@Injectable()
export class PurchaseOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly inventory: InventoryService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
  ) {}

  /** An order as the edit diff compares it: NCC by name, lines as "VT0000001 × 10 Cái @ 50.000 ₫ · VAT 8%". */
  private async described(tx: Tx, o: {
    supplierId: string; date: Date | string; expectedDate?: Date | string | null; note: string | null; contractId?: string | null; currency?: string | null; exchangeRate?: unknown;
    lines: { productId: string; quantity: unknown; unitPrice: unknown; unitName?: string | null; vatRate?: unknown }[];
  }) {
    const [supplier, products, contract] = await Promise.all([
      tx.supplier.findUnique({ where: { id: o.supplierId }, select: { code: true, name: true } }),
      tx.product.findMany({ where: { id: { in: o.lines.map((l) => l.productId) } }, select: { id: true, code: true, baseUnit: true } }),
      o.contractId ? tx.contract.findUnique({ where: { id: o.contractId }, select: { code: true } }) : null,
    ]);
    const p = new Map(products.map((x) => [x.id, x]));
    return {
      supplier: supplier ? `${supplier.code} · ${supplier.name}` : o.supplierId,
      date: typeof o.date === 'string' ? o.date : toDay(o.date),
      expected: !o.expectedDate ? null : typeof o.expectedDate === 'string' ? o.expectedDate : toDay(o.expectedDate),
      note: o.note,
      contract: contract?.code ?? null,
      currency: o.currency ? `${o.currency}, tỷ giá ${Number(o.exchangeRate).toLocaleString('vi-VN')}` : null,
      lines: o.lines.map((l) => `${p.get(l.productId)?.code ?? l.productId} × ${Number(l.quantity)} ${l.unitName ?? p.get(l.productId)?.baseUnit ?? ''} @ ${vnd(l.unitPrice)} · VAT ${Number(l.vatRate ?? 0)}%`),
    };
  }

  /**
   * Đơn nhập. `since`: open orders plus those dated from then (what the app loads at sign-in, Pha 1.1). `pick`: just
   * these, by id or mã, for screens showing older ones.
   */
  async findAll(since?: Date, pick?: { ids?: string[]; codes?: string[] }) {
    const where: Prisma.PurchaseOrderWhereInput = pick?.ids?.length || pick?.codes?.length
      ? { OR: [...(pick.ids?.length ? [{ id: { in: pick.ids } }] : []), ...(pick.codes?.length ? [{ code: { in: pick.codes } }] : [])] }
      : since ? { OR: [{ status: { in: OPEN_STATUSES } }, { date: { gte: since } }] } : {};
    const rows = await this.prisma.purchaseOrder.findMany({ where, include: INCLUDE, orderBy: [{ date: 'desc' }, { code: 'desc' }] });
    return rows.map(orderToApi);
  }

  /** Danh sách đơn nhập theo trang (Pha 1.1), see purchase-order-page.ts. Without `prices` giá nhập is left out first. */
  async page(q: PurchaseOrderPageQuery, prices: boolean) {
    const [rows, suppliers, products, users] = await Promise.all([
      this.prisma.purchaseOrder.findMany({ where: purchaseWhere(q), include: INCLUDE }),
      this.prisma.supplier.findMany({ select: { id: true, code: true, name: true } }),
      this.prisma.product.findMany({ select: { id: true, code: true, name: true, crossRefCode: true } }),
      this.prisma.user.findMany({ select: { email: true, name: true } }),
    ]);
    const orders = rows.map((r) => (prices ? orderToApi(r) : withoutPrices(orderToApi(r))));
    return purchasePageOf(orders, q, {
      suppliers: new Map(suppliers.map((x) => [x.id, x])),
      products: new Map(products.map((p) => [p.id, p])),
      users: new Map(users.map((u) => [u.email, u.name])),
    });
  }

  /** Số đơn nhập của từng nhà cung cấp trên toàn bộ lịch sử. */
  async supplierStats() {
    const rows = await this.prisma.purchaseOrder.groupBy({ by: ['supplierId'], _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.supplierId, { orderCount: r._count._all }]));
  }

  async findOne(id: string, db: Tx | PrismaService = this.prisma) {
    const o = await db.purchaseOrder.findUnique({ where: { id }, include: INCLUDE });
    if (!o) throw new NotFoundException('Không tìm thấy đơn nhập');
    return orderToApi(o);
  }

  create(input: OrderInput, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      assertExpected(input.expectedDate, input.date);
      await this.checkRefs(tx, input);
      await checkContractLink(tx, input.contractId, 'MUA', input.supplierId);
      const o = await tx.purchaseOrder.create({
        data: {
          code: await this.sequences.nextCode('DN', tx),
          supplierId: input.supplierId, date: fromDay(input.date)!, expectedDate: fromDay(input.expectedDate), note: input.note ?? null, contractId: input.contractId ?? null, currency: input.currency ?? null, exchangeRate: input.exchangeRate ?? null, status: 'NHAP', createdById: userId,
          lines: { create: lineRows(input.lines) },
        },
      });
      const saved = await this.findOne(o.id, tx);
      const d = await this.described(tx, { ...input, note: input.note ?? null });
      await this.audit.log(tx, {
        action: 'purchase_order.create', entityType: 'PurchaseOrder', entityId: o.id, entityCode: o.code,
        summary: `Lập đơn nhập hàng ${o.code} · ${d.supplier} · ${input.lines.length} dòng · ${vnd(saved.totalValue)}`,
      });
      return saved;
    });
  }

  /** Only a Nháp order can be edited; the lines are replaced as a whole. */
  update(id: string, input: OrderInput) {
    return this.prisma.$transaction(async (tx) => {
      const o = await this.locked(tx, id);
      if (input.updatedAt && new Date(input.updatedAt).getTime() !== o.updatedAt.getTime()) {
        throw new ConflictException(`${o.code} vừa được người khác lưu — tải lại để xem bản mới rồi sửa tiếp.`);
      }
      if (!canEdit(o.status)) throw new BadRequestException('Chỉ sửa được đơn ở trạng thái Nháp.');
      assertExpected(input.expectedDate, input.date);
      await this.checkRefs(tx, input);
      await checkContractLink(tx, input.contractId, 'MUA', input.supplierId, o.contractId);
      const before = await this.described(tx, o);
      await tx.purchaseOrderLine.deleteMany({ where: { orderId: id } });
      await tx.purchaseOrder.update({
        where: { id },
        data: { supplierId: input.supplierId, date: fromDay(input.date)!, expectedDate: fromDay(input.expectedDate), note: input.note ?? null, contractId: input.contractId ?? null, currency: input.currency ?? null, exchangeRate: input.exchangeRate ?? null, lines: { create: lineRows(input.lines) } },
      });
      const after = await this.described(tx, { ...input, note: input.note ?? null });
      await this.audit.log(tx, {
        action: 'purchase_order.update', entityType: 'PurchaseOrder', entityId: id, entityCode: o.code, summary: `Sửa đơn nhập hàng ${o.code}`,
        changes: diff(before, after, { supplier: 'Nhà cung cấp', date: 'Ngày đặt', expected: 'Ngày hẹn giao', note: 'Diễn giải', contract: 'Hợp đồng', currency: 'Loại tiền', lines: 'Dòng hàng' }),
      });
      return this.findOne(id, tx);
    });
  }

  /** Nhà cung cấp hẹn hoặc dời ngày giao: sửa được cả khi đơn đã gửi, tới lúc nhận đủ. */
  setExpectedDate(id: string, date: string | undefined) {
    return this.prisma.$transaction(async (tx) => {
      const o = await this.locked(tx, id);
      if (!canSend(o.status) && !canReceive(o.status)) throw new BadRequestException(`Đơn ${STATUS_LABEL[o.status].toLowerCase()}, không còn hàng để hẹn giao.`);
      assertExpected(date, toDay(o.date)!);
      await tx.purchaseOrder.update({ where: { id }, data: { expectedDate: fromDay(date) } });
      await this.audit.log(tx, {
        action: 'purchase_order.expected', entityType: 'PurchaseOrder', entityId: id, entityCode: o.code, summary: `Ngày hẹn giao của ${o.code}`,
        changes: diff({ expected: toDay(o.expectedDate) }, { expected: date ?? null }, { expected: 'Ngày hẹn giao' }),
      });
      return this.findOne(id, tx);
    });
  }

  send(id: string) {
    return this.transition(id, canSend, { status: 'DA_GUI_NCC', sentDate: fromDay(vnDay())! },
      'purchase_order.send', (c) => `Gửi đơn nhập hàng ${c} cho nhà cung cấp`);
  }

  complete(id: string) {
    return this.transition(id, canComplete, { status: 'HOAN_TAT' }, 'purchase_order.complete',
      (c, from) => `Hoàn tất đơn nhập hàng ${c}${from === 'NHAN_MOT_PHAN' ? ' (chốt ngắn khi mới nhận một phần)' : ''}`);
  }

  cancel(id: string, reason: string | undefined) {
    return this.prisma.$transaction(async (tx) => {
      const o = await this.locked(tx, id);
      const received = receivedValueOf(o.lines.map(numbers));
      if (!canCancel(o.status, received)) {
        throw new BadRequestException(received ? 'Đơn đã nhận hàng — không huỷ được (đã có tồn kho và công nợ).' : `Đơn ${STATUS_LABEL[o.status].toLowerCase()} không huỷ được.`);
      }
      await tx.purchaseOrder.update({ where: { id }, data: { status: 'HUY', cancelReason: reason ?? null } });
      await this.audit.log(tx, {
        action: 'purchase_order.cancel', entityType: 'PurchaseOrder', entityId: id, entityCode: o.code,
        summary: `Huỷ đơn nhập hàng ${o.code}${reason ? `: ${reason}` : ''}`,
      });
      return this.findOne(id, tx);
    });
  }

  /**
   * Nhận hàng: one phiếu nhập kho per warehouse (through InventoryService, same transaction), received
   * quantities raised (never past the ordered quantity), status recomputed. receivedValue — and with it
   * công nợ phải trả — follows from the lines. Dịch vụ lines are received without a phiếu kho.
   */
  receive(id: string, input: ReceiptInput, user: StockActor) {
    return this.prisma.$transaction(async (tx) => {
      const o = await this.locked(tx, id);
      if (!canReceive(o.status)) throw new BadRequestException('Đơn này không ở trạng thái nhận hàng được.');
      const invoice = cleanSupplierInvoice(input);
      await assertNotOnAdvance(tx, invoice, o.supplierId);
      // Ngày nhận: not after hôm nay, not before the đơn was đặt, not in the closed kỳ.
      const day = await documentDay(tx, input.date, 'Nhận hàng', [[`ngày đặt đơn ${o.code}`, toDay(o.date)]]);
      const products = new Map(
        (await tx.product.findMany({ where: { id: { in: o.lines.map((l) => l.productId) } }, select: { id: true, type: true, stockAccount: true } })).map((p) => [p.id, p]),
      );

      const received = o.lines.map((l) => l.receivedQuantity.toNumber());
      const byWarehouse = new Map<string, Map<string, { quantity: number; value: number }>>();
      for (const it of input.items) {
        const line = o.lines[it.lineIndex];
        if (!line) throw new BadRequestException(`Dòng ${it.lineIndex + 1} không có trong đơn.`);
        // More than the dòng still owes is refused, not cut down without a word: the phiếu nhập must match the goods.
        const owed = round4(line.quantity.toNumber() - received[it.lineIndex]);
        const qty = round4(it.quantity);
        if (qty > owed) throw new BadRequestException(`Dòng ${it.lineIndex + 1}: còn phải nhận ${owed}, không nhận được ${qty}.`);
        if (qty <= 0) continue;
        received[it.lineIndex] = round4(received[it.lineIndex] + qty);
        if (products.get(line.productId)?.type === 'DICH_VU') continue;
        const base = round4(qty * line.ratioToBase.toNumber());
        const perWarehouse = byWarehouse.get(it.warehouseId) ?? new Map();
        const prev = perWarehouse.get(line.productId) ?? { quantity: 0, value: 0 };
        perWarehouse.set(line.productId, { quantity: round4(prev.quantity + base), value: prev.value + qty * line.unitPrice.toNumber() });
        byWarehouse.set(it.warehouseId, perWarehouse);
      }
      if (received.every((q, i) => q === o.lines[i].receivedQuantity.toNumber())) {
        throw new BadRequestException('Không có số lượng nào để nhận — các dòng đã nhận đủ hoặc số nhận bằng 0.');
      }

      const voucherIds: string[] = [];
      for (const [warehouseId, items] of byWarehouse) {
        const lines: VoucherLineInput[] = [...items].map(([productId, x]) => ({
          productId, quantity: x.quantity, unitPrice: x.quantity ? Math.round(x.value / x.quantity) : 0, // giá nhập per base unit
        }));
        voucherIds.push(await this.inventory.post(tx, {
          type: 'NHAP', date: day, warehouseId, lines, purchaseOrderId: o.id,
          reason: `Nhập hàng theo đơn ${o.code}${input.note ? ` — ${input.note}` : ''}`,
        }, user));
      }

      for (const [i, l] of o.lines.entries()) {
        if (received[i] !== l.receivedQuantity.toNumber()) {
          await tx.purchaseOrderLine.update({ where: { id: l.id }, data: { receivedQuantity: received[i] } });
        }
      }
      const status = statusAfterReceipt(o.lines.map((l, i) => ({ ...numbers(l), receivedQuantity: received[i] })));
      // Ngày nhận of the đơn is its latest lần nhận — a lần entered late with an earlier date does not move it back.
      const last = toDay(o.receivedDate);
      await tx.purchaseOrder.update({ where: { id }, data: { status, receivedDate: fromDay(last && last > day ? last : day) } });
      const saved = await this.findOne(id, tx);
      const before = receivedValueOf(o.lines.map(numbers));
      // One khoản công nợ phải trả per lần nhận hàng.
      if (saved.receivedValue! - before > 0) {
        const amount = saved.receivedValue! - before;
        let g642 = 0;
        const stocked: { product: StockProduct; value: number }[] = [];
        const taxed: { goods: number; rate: number }[] = [];
        for (const [i, l] of o.lines.entries()) {
          const delta = round4(received[i] - l.receivedQuantity.toNumber());
          if (delta <= 0) continue;
          const goods = Math.round(delta * l.unitPrice.toNumber());
          const product = products.get(l.productId)!;
          if (product.type === 'DICH_VU') g642 += goods;
          else stocked.push({ product, value: goods });
          taxed.push({ goods, rate: l.vatRate.toNumber() });
        }
        const receipt = await tx.purchaseOrderReceipt.create({
          data: {
            orderId: id, date: fromDay(day)!, amount,
            invoiceSeries: invoice.series, invoiceNo: invoice.no, invoiceDate: fromDay(invoice.date),
            taxBreakdown: taxBreakdownOf(taxed, amount),
          },
        });
        // Kế toán: Nợ TK kho/642 (giá trị hàng/dịch vụ chưa thuế) + Nợ 133 (VAT đầu vào) / Có 331 (phải trả NCC).
        if (await this.ledger.isLedgerActive(tx, day)) {
          const goods = byStockAccount(stocked);
          const vat = amount - g642 - goods.reduce((s, g) => s + g.amount, 0); // phần còn lại = thuế GTGT (gộp chênh lệch làm tròn)
          const lines: PostEntryInput['lines'] = goods.map((g) => ({ accountCode: g.accountCode, debit: g.amount }));
          if (g642) lines.push({ accountCode: '642', debit: g642 });
          if (vat) lines.push({ accountCode: '133', debit: vat });
          lines.push({ accountCode: '331', credit: amount, partnerType: 'NHA_CUNG_CAP' as const, supplierId: o.supplierId });
          await this.ledger.postEntry(tx, {
            date: day, source: 'PURCHASE_RECEIPT', refType: 'PurchaseOrderReceipt', refId: receipt.id, createdById: user.id,
            description: `Nhập mua hàng - đơn ${o.code}`, lines,
          });
        }
      }
      await this.audit.log(tx, {
        action: 'purchase_order.receive', entityType: 'PurchaseOrder', entityId: id, entityCode: o.code,
        summary: `Nhận hàng đơn ${o.code}: ${vnd(saved.receivedValue - before)}, công nợ phải trả tăng · ${STATUS_LABEL[status]}${input.note ? ` · ${input.note}` : ''}`,
        related: await this.inventory.codes(tx, voucherIds),
      });
      // Đọc lại sau khi đã ghi lần nhận: đơn trả về phải có lần nhận mới (và hoá đơn NCC của nó).
      return this.findOne(id, tx);
    });
  }

  /** Bổ sung / sửa hoá đơn GTGT của NCC cho một lần nhận (hoá đơn thường về sau hàng). Không đổi số tiền nên không chạm sổ cái. */
  setReceiptInvoice(orderId: string, receiptId: string, input: { invoiceSeries?: string; invoiceNo?: string; invoiceDate?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.purchaseOrderReceipt.findUnique({ where: { id: receiptId }, include: { order: { select: { id: true, code: true, supplierId: true } } } });
      if (!r || r.orderId !== orderId) throw new NotFoundException('Không tìm thấy lần nhận hàng của đơn này.');
      const { series, no, date } = cleanSupplierInvoice(input);
      await assertNotOnAdvance(tx, { series, no }, r.order.supplierId);
      await tx.purchaseOrderReceipt.update({ where: { id: receiptId }, data: { invoiceSeries: series, invoiceNo: no, invoiceDate: fromDay(date) } });
      await this.audit.log(tx, {
        action: 'purchase_order.receipt_invoice', entityType: 'PurchaseOrder', entityId: orderId, entityCode: r.order.code,
        summary: `Hoá đơn NCC cho lần nhận ${toDay(r.date)} của đơn ${r.order.code}: ${no ? `${series ?? ''} ${no}`.trim() : 'bỏ trống'}`,
      });
      return this.findOne(orderId, tx);
    });
  }

  private async transition(
    id: string, allowed: (s: PurchaseOrderStatus) => boolean, data: Prisma.PurchaseOrderUpdateInput,
    action: string, summary: (code: string, from: PurchaseOrderStatus) => string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const o = await this.locked(tx, id);
      if (!allowed(o.status)) throw new BadRequestException(`Đơn đang ở trạng thái ${STATUS_LABEL[o.status]} — không làm được thao tác này.`);
      await tx.purchaseOrder.update({ where: { id }, data });
      await this.audit.log(tx, { action, entityType: 'PurchaseOrder', entityId: id, entityCode: o.code, summary: summary(o.code, o.status) });
      return this.findOne(id, tx);
    });
  }

  // The order row is locked for the rest of the transaction: two "Nhận hàng" at once cannot both pass.
  private async locked(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "PurchaseOrder" WHERE "id" = ${id} FOR UPDATE`;
    const o = await tx.purchaseOrder.findUnique({ where: { id }, include: { lines: { orderBy: { sortOrder: 'asc' } } } });
    if (!o) throw new NotFoundException('Không tìm thấy đơn nhập');
    return o;
  }

  private async checkRefs(tx: Tx, input: OrderInput) {
    const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
    if (!supplier) throw new BadRequestException('Nhà cung cấp không tồn tại');
    if (!input.lines.length) throw new BadRequestException('Thêm ít nhất một dòng hàng');
    if (!!input.currency !== !!input.exchangeRate) throw new BadRequestException(input.currency ? `Nhập tỷ giá quy đổi ${input.currency} ra VND.` : 'Chọn loại tiền cho tỷ giá.');
    for (const l of input.lines) {
      if (!input.exchangeRate) l.unitPriceFx = undefined;
      else if (l.unitPriceFx != null) l.unitPrice = Math.round(l.unitPriceFx * input.exchangeRate);
    }
    const ids = [...new Set(input.lines.map((l) => l.productId))];
    const products = await tx.product.findMany({ where: { id: { in: ids } }, include: { unitConversions: true } });
    if (products.length !== ids.length) throw new BadRequestException('Có mặt hàng không tồn tại');
    // Tỷ lệ quy đổi comes from the mặt hàng's ĐVT, never from the form: it decides how much stock a receipt adds.
    for (const [i, l] of input.lines.entries()) {
      const p = products.find((x) => x.id === l.productId)!;
      if (!l.unitName) l.ratioToBase = 1;
      else {
        const uc = p.unitConversions.find((u) => u.unitName === l.unitName);
        if (!uc) throw new BadRequestException(`Dòng ${i + 1}: ${p.code} không có ĐVT "${l.unitName}".`);
        l.ratioToBase = uc.ratioToBaseUnit.toNumber();
      }
    }
  }
}

function lineRows(lines: OrderLineInput[]) {
  return lines.map((l, i) => ({
    productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, unitPriceFx: l.unitPriceFx ?? null, receivedQuantity: 0, unitName: l.unitName ?? null,
    ratioToBase: l.ratioToBase ?? 1, vatRate: l.vatRate ?? 0, warehouseId: l.warehouseId ?? null, sortOrder: i,
  }));
}
