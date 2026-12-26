import {
  BadRequestException, Body, ConflictException, Controller, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Post, Query, UseGuards,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsNumber, IsOptional, IsPositive, Matches, Min, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { stockAccountOf } from '../../common/stock-account.js';
import { assertOpenPeriod, documentDay } from '../../common/period-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { LedgerLineInput, LedgerService } from '../accounting/ledger.service.js';
import { SupplierInvoiceDto, assertNotOnAdvance, cleanSupplierInvoice } from './supplier-invoice.dto.js';
import { assertAfterRevaluation } from '../fx/fx-book.js';
import { roundFx } from '../fx/fx.rules.js';
import { allocateCost, avgAfterCost, splitStockCogs, undoStockCost } from './landed-cost.rules.js';
import type { AllocationBasis } from './landed-cost.rules.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** TK được hạch toán trên hoá đơn không qua kho: chi phí bán hàng, quản lý, tài chính, khác và chi phí trả trước. Hàng tồn kho đi qua phiếu nhập kho, không qua đây. */
export const BILL_ACCOUNTS = ['641', '642', '635', '811', '242', '211', '2411', '2412', '2413'];
/** "Tài khoản" của một dòng chi phí mua hàng: không phải TK, mà là lệnh phân bổ vào giá nhập hàng đã nhận của một đơn nhập. */
export const GIA_NHAP = 'GIA_NHAP';
export const VAT_RATES = [0, 5, 8, 10];

export class PurchaseBillLineDto {
  @Text(10) accountCode!: string;
  @Text(200) description!: string;
  @IsNumber() @IsPositive({ message: 'Số tiền phải lớn hơn 0' }) amount!: number; // chưa thuế
  @IsNumber() @IsIn(VAT_RATES, { message: 'Thuế suất phải là 0, 5, 8 hoặc 10' }) vatRate!: number;
}

export class PurchaseBillDto extends SupplierInvoiceDto {
  @Text(60) supplierId!: string;
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @OptionalText(300) description?: string;
  /** Đơn nhập nhận chi phí mua hàng (bắt buộc khi có dòng GIA_NHAP). */
  @OptionalText(60) purchaseOrderId?: string;
  @IsOptional() @IsIn(['GIA_TRI', 'SO_LUONG'], { message: 'Phân bổ theo giá trị hoặc số lượng' }) allocationBasis?: AllocationBasis;
  /** Hoá đơn bằng ngoại tệ: số tiền các dòng là nguyên tệ, quy đổi ra VND theo tỷ giá này. */
  @IsOptional() @Matches(/^(?!VND)[A-Z]{3}$/, { message: 'Loại tiền là mã 3 chữ cái khác VND, VD USD' }) currency?: string;
  @IsOptional() @IsNumber() @IsPositive({ message: 'Tỷ giá phải lớn hơn 0' }) exchangeRate?: number;
  @IsArray() @ArrayMinSize(1, { message: 'Thêm ít nhất một dòng chi phí' }) @ValidateNested({ each: true }) @Type(() => PurchaseBillLineDto)
  lines!: PurchaseBillLineDto[];
}

/** Tờ khai hàng nhập khẩu của một đơn mua. */
export class ImportDeclarationDto {
  @Text(60) purchaseOrderId!: string;
  @Matches(DAY, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(30) declarationNo!: string;
  @IsNumber() @IsPositive({ message: 'Trị giá tính thuế phải lớn hơn 0' }) customsValue!: number;
  @IsNumber() @Min(0, { message: 'Thuế nhập khẩu không được âm' }) duty!: number;
  @IsOptional() @IsNumber() @Min(0, { message: 'Thuế tiêu thụ đặc biệt không được âm' }) exciseTax?: number;
  @IsOptional() @IsNumber() @Min(0, { message: 'Thuế bảo vệ môi trường không được âm' }) envTax?: number;
  @IsNumber() @IsIn(VAT_RATES, { message: 'Thuế suất phải là 0, 5, 8 hoặc 10' }) vatRate!: number;
  /** Bỏ trống = (trị giá tính thuế + thuế nhập khẩu + tiêu thụ đặc biệt + bảo vệ môi trường) × thuế suất. */
  @IsOptional() @IsNumber() @Min(0, { message: 'Thuế GTGT không được âm' }) vat?: number;
  @IsOptional() @IsIn(['GIA_TRI', 'SO_LUONG'], { message: 'Phân bổ theo giá trị hoặc số lượng' }) allocationBasis?: AllocationBasis;
  @OptionalText(300) description?: string;
}

export class CancelBillDto {
  @OptionalText(300) reason?: string;
}

const INCLUDE = {
  lines: { orderBy: { sortOrder: 'asc' } },
  supplier: { select: { code: true, name: true } },
  purchaseOrder: { select: { code: true } },
  allocations: true,
  dutyVoucher: { select: { code: true } },
  vatVoucher: { select: { code: true } },
  exciseVoucher: { select: { code: true } },
  envVoucher: { select: { code: true } },
} as const satisfies Prisma.PurchaseBillInclude;
type Row = Prisma.PurchaseBillGetPayload<{ include: typeof INCLUDE }>;

export function billToApi(b: Row) {
  return {
    id: b.id, code: b.code, supplierId: b.supplierId, supplierCode: b.supplier.code, supplierName: b.supplier.name,
    date: toDay(b.date)!, description: b.description, invoiceSeries: b.invoiceSeries, invoiceNo: b.invoiceNo, invoiceDate: toDay(b.invoiceDate),
    taxable: b.taxable.toNumber(), vat: b.vat.toNumber(), total: b.total.toNumber(),
    isCancelled: b.isCancelled, cancelReason: b.cancelReason,
    isImport: b.isImport, customsValue: b.customsValue?.toNumber() ?? null, importVatRate: b.importVatRate?.toNumber() ?? null, dutyVoucherCode: b.dutyVoucher?.code ?? null, vatVoucherCode: b.vatVoucher?.code ?? null,
    duty: b.isImport ? importDutyOf(b) : 0, exciseTax: b.exciseTax.toNumber(), envTax: b.envTax.toNumber(), exciseVoucherCode: b.exciseVoucher?.code ?? null, envVoucherCode: b.envVoucher?.code ?? null,
    currency: b.currency, exchangeRate: b.exchangeRate?.toNumber() ?? null,
    purchaseOrderId: b.purchaseOrderId, purchaseOrderCode: b.purchaseOrder?.code ?? null, allocationBasis: b.allocationBasis,
    allocations: b.allocations.map((a) => ({ productId: a.productId, amount: a.amount.toNumber(), toStock: a.toStock.toNumber(), toCogs: a.toCogs.toNumber() })),
    lines: b.lines.map((l) => ({ id: l.id, accountCode: l.accountCode, description: l.description, amount: l.amount.toNumber(), amountFx: l.amountFx?.toNumber() ?? null, vatRate: l.vatRate.toNumber() })),
  };
}

/** Thuế nhập khẩu của tờ khai: `taxable` gồm mọi thuế vào giá nhập, trừ tiêu thụ đặc biệt và bảo vệ môi trường. */
export const importDutyOf = (b: Pick<Row, 'taxable' | 'exciseTax' | 'envTax'>): number => b.taxable.toNumber() - b.exciseTax.toNumber() - b.envTax.toNumber();

/** Chi phí mua hàng đã chia cho một mặt hàng của đơn nhập. */
interface Allocation {
  productId: string;
  /** Tài khoản kho của mặt hàng. */
  account: string;
  amount: number;
  toStock: number;
  toCogs: number;
  /** Số lượng (ĐVT chính) đang tồn nhận phần toStock; lúc huỷ so với tồn hiện tại. */
  stocked: number;
  avgAfter: number;
}

/** Chi phí mua hàng ghi Nợ: tài khoản kho phần hàng còn trong kho, 632 phần của hàng đã bán. */
function landedDebits(allocations: Allocation[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of allocations) {
    if (a.toStock) out.set(a.account, (out.get(a.account) ?? 0) + a.toStock);
    if (a.toCogs) out.set('632', (out.get('632') ?? 0) + a.toCogs);
  }
  return out;
}

/** Tổng chưa thuế, thuế và tổng thanh toán của các dòng (thuế làm tròn từng dòng, như hoá đơn). */
export function billTotals(lines: { amount: number; vatRate: number }[]) {
  let taxable = 0, vat = 0;
  for (const l of lines) {
    const amount = Math.round(l.amount);
    taxable += amount;
    vat += Math.round((amount * l.vatRate) / 100);
  }
  return { taxable, vat, total: taxable + vat };
}

/**
 * Hoá đơn mua hàng / dịch vụ không qua kho (HM…): điện, nước, vận chuyển, thuê ngoài… Là một khoản công nợ phải trả của
 * NCC (PayablesService), trả bằng phiếu chi như lần nhận hàng. Sổ cái: Nợ chi phí (+ Nợ 133) / Có 331.
 */
@Injectable()
export class PurchaseBillsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
  ) {}

  async list(q: { from?: string; to?: string; supplierId?: string }) {
    const where: Prisma.PurchaseBillWhereInput = {};
    if (q.from || q.to) where.date = { ...(q.from ? { gte: fromDay(q.from)! } : {}), ...(q.to ? { lte: fromDay(q.to)! } : {}) };
    if (q.supplierId) where.supplierId = q.supplierId;
    const rows = await this.prisma.purchaseBill.findMany({ where, include: INCLUDE, orderBy: [{ date: 'desc' }, { code: 'desc' }], take: 1000 });
    return rows.map(billToApi);
  }

  async findOne(id: string) {
    const b = await this.prisma.purchaseBill.findUnique({ where: { id }, include: INCLUDE });
    if (!b) throw new NotFoundException('Không tìm thấy hoá đơn mua hàng.');
    return billToApi(b);
  }

  async create(dto: PurchaseBillDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const day = await documentDay(tx, dto.date, 'Hoá đơn mua hàng');
      const supplier = await tx.supplier.findUnique({ where: { id: dto.supplierId }, select: { code: true, name: true, isActive: true } });
      if (!supplier) throw new BadRequestException('Nhà cung cấp không tồn tại.');
      if (!supplier.isActive) throw new BadRequestException(`Nhà cung cấp ${supplier.name} đã ngừng hợp tác.`);

      const { series, no, date: invoiceDate } = cleanSupplierInvoice(dto);
      if (no) {
        // Cùng một hoá đơn của cùng NCC không ghi hai lần (kê khai trùng làm khấu trừ thuế hai lần).
        const dup = await tx.purchaseBill.findFirst({ where: { isImport: false, supplierId: dto.supplierId, invoiceSeries: series, invoiceNo: no, isCancelled: false }, select: { code: true } });
        if (dup) throw new ConflictException(`Hoá đơn ${series ?? ''} ${no} của ${supplier.name} đã ghi ở ${dup.code}.`.replace('  ', ' '));
        await assertNotOnAdvance(tx, { series, no }, dto.supplierId);
      }

      if (!!dto.currency !== !!dto.exchangeRate) throw new BadRequestException('Hoá đơn ngoại tệ cần cả loại tiền và tỷ giá.');
      if (dto.currency) await assertAfterRevaluation(tx, day, 'Hoá đơn ngoại tệ');
      const input = dto.lines.map((l) => {
        const fx = dto.currency ? roundFx(l.amount, dto.currency) : null;
        return { ...l, amount: Math.round(fx === null ? l.amount : fx * dto.exchangeRate!), amountFx: fx };
      });
      const landed = input.filter((l) => l.accountCode === GIA_NHAP);
      const codes = [...new Set(input.filter((l) => l.accountCode !== GIA_NHAP).map((l) => l.accountCode))];
      const bad = codes.find((c) => !BILL_ACCOUNTS.includes(c));
      if (bad) throw new BadRequestException(`Tài khoản ${bad} không dùng cho hoá đơn mua hàng không qua kho (chỉ ${BILL_ACCOUNTS.join(', ')}).`);
      const accts = await tx.account.findMany({ where: { code: { in: codes } }, select: { code: true, isDetail: true } });
      for (const c of codes) if (!accts.find((a) => a.code === c)?.isDetail) throw new BadRequestException(`Tài khoản ${c} không tồn tại hoặc không phải TK chi tiết.`);

      const { taxable, vat, total } = billTotals(input);
      if (total <= 0) throw new BadRequestException('Tổng hoá đơn phải lớn hơn 0.');

      // Chi phí mua hàng: phần chưa thuế của các dòng GIA_NHAP chia cho hàng đã nhận của đơn nhập, cộng vào giá bình quân.
      let allocations: Allocation[] = [];
      if (landed.length) {
        if (!dto.purchaseOrderId) throw new BadRequestException('Chọn đơn nhập hàng nhận chi phí mua hàng.');
        allocations = await this.allocate(tx, dto.purchaseOrderId, landed.reduce((s, l) => s + l.amount, 0), dto.allocationBasis ?? 'GIA_TRI');
      } else if (dto.purchaseOrderId) {
        throw new BadRequestException('Chỉ gắn đơn nhập hàng khi có dòng chi phí mua hàng phân bổ vào giá nhập.');
      }

      const code = await this.sequences.nextCode('HM', tx);
      const bill = await tx.purchaseBill.create({
        data: {
          code, supplierId: dto.supplierId, date: fromDay(day)!, description: dto.description ?? null,
          invoiceSeries: series, invoiceNo: no, invoiceDate: fromDay(invoiceDate),
          taxable, vat, total, createdById: user.id, currency: dto.currency ?? null, exchangeRate: dto.currency ? dto.exchangeRate : null,
          purchaseOrderId: landed.length ? dto.purchaseOrderId : null, allocationBasis: landed.length ? (dto.allocationBasis ?? 'GIA_TRI') : null,
          lines: { create: input.map((l, i) => ({ accountCode: l.accountCode, description: l.description, amount: l.amount, amountFx: l.amountFx, vatRate: l.vatRate, sortOrder: i })) },
          allocations: { create: allocations.map((a) => ({ productId: a.productId, amount: a.amount, toStock: a.toStock, toCogs: a.toCogs, stockedQuantity: a.stocked })) },
        },
        include: INCLUDE,
      });
      for (const a of allocations) await tx.product.update({ where: { id: a.productId }, data: { avgCost: a.avgAfter } });

      // Sổ cái: Nợ TK chi phí (từng TK) + Nợ 133 (VAT đầu vào) / Có 331 (phải trả NCC). Chi phí mua hàng: Nợ 156 / 155 phần hàng
      // còn trong kho, Nợ 632 phần của hàng đã bán.
      if (await this.ledger.isLedgerActive(tx, day)) {
        const byAccount = new Map<string, number>();
        for (const l of input.filter((x) => x.accountCode !== GIA_NHAP)) byAccount.set(l.accountCode, (byAccount.get(l.accountCode) ?? 0) + l.amount);
        for (const [account, amount] of landedDebits(allocations)) byAccount.set(account, (byAccount.get(account) ?? 0) + amount);
        const lines: LedgerLineInput[] = [...byAccount].map(([accountCode, debit]) => ({ accountCode, debit }));
        if (vat) lines.push({ accountCode: '133', debit: vat });
        lines.push({ accountCode: '331', credit: total, partnerType: 'NHA_CUNG_CAP', supplierId: dto.supplierId });
        await this.ledger.postEntry(tx, {
          date: day, source: 'PURCHASE_BILL', refType: 'PurchaseBill', refId: bill.id, createdById: user.id,
          description: `Mua hàng/dịch vụ ${code} - ${supplier.name}${dto.description ? ` (${dto.description})` : ''}`, lines,
        });
      }
      await this.audit.log(tx, {
        action: 'purchase_bill.create', entityType: 'PurchaseBill', entityId: bill.id, entityCode: code,
        summary: `Hoá đơn mua hàng ${code} · ${supplier.code} ${supplier.name} · ${vnd(total)} (thuế ${vnd(vat)})${dto.currency ? ` · ${dto.currency}, tỷ giá ${dto.exchangeRate!.toLocaleString('vi-VN')}` : ''}${no ? ` · HĐ ${series ?? ''} ${no}`.replace('  ', ' ') : ''}`,
        related: [supplier.code],
      });
      return billToApi(bill);
    });
  }

  /**
   * Tờ khai hàng nhập khẩu (TNK…): thuế nhập khẩu, tiêu thụ đặc biệt, bảo vệ môi trường vào giá nhập của hàng đã nhận; thuế GTGT hàng nhập khẩu được
   * khấu trừ. Tất cả nợ ngân sách: Nợ 156/155/632 / Có 3333, 3332, 33381; Nợ 133 / Có 33312. Nộp thuế ở ImportTaxPaymentsService.
   */
  async declareImport(dto: ImportDeclarationDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.purchaseOrder.findUnique({ where: { id: dto.purchaseOrderId }, select: { code: true, status: true, supplierId: true, supplier: { select: { code: true, name: true } } } });
      if (!order) throw new BadRequestException('Chọn đơn mua hàng của tờ khai.');
      if (order.status === 'HUY') throw new BadRequestException(`Đơn ${order.code} đã huỷ.`);
      const day = await documentDay(tx, dto.date, 'Tờ khai nhập khẩu');
      const duty = Math.round(dto.duty), excise = Math.round(dto.exciseTax ?? 0), env = Math.round(dto.envTax ?? 0), intoPrice = duty + excise + env;
      const vat = Math.round(dto.vat ?? ((Math.round(dto.customsValue) + intoPrice) * dto.vatRate) / 100);
      if (intoPrice + vat <= 0) throw new BadRequestException('Tờ khai không có khoản thuế nào thì không cần ghi.');
      if (vat && !dto.vatRate) throw new BadRequestException('Chọn thuế suất của thuế GTGT hàng nhập khẩu.');
      const dup = await tx.purchaseBill.findFirst({ where: { isImport: true, isCancelled: false, invoiceNo: { equals: dto.declarationNo, mode: 'insensitive' } }, select: { code: true } });
      if (dup) throw new ConflictException(`Tờ khai ${dto.declarationNo} đã ghi ở ${dup.code}.`);
      const basis = dto.allocationBasis ?? 'GIA_TRI', allocations = intoPrice ? await this.allocate(tx, dto.purchaseOrderId, intoPrice, basis) : [];
      const taxes = [{ amount: duty, name: 'Thuế nhập khẩu', account: '3333' }, { amount: excise, name: 'Thuế tiêu thụ đặc biệt', account: '3332' }, { amount: env, name: 'Thuế bảo vệ môi trường', account: '33381' }].filter((t) => t.amount);
      const code = await this.sequences.nextCode('TNK', tx);
      const bill = await tx.purchaseBill.create({
        data: {
          code, isImport: true, supplierId: order.supplierId, date: fromDay(day)!, description: dto.description ?? null, invoiceNo: dto.declarationNo, invoiceDate: fromDay(day),
          customsValue: Math.round(dto.customsValue), importVatRate: dto.vatRate, taxable: intoPrice, exciseTax: excise, envTax: env, vat, total: intoPrice + vat, createdById: user.id, purchaseOrderId: dto.purchaseOrderId,
          allocationBasis: intoPrice ? basis : null, lines: { create: taxes.map((t, sortOrder) => ({ accountCode: GIA_NHAP, description: `${t.name}, tờ khai ${dto.declarationNo}`, amount: t.amount, vatRate: 0, sortOrder })) },
          allocations: { create: allocations.map((a) => ({ productId: a.productId, amount: a.amount, toStock: a.toStock, toCogs: a.toCogs, stockedQuantity: a.stocked })) },
        },
        include: INCLUDE,
      });
      for (const a of allocations) await tx.product.update({ where: { id: a.productId }, data: { avgCost: a.avgAfter } });
      if (await this.ledger.isLedgerActive(tx, day)) {
        const lines: LedgerLineInput[] = [...landedDebits(allocations)].map(([accountCode, debit]) => ({ accountCode, debit }));
        lines.push({ accountCode: '133', debit: vat }, ...taxes.map((t) => ({ accountCode: t.account, credit: t.amount })), { accountCode: '33312', credit: vat });
        await this.ledger.postEntry(tx, {
          date: day, source: 'PURCHASE_BILL', refType: 'PurchaseBill', refId: bill.id, createdById: user.id, description: `Thuế hàng nhập khẩu ${code}, tờ khai ${dto.declarationNo} · đơn ${order.code}`, lines,
        });
      }
      await this.audit.log(tx, {
        action: 'purchase_bill.import', entityType: 'PurchaseBill', entityId: bill.id, entityCode: code, related: [order.code, order.supplier.code],
        summary: `Tờ khai nhập khẩu ${code} · số ${dto.declarationNo} · đơn ${order.code} ${order.supplier.name}: ${[...taxes.map((t) => `${t.name.toLowerCase()} ${vnd(t.amount)}`), `thuế GTGT ${vnd(vat)}`].join(', ')}`,
      });
      return billToApi(bill);
    });
  }

  /**
   * Chia `total` (chưa thuế) cho hàng đã nhận của đơn nhập (trừ phần đã trả NCC, bỏ dịch vụ). Mỗi mặt hàng: phần đi vào tồn kho
   * theo tỷ lệ hàng còn lại (mọi kho), phần còn lại là giá vốn của hàng đã bán; giá bình quân tăng theo phần vào tồn kho.
   */
  private async allocate(tx: Prisma.TransactionClient, orderId: string, total: number, basis: AllocationBasis): Promise<Allocation[]> {
    const o = await tx.purchaseOrder.findUnique({
      where: { id: orderId },
      include: {
        lines: { include: { product: { select: { type: true, stockAccount: true } } } },
        returns: { where: { isCancelled: false }, include: { lines: true } },
      },
    });
    if (!o) throw new BadRequestException('Đơn nhập hàng không tồn tại.');
    if (o.status === 'HUY') throw new BadRequestException(`Đơn ${o.code} đã huỷ — không phân bổ chi phí được.`);

    // Khoá dòng hàng (cùng thứ tự id như InventoryService) rồi mới đọc giá bình quân và tồn: phiếu kho lưu cùng lúc phải chờ.
    const avgCost = await this.lockCosts(tx, o.lines.filter((l) => l.product.type !== 'DICH_VU').map((l) => l.productId));
    const byProduct = new Map<string, { quantity: number; value: number; account: string; avg: number }>();
    for (const l of o.lines) {
      if (l.product.type === 'DICH_VU') continue;
      const back = o.returns.flatMap((r) => r.lines).filter((x) => x.orderLineId === l.id).reduce((s, x) => s + x.quantity.toNumber(), 0);
      const got = l.receivedQuantity.toNumber() - back;
      if (got <= 0) continue;
      const prev = byProduct.get(l.productId) ?? { quantity: 0, value: 0, account: stockAccountOf(l.product), avg: avgCost.get(l.productId) ?? 0 };
      byProduct.set(l.productId, { ...prev, quantity: prev.quantity + got * l.ratioToBase.toNumber(), value: prev.value + got * l.unitPrice.toNumber() });
    }
    if (!byProduct.size) throw new BadRequestException(`Đơn ${o.code} chưa nhận hàng nhập kho nào (hoặc đã trả hết) — chưa có hàng để phân bổ chi phí.`);

    const shares = allocateCost(total, [...byProduct].map(([key, v]) => ({ key, quantity: v.quantity, value: v.value })), basis);
    const stock = await tx.stockLevel.groupBy({ by: ['productId'], where: { productId: { in: [...byProduct.keys()] } }, _sum: { quantity: true } });
    const onHand = new Map(stock.map((s) => [s.productId, Math.max(0, s._sum.quantity?.toNumber() ?? 0)]));
    return [...byProduct].map(([productId, v]) => {
      const amount = shares.get(productId) ?? 0;
      const { toStock, toCogs } = splitStockCogs(amount, v.quantity, onHand.get(productId) ?? 0);
      return { productId, account: v.account, amount, toStock, toCogs, stocked: Math.min(v.quantity, onHand.get(productId) ?? 0), avgAfter: avgAfterCost(v.avg, onHand.get(productId) ?? 0, toStock) };
    });
  }

  /** Bớt chi phí đã phân bổ khỏi giá bình quân; trả về phần đã theo hàng bán ra, theo tài khoản kho. */
  private async undoAllocations(tx: Prisma.TransactionClient, b: Row): Promise<Map<string, number>> {
    const moved = new Map<string, number>();
    const rows = b.allocations.filter((a) => a.toStock.toNumber() > 0);
    if (!rows.length) return moved;
    const ids = rows.map((a) => a.productId);
    const avg = await this.lockCosts(tx, ids);
    const [products, stock, received] = await Promise.all([
      tx.product.findMany({ where: { id: { in: ids } }, select: { id: true, type: true, stockAccount: true } }),
      tx.stockLevel.groupBy({ by: ['productId'], where: { productId: { in: ids } }, _sum: { quantity: true } }),
      b.purchaseOrderId ? tx.purchaseOrderLine.findMany({ where: { orderId: b.purchaseOrderId, productId: { in: ids } }, select: { productId: true, receivedQuantity: true, ratioToBase: true, returnLines: { where: { purchaseReturn: { isCancelled: false } }, select: { quantity: true } } } }) : [],
    ]);
    for (const a of rows) {
      const toStock = a.toStock.toNumber();
      const onHand = Math.max(0, stock.find((s) => s.productId === a.productId)?._sum.quantity?.toNumber() ?? 0);
      // Hoá đơn ghi trước khi lưu stockedQuantity: suy lại từ hàng đã nhận trừ hàng đã trả NCC, như lúc phân bổ.
      const got = received.filter((l) => l.productId === a.productId)
        .reduce((s, l) => s + (l.receivedQuantity.toNumber() - l.returnLines.reduce((r, x) => r + x.quantity.toNumber(), 0)) * l.ratioToBase.toNumber(), 0);
      const stocked = a.stockedQuantity?.toNumber() ?? (got * toStock) / a.amount.toNumber();
      const undo = undoStockCost(avg.get(a.productId) ?? 0, onHand, stocked, toStock);
      await tx.product.update({ where: { id: a.productId }, data: { avgCost: undo.avg } });
      if (!undo.fromCogs) continue;
      await tx.purchaseCostAllocation.update({ where: { id: a.id }, data: { undoneToCogs: undo.fromCogs } });
      const account = stockAccountOf(products.find((p) => p.id === a.productId)!);
      moved.set(account, (moved.get(account) ?? 0) + undo.fromCogs);
    }
    return moved;
  }

  /** Giá bình quân hiện tại của các mặt hàng, dòng Product được khoá đến hết giao dịch. */
  private async lockCosts(tx: Prisma.TransactionClient, ids: string[]): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const rows = await tx.$queryRaw<{ id: string; avgCost: Prisma.Decimal }[]>`
      SELECT "id", "avgCost" FROM "Product" WHERE "id" IN (${Prisma.join([...new Set(ids)])}) ORDER BY "id" FOR UPDATE`;
    return new Map(rows.map((r) => [r.id, Number(r.avgCost)]));
  }

  async cancel(id: string, reason: string | undefined, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PurchaseBill" WHERE "id" = ${id} FOR UPDATE`;
      const b = await tx.purchaseBill.findUnique({ where: { id }, include: INCLUDE });
      if (!b) throw new NotFoundException('Không tìm thấy hoá đơn mua hàng.');
      if (b.isCancelled) throw new BadRequestException(`${b.code} đã huỷ rồi.`);
      await assertOpenPeriod(tx, b.date, `Huỷ ${b.code}:`);
      const paid = [b.dutyVoucher, b.exciseVoucher, b.envVoucher, b.vatVoucher].flatMap((v) => v?.code ?? []);
      if (paid.length) throw new BadRequestException(`${b.code} đã nộp thuế bằng phiếu ${paid.join(', ')} — huỷ lần nộp đó trước.`);
      // Phiếu chi đã chọn tay đối trừ hoá đơn này thì phải huỷ phiếu chi trước, nếu không công nợ lệch.
      const used = await tx.cashAllocation.findFirst({ where: { ref: b.code, voucher: { isCancelled: false } }, select: { voucher: { select: { code: true } } } });
      if (used) throw new BadRequestException(`${b.code} đã được đối trừ bằng phiếu ${used.voucher.code} — huỷ phiếu đó trước.`);
      if (b.currency) await assertAfterRevaluation(tx, toDay(b.date)!, `Huỷ ${b.code}`);
      const reversed = await this.ledger.reverseEntriesFor(tx, 'PurchaseBill', b.id, { date: toDay(b.date)!, createdById: user.id, description: `Huỷ ${b.isImport ? 'tờ khai nhập khẩu' : 'hoá đơn mua hàng'} ${b.code}` });
      // Tháng của hoá đơn đã tính giá xuất kho cuối kỳ thì kết quả đó không còn đúng: bỏ đi, tháng hiện "cần tính lại".
      await tx.purchaseCostAllocation.updateMany({ where: { billId: b.id }, data: { costedValue: null } });
      // Chi phí mua hàng đã cộng vào giá bình quân thì trả lại phần của hàng còn tồn; phần của hàng đã bán thì giảm giá vốn.
      const moved = await this.undoAllocations(tx, b);
      if (reversed && moved.size) {
        // Bút toán đảo ở trên trả cả phần vào kho khỏi 155/156: ghi lại phần không còn trong kho sang 632.
        const total = [...moved.values()].reduce((s, v) => s + v, 0);
        await this.ledger.postEntry(tx, {
          date: toDay(b.date)!, source: 'REVERSAL', refType: 'PurchaseBill', refId: b.id, createdById: user.id, isReversal: true,
          description: `Huỷ hoá đơn mua hàng ${b.code}: giảm giá vốn phần hàng đã bán`,
          lines: [...[...moved].map(([accountCode, debit]) => ({ accountCode, debit })), { accountCode: '632', credit: total }],
        });
      }
      const out = await tx.purchaseBill.update({ where: { id }, data: { isCancelled: true, cancelReason: reason ?? null, cancelledAt: new Date() }, include: INCLUDE });
      await this.audit.log(tx, {
        action: 'purchase_bill.cancel', entityType: 'PurchaseBill', entityId: b.id, entityCode: b.code,
        summary: `${b.isImport ? `Huỷ tờ khai nhập khẩu ${b.code} (thuế ${vnd(b.total.toNumber())})` : `Huỷ hoá đơn mua hàng ${b.code} (${vnd(b.total.toNumber())} bỏ khỏi công nợ phải trả)`}${reason ? `: ${reason}` : ''}`,
        related: [b.supplier.code],
      });
      return billToApi(out);
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('purchase-bills')
export class PurchaseBillsController {
  constructor(private readonly bills: PurchaseBillsService) {}

  @RequirePermissions('purchase.view')
  @Get()
  list(@Query('from') from?: string, @Query('to') to?: string, @Query('supplierId') supplierId?: string) {
    return this.bills.list({
      from: from && DAY.test(from) ? from : undefined, to: to && DAY.test(to) ? to : undefined, supplierId: supplierId?.trim() || undefined,
    });
  }

  @RequirePermissions('purchase.view')
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.bills.findOne(id);
  }

  @RequirePermissions('purchase.create')
  @Post()
  create(@Body() dto: PurchaseBillDto, @CurrentUser() user: AuthUser) {
    return this.bills.create(dto, user);
  }

  @RequirePermissions('purchase.create')
  @Post('import')
  declareImport(@Body() dto: ImportDeclarationDto, @CurrentUser() user: AuthUser) {
    return this.bills.declareImport(dto, user);
  }

  @RequirePermissions('purchase.cancel')
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string, @Body() dto: CancelBillDto, @CurrentUser() user: AuthUser) {
    return this.bills.cancel(id, dto.reason, user);
  }
}
