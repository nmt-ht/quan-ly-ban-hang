import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpStatus, Injectable, Module, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEnum, IsIn, IsNumber, IsOptional, IsPositive, Matches, ValidateNested } from 'class-validator';
import { PartnerType, Prisma, VoucherKind } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequireAnyPermission, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { dmy, documentDay } from '../../common/period-lock.js';
import type { DebtCharge } from '../../common/debt-rows.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { AccountingModule } from '../accounting/accounting.module.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { CashVouchersModule, CashVouchersService } from '../cash/cash-vouchers.module.js';
import { orderFactsWithMoves } from '../sales/order-facts.js';
import { saleCharges } from '../sales/receivables.service.js';
import { PURCHASE_CHARGE_INCLUDE, purchaseCharges } from '../purchasing/payables.service.js';
import { assertAfterRevaluation, assertFxCovers, cancelDifferences, fxBalance } from './fx-book.js';
import { FxDoc, differenceEntry, issueValue, roundFx, settleDocs } from './fx.rules.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
type Side = 'KHACH_HANG' | 'NHA_CUNG_CAP';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MESSAGE = { message: 'Ngày phải có dạng YYYY-MM-DD' };
const CURRENCY = /^(?!VND)[A-Z]{3}$/;
const CURRENCY_MESSAGE = { message: 'Loại tiền là mã 3 chữ cái khác VND, VD USD' };
const n = (d: Prisma.Decimal | null | undefined) => d?.toNumber() ?? 0;
const fxText = (x: number, currency: string) => `${x.toLocaleString('vi-VN')} ${currency}`;

export class RateDto {
  @Matches(CURRENCY, CURRENCY_MESSAGE) currency!: string;
  @Matches(DAY, DAY_MESSAGE) date!: string;
  @IsNumber() @IsPositive({ message: 'Tỷ giá phải lớn hơn 0' }) rate!: number;
}
export class FxLineDto {
  @Text(30) ref!: string;
  @IsNumber() @IsPositive() fxAmount!: number;
}
export class FxVoucherDto {
  @IsEnum(VoucherKind) kind!: VoucherKind;
  @Matches(DAY, DAY_MESSAGE) date!: string;
  @Text(60) accountId!: string;
  @Text(100) category!: string;
  @OptionalText(60) partnerId?: string;
  @IsNumber() @IsPositive({ message: 'Số ngoại tệ phải lớn hơn 0' }) fxAmount!: number;
  /** Thu: tỷ giá thực tế. Chi: bỏ trống, phần mềm lấy tỷ giá ghi sổ bình quân của quỹ. */
  @IsOptional() @IsNumber() @IsPositive({ message: 'Tỷ giá phải lớn hơn 0' }) rate?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => FxLineDto) lines?: FxLineDto[];
  @OptionalText(500) description?: string;
}
export class RevaluationRateDto {
  @Matches(CURRENCY, CURRENCY_MESSAGE) currency!: string;
  @IsNumber() @IsPositive({ message: 'Tỷ giá phải lớn hơn 0' }) rate!: number;
}
export class RevaluationDto {
  @Matches(DAY, DAY_MESSAGE) date!: string;
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => RevaluationRateDto) rates!: RevaluationRateDto[];
}

interface OpenDoc extends FxDoc { side: Side; partnerId: string; partnerName: string; currency: string; date: string }

/**
 * Kế toán ngoại tệ (TT133). Sổ ghi bằng VND: quỹ ngoại tệ giữ thêm số nguyên tệ, đơn bán / đơn nhập / hoá đơn mua ngoại tệ giữ tỷ giá của chứng từ. Thu vào theo
 * tỷ giá thực tế, chi ra theo tỷ giá ghi sổ bình quân; chênh lệch với tỷ giá của khoản nợ vào 515 / 635. Cuối kỳ đánh giá lại tiền và công nợ
 * theo tỷ giá cuối kỳ, qua 413 rồi kết chuyển sang 515 / 635; từ đó khoản nợ mang tỷ giá mới.
 */
@Injectable()
export class FxService {
  constructor(
    private readonly prisma: PrismaService, private readonly sequences: SequenceService, private readonly audit: AuditService,
    private readonly ledger: LedgerService, private readonly vouchers: CashVouchersService,
  ) {}

  // ---------- tỷ giá ----------

  async saveRate(dto: RateDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      if (dto.date > vnDay()) throw new BadRequestException('Ngày tỷ giá sau hôm nay.');
      const key = { currency: dto.currency, date: fromDay(dto.date)! };
      await tx.exchangeRate.upsert({ where: { currency_date: key }, update: { rate: dto.rate, updatedByName: user.name }, create: { ...key, rate: dto.rate, updatedByName: user.name } });
      await this.audit.log(tx, { action: 'fx.rate', entityType: 'ExchangeRate', entityId: `${dto.currency}:${dto.date}`, entityCode: dto.currency, summary: `Tỷ giá ${dto.currency} ngày ${dmy(dto.date)}: ${dto.rate.toLocaleString('vi-VN')}` });
      return { ok: true };
    });
  }

  async removeRate(currency: string, date: string) {
    if (!DAY.test(date)) throw new BadRequestException('Ngày không hợp lệ.');
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.exchangeRate.deleteMany({ where: { currency, date: fromDay(date)! } });
      if (!count) throw new NotFoundException('Không tìm thấy tỷ giá.');
      await this.audit.log(tx, { action: 'fx.rate_delete', entityType: 'ExchangeRate', entityId: `${currency}:${date}`, entityCode: currency, summary: `Xoá tỷ giá ${currency} ngày ${dmy(date)}` });
      return { ok: true };
    });
  }

  // ---------- công nợ ngoại tệ ----------

  /** Đơn ngoại tệ còn nợ đến hết ngày `until`, theo tỷ giá đang ghi sổ (lần đánh giá lại gần nhất, chưa có thì tỷ giá của đơn). */
  private async openDocs(db: Db, until: string, side?: Side, partnerId?: string): Promise<OpenDoc[]> {
    const end = { lte: fromDay(until)! };
    const foreign = { currency: { not: null }, exchangeRate: { gt: 0 }, status: { not: 'HUY' as const } };
    const [sales, purchases, bills] = await Promise.all([
      side === 'NHA_CUNG_CAP' ? [] : db.salesOrder.findMany({ where: { ...foreign, ...(partnerId ? { customerId: partnerId } : {}) }, select: { id: true, code: true, currency: true, exchangeRate: true, customerId: true, customer: { select: { name: true, creditDays: true } } }, orderBy: { code: 'asc' } }),
      side === 'KHACH_HANG' ? [] : db.purchaseOrder.findMany({ where: { ...foreign, ...(partnerId ? { supplierId: partnerId } : {}) }, include: { ...PURCHASE_CHARGE_INCLUDE, supplier: { select: { name: true, creditDays: true } } }, orderBy: { code: 'asc' } }),
      side === 'KHACH_HANG' ? [] : db.purchaseBill.findMany({ where: { currency: { not: null }, exchangeRate: { gt: 0 }, isCancelled: false, date: end, ...(partnerId ? { supplierId: partnerId } : {}) }, include: { supplier: { select: { name: true } } }, orderBy: { code: 'asc' } }),
    ]);
    const codes = [...sales, ...purchases, ...bills].map((o) => o.code);
    if (!codes.length) return [];
    const [allocations, differences, revalued] = await Promise.all([
      db.cashAllocation.findMany({ where: { OR: [{ ref: { in: codes } }, { ref: { contains: '·' } }], voucher: { isCancelled: false, date: end } }, select: { ref: true, amount: true, voucher: { select: { kind: true, partnerType: true } } } }),
      db.fxDifference.findMany({ where: { ref: { in: codes }, isCancelled: false, date: end }, select: { ref: true, amount: true } }),
      db.fxDifference.findMany({ where: { ref: { in: codes }, isCancelled: false, voucherId: null, date: end }, orderBy: { date: 'asc' }, select: { ref: true, rate: true } }),
    ]);
    const facts = new Map((sales.length ? await orderFactsWithMoves(db, { ids: sales.map((o) => o.id) }) : []).map((o) => [o.id, o]));
    const base = (ref: string) => ref.split('·')[0];
    const doc = (o: { code: string; currency: string | null; exchangeRate: Prisma.Decimal | null }, s: Side, id: string, name: string, charges: Pick<DebtCharge, 'date' | 'amount'>[], less: { date: string; amount: number }[]): OpenDoc[] => {
      const got = charges.filter((c) => c.date <= until);
      const paid = allocations.filter((a) => base(a.ref) === o.code && a.voucher.kind === (s === 'KHACH_HANG' ? 'THU' : 'CHI')).reduce((x, a) => x + n(a.amount), 0);
      const vndOpen = Math.round(got.reduce((x, c) => x + c.amount, 0) - less.filter((l) => l.date <= until).reduce((x, l) => x + l.amount, 0) - paid + differences.filter((d) => d.ref === o.code).reduce((x, d) => x + n(d.amount), 0));
      const bookRate = n(revalued.filter((r) => r.ref === o.code).at(-1)?.rate ?? o.exchangeRate);
      const fxOpen = roundFx(vndOpen / bookRate, o.currency!);
      return got.length && vndOpen > 0 && fxOpen > 0 ? [{ side: s, partnerId: id, partnerName: name, ref: o.code, currency: o.currency!, date: got.at(-1)!.date, vndOpen, fxOpen, bookRate }] : [];
    };
    return [
      ...sales.flatMap((o) => {
        const f = facts.get(o.id)!;
        return doc(o, 'KHACH_HANG', o.customerId, o.customer.name, saleCharges(f, o.customer.creditDays), [...f.returns, ...f.allowances, ...f.paymentDiscounts]);
      }),
      ...purchases.flatMap((o) => doc(o, 'NHA_CUNG_CAP', o.supplierId, o.supplier.name, purchaseCharges(o, o.supplier.creditDays), o.returns.map((r) => ({ date: toDay(r.date)!, amount: n(r.amount) })))),
      ...bills.flatMap((b) => doc(b, 'NHA_CUNG_CAP', b.supplierId, b.supplier.name, [{ date: toDay(b.date)!, amount: n(b.total) }], [])),
    ];
  }

  documents(side: Side, partnerId: string, until: string) {
    if (!DAY.test(until)) throw new BadRequestException('Ngày không hợp lệ.');
    return this.openDocs(this.prisma, until, side, partnerId);
  }

  async overview() {
    const [accounts, rates, docs, differences, revaluations] = await Promise.all([
      this.prisma.cashAccount.findMany({ where: { currency: { not: null } }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.exchangeRate.findMany({ orderBy: [{ date: 'desc' }, { currency: 'asc' }], take: 200 }),
      this.openDocs(this.prisma, vnDay()),
      this.prisma.fxDifference.findMany({ where: { isCancelled: false }, orderBy: [{ date: 'desc' }, { code: 'desc' }], take: 300, include: { voucher: { select: { code: true } } } }),
      this.prisma.fxRevaluation.findMany({ orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 60 }),
    ]);
    const last = revaluations.find((r) => !r.reversedAt)?.id;
    return {
      accounts: await Promise.all(accounts.map(async (a) => {
        const b = await fxBalance(this.prisma, a);
        return { id: a.id, name: a.name, currency: a.currency!, isActive: a.isActive, fx: b.fx, vnd: b.vnd, bookRate: b.fx > 0 ? b.vnd / b.fx : 0 };
      })),
      rates: rates.map((r) => ({ currency: r.currency, date: toDay(r.date)!, rate: n(r.rate), updatedBy: r.updatedByName })),
      documents: docs,
      differences: differences.map((d) => ({ id: d.id, code: d.code, date: toDay(d.date)!, side: d.partnerType, ref: d.ref, currency: d.currency, fxAmount: n(d.fxAmount), bookRate: n(d.bookRate), rate: n(d.rate), amount: n(d.amount), voucherCode: d.voucher?.code })),
      revaluations: revaluations.map((r) => ({ id: r.id, date: toDay(r.date)!, rates: r.rates, gain: n(r.gain), createdBy: r.createdByName, isCancelled: !!r.reversedAt, canUndo: r.id === last })),
    };
  }

  // ---------- thu chi bằng ngoại tệ ----------

  async createVoucher(dto: FxVoucherDto, user: AuthUser) {
    await this.vouchers.assertManualCategory(dto.kind, dto.category);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CashAccount" WHERE "id" = ${dto.accountId} FOR UPDATE`;
      const account = await tx.cashAccount.findUnique({ where: { id: dto.accountId } });
      if (!account?.currency) throw new BadRequestException('Chọn quỹ ngoại tệ.');
      const currency = account.currency, fxAmount = roundFx(dto.fxAmount, currency);
      const category = await tx.cashCategory.findFirst({ where: { kind: dto.kind, name: dto.category, isActive: true } });
      if (!category) throw new BadRequestException(`Loại "${dto.category}" không có hoặc đã ngừng dùng.`);
      const lines = dto.lines ?? [];
      if (lines.length && (category.partnerType === 'KHAC' || !dto.partnerId)) throw new BadRequestException('Chọn đối tác của các đơn cần thanh toán.');

      let amount: number;
      if (dto.kind === 'THU') {
        if (!dto.rate) throw new BadRequestException('Nhập tỷ giá thực tế lúc thu.');
        amount = Math.round(fxAmount * dto.rate);
      } else {
        await assertFxCovers(tx, account, dto.date, fxAmount);
        amount = issueValue(fxAmount, await fxBalance(tx, account, dto.date));
      }
      if (amount <= 0) throw new BadRequestException('Số tiền quy đổi bằng 0, kiểm tra tỷ giá.');

      // Thu của khách và chi cho nhà cung cấp trừ nợ; phiếu hoàn tiền (chiều ngược lại) không chọn đơn được.
      const side = category.partnerType as Side;
      if (lines.length && (dto.kind === 'THU') !== (side === 'KHACH_HANG')) throw new BadRequestException('Phiếu hoàn tiền không chọn đơn để thanh toán.');
      const settles = !!dto.partnerId && (dto.kind === 'THU' ? side === 'KHACH_HANG' : side === 'NHA_CUNG_CAP');
      const open = settles ? await this.openDocs(tx, dto.date, side, dto.partnerId) : [];
      const picked = lines.map((l) => {
        const doc = open.find((d) => d.ref === l.ref);
        if (!doc) throw new BadRequestException(`${l.ref} không còn nợ ngoại tệ của đối tác này vào ngày ${dmy(dto.date)}.`);
        if (doc.currency !== currency) throw new BadRequestException(`${l.ref} nợ bằng ${doc.currency}, không trả bằng ${currency} được.`);
        const fx = roundFx(l.fxAmount, currency);
        if (fx > doc.fxOpen) throw new BadRequestException(`${l.ref} chỉ còn nợ ${fxText(doc.fxOpen, currency)}.`);
        return { doc, fxAmount: fx };
      });
      if (new Set(lines.map((l) => l.ref)).size !== lines.length) throw new BadRequestException('Một đơn chỉ chọn một lần.');
      if (roundFx(picked.reduce((s, l) => s + l.fxAmount, 0), currency) > fxAmount) throw new BadRequestException('Tổng thanh toán các đơn vượt số ngoại tệ của phiếu.');
      // Tiền chưa gắn đơn chỉ là trả trước khi không còn đơn nào nợ loại tiền này; nếu không, sổ công nợ trừ nợ mà đơn vẫn còn nguyên số ngoại tệ.
      const left = roundFx(fxAmount - picked.reduce((s, l) => s + l.fxAmount, 0), currency);
      const room = open.find((d) => d.currency === currency && roundFx(d.fxOpen - (picked.find((p) => p.doc.ref === d.ref)?.fxAmount ?? 0), currency) > 0);
      if (left > 0 && room) throw new BadRequestException(`Còn ${fxText(left, currency)} chưa gắn đơn trong khi ${room.ref} vẫn còn nợ. Gắn vào đơn còn nợ trước.`);

      const settled = settleDocs(amount, fxAmount, picked);
      const voucher = await this.vouchers.createIn(tx, {
        kind: dto.kind, date: dto.date, category: category.name, partnerType: category.partnerType as PartnerType, partnerId: dto.partnerId, accountId: account.id, amount,
        description: dto.description, allocations: settled.map((s) => ({ ref: s.ref, amount: s.paid })).filter((s) => s.amount > 0),
      }, user, { amount: fxAmount, rate: dto.kind === 'THU' ? dto.rate! : amount / fxAmount });
      for (const s of settled) {
        const doc = picked.find((p) => p.doc.ref === s.ref)!.doc as OpenDoc;
        await this.difference(tx, { ...doc, date: dto.date, fxAmount: s.fxAmount, rate: amount / fxAmount, amount: s.difference, voucherId: voucher.id }, user);
      }
      return { id: voucher.id, code: voucher.code, amount, difference: settled.reduce((x, s) => x + s.difference, 0) * (side === 'KHACH_HANG' ? 1 : -1) };
    });
  }

  /** Ghi một dòng chênh lệch (kể cả bằng 0, để biết đơn đã thanh toán hay đánh giá lại theo tỷ giá nào) và bút toán của nó. */
  private async difference(tx: Tx, x: OpenDocLike & { date: string; fxAmount: number; rate: number; amount: number; voucherId?: string; revaluationId?: string; undoes?: boolean }, user: AuthUser) {
    const row = await tx.fxDifference.create({
      data: {
        code: await this.sequences.nextCode('TG', tx), date: fromDay(x.date)!, partnerType: x.side, partnerId: x.partnerId, ref: x.ref, currency: x.currency, fxAmount: x.fxAmount,
        bookRate: x.bookRate, rate: x.rate, amount: x.amount, voucherId: x.voucherId ?? null, revaluationId: x.revaluationId ?? null,
      },
    });
    if (!x.amount || !(await this.ledger.isLedgerActive(tx, x.date))) return;
    // `undoes`: bớt một chênh lệch đã ghi, nên đảo đúng TK của nó (lãi trên 515, lỗ trên 635).
    const own = differenceEntry(x.side, x.undoes ? -x.amount : x.amount, !x.voucherId);
    const e = x.undoes ? { debit: own.credit, credit: own.debit, amount: own.amount } : own;
    const partner = { partnerType: x.side, ...(x.side === 'KHACH_HANG' ? { customerId: x.partnerId } : { supplierId: x.partnerId }) };
    const with131 = (code: string) => (code === '131' || code === '331' ? partner : {});
    await this.ledger.postEntry(tx, {
      date: x.date, source: 'FX', refType: 'FxDifference', refId: row.id, createdById: user.id,
      description: `${x.voucherId ? 'Chênh lệch tỷ giá khi thanh toán' : 'Đánh giá lại công nợ ngoại tệ'} ${x.ref}`,
      lines: [{ accountCode: e.debit, debit: e.amount, ...with131(e.debit) }, { accountCode: e.credit, credit: e.amount, ...with131(e.credit) }],
    });
  }

  // ---------- đánh giá lại cuối kỳ ----------

  private async compute(db: Db, date: string, rates: Map<string, number>) {
    const accounts = await db.cashAccount.findMany({ where: { currency: { not: null } }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
    const cash = [];
    for (const a of accounts) {
      const b = await fxBalance(db, a, date);
      if (b.fx || b.vnd) cash.push({ accountId: a.id, name: a.name, currency: a.currency!, fx: b.fx, before: b.vnd });
    }
    const docs = await this.openDocs(db, date);
    const missing = [...new Set([...cash, ...docs].map((x) => x.currency))].filter((c) => !rates.get(c)).sort();
    const value = (fx: number, currency: string) => Math.round(fx * (rates.get(currency) ?? 0));
    const money = cash.map((c) => ({ ...c, after: value(c.fx, c.currency), difference: value(c.fx, c.currency) - c.before }));
    const debts = docs.map((d) => ({ ...d, after: value(d.fxOpen, d.currency), difference: value(d.fxOpen, d.currency) - d.vndOpen }));
    const gain = money.reduce((s, c) => s + c.difference, 0) + debts.reduce((s, d) => s + d.difference * (d.side === 'KHACH_HANG' ? 1 : -1), 0);
    return { missing, cash: money, debts, gain };
  }

  async preview(date: string, rates: string) {
    if (!DAY.test(date)) throw new BadRequestException('Chọn ngày đánh giá lại.');
    const given = new Map(rates.split(',').filter(Boolean).map((r) => { const [c, v] = r.split(':'); return [c, Number(v)] as const; }).filter(([, v]) => v > 0));
    // Tỷ giá chưa nhập thì lấy tỷ giá đã lưu gần nhất đến ngày đó.
    const saved = await this.prisma.exchangeRate.findMany({ where: { date: { lte: fromDay(date)! } }, orderBy: { date: 'asc' } });
    const used = new Map([...saved.map((r) => [r.currency, n(r.rate)] as const), ...given]);
    const r = await this.compute(this.prisma, date, used);
    const currencies = [...new Set([...r.cash, ...r.debts].map((x) => x.currency))].sort();
    return { date, rates: currencies.map((currency) => ({ currency, rate: used.get(currency) ?? 0 })), ...r };
  }

  async revalue(dto: RevaluationDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CompanyInfo" WHERE "id" = 1 FOR UPDATE`;
      const day = await documentDay(tx, dto.date, 'Đánh giá lại ngoại tệ');
      await this.assertNotClosed(tx, day);
      await assertAfterRevaluation(tx, day, 'Đánh giá lại ngoại tệ');
      const rates = new Map(dto.rates.map((r) => [r.currency, r.rate]));
      const r = await this.compute(tx, day, rates);
      if (r.missing.length) throw new BadRequestException(`Nhập tỷ giá cuối kỳ của ${r.missing.join(', ')}.`);
      if (!r.cash.length && !r.debts.length) throw new BadRequestException('Đến ngày này không có số dư ngoại tệ nào để đánh giá lại.');
      const run = await tx.fxRevaluation.create({ data: { date: fromDay(day)!, rates: dto.rates.map(({ currency, rate }) => ({ currency, rate })), gain: r.gain, createdById: user.id, createdByName: user.name } });
      const description = `Đánh giá lại ngoại tệ ngày ${dmy(day)}`;
      for (const c of r.cash.filter((x) => x.difference)) {
        const category = await this.vouchers.systemCategory(tx, c.difference > 0 ? 'fxGain' : 'fxLoss');
        await this.vouchers.createIn(tx, { kind: c.difference > 0 ? 'THU' : 'CHI', date: day, category, partnerType: 'KHAC', accountId: c.accountId, amount: Math.abs(c.difference), description }, user,
          { amount: 0, rate: rates.get(c.currency)!, revaluationId: run.id });
      }
      for (const d of r.debts) await this.difference(tx, { ...d, date: day, fxAmount: d.fxOpen, rate: rates.get(d.currency)!, amount: d.difference, revaluationId: run.id }, user);
      await this.repriceLater(tx, day, r.debts, rates, run.id, user);
      if (r.gain && (await this.ledger.isLedgerActive(tx, day))) {
        await this.ledger.postEntry(tx, {
          date: day, source: 'FX', refType: 'FxRevaluation', refId: run.id, createdById: user.id, description: `Kết chuyển chênh lệch tỷ giá đánh giá lại ngày ${dmy(day)}`,
          lines: r.gain > 0 ? [{ accountCode: '413', debit: r.gain }, { accountCode: '515', credit: r.gain }] : [{ accountCode: '635', debit: -r.gain }, { accountCode: '413', credit: -r.gain }],
        });
      }
      await this.audit.log(tx, {
        action: 'fx.revalue', entityType: 'FxRevaluation', entityId: run.id, entityCode: day,
        summary: `Đánh giá lại ngoại tệ ngày ${dmy(day)} (${dto.rates.map((x) => `${x.currency} ${x.rate.toLocaleString('vi-VN')}`).join(', ')}): ${r.gain >= 0 ? 'lãi' : 'lỗ'} ${vnd(Math.abs(r.gain))}`,
      });
      return { id: run.id, gain: r.gain };
    }, { timeout: 60_000 });
  }

  /** Đơn đã thu, trả tiền SAU ngày đánh giá lại: chênh lệch lúc đó tính theo tỷ giá cũ, bớt đi phần vừa ghi ở kỳ trước để đơn không còn số lẻ. */
  private async repriceLater(tx: Tx, day: string, debts: (OpenDoc & { difference: number })[], rates: Map<string, number>, revaluationId: string, user: AuthUser) {
    for (const d of debts.filter((x) => x.difference)) {
      const later = await tx.fxDifference.findMany({ where: { ref: d.ref, isCancelled: false, voucherId: { not: null }, date: { gt: fromDay(day)! } }, orderBy: [{ date: 'asc' }, { code: 'asc' }] });
      let leftFx = d.fxOpen, left = d.difference;
      for (const x of later) {
        const fx = n(x.fxAmount);
        if (leftFx <= 0) break;
        const part = fx >= leftFx ? left : Math.round((left * fx) / leftFx);
        leftFx = roundFx(leftFx - fx, d.currency); left -= part;
        if (part) await this.difference(tx, { ...d, date: toDay(x.date)!, fxAmount: 0, bookRate: rates.get(d.currency)!, rate: n(x.rate), amount: -part, voucherId: x.voucherId!, revaluationId, undoes: Math.sign(n(x.amount)) === Math.sign(part) && Math.abs(n(x.amount)) >= Math.abs(part) }, user);
      }
    }
  }

  private async assertNotClosed(tx: Tx, day: string) {
    const closing = await tx.periodClosing.findFirst({ where: { reversedAt: null, date: { gte: fromDay(day)! } }, select: { date: true } });
    if (closing) throw new BadRequestException(`Đã kết chuyển lãi lỗ đến ngày ${dmy(toDay(closing.date)!)}. Huỷ kết chuyển trước.`);
  }

  async undo(id: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CompanyInfo" WHERE "id" = 1 FOR UPDATE`;
      const run = await tx.fxRevaluation.findUnique({ where: { id }, include: { vouchers: { where: { isCancelled: false } }, differences: { where: { isCancelled: false }, select: { ref: true } } } });
      if (!run) throw new NotFoundException('Không tìm thấy lần đánh giá lại.');
      if (run.reversedAt) throw new BadRequestException('Lần đánh giá lại này đã huỷ.');
      const day = await documentDay(tx, toDay(run.date)!, 'Huỷ đánh giá lại ngoại tệ');
      await this.assertNotClosed(tx, day);
      const later = await tx.fxRevaluation.findFirst({ where: { reversedAt: null, date: { gt: run.date } }, select: { date: true } });
      if (later) throw new BadRequestException(`Huỷ lần đánh giá lại ngày ${dmy(toDay(later.date)!)} trước.`);
      // Đã thu, trả theo tỷ giá mới thì chênh lệch của phiếu đó dựa vào lần đánh giá lại này.
      const used = await tx.fxDifference.findFirst({
        where: { isCancelled: false, voucherId: { not: null }, revaluationId: null, date: { gt: run.date }, createdAt: { gt: run.createdAt }, ref: { in: run.differences.map((d) => d.ref) } }, include: { voucher: { select: { code: true } } },
      });
      if (used) throw new BadRequestException(`${used.voucher?.code} đã thanh toán ${used.ref} theo tỷ giá đánh giá lại. Huỷ phiếu đó trước.`);
      const description = `Huỷ đánh giá lại ngoại tệ ngày ${dmy(day)}`;
      await tx.fxRevaluation.update({ where: { id }, data: { reversedAt: new Date(), reversedByName: user.name } });
      for (const v of run.vouchers) await this.vouchers.cancelIn(tx, v.id, description, user);
      await cancelDifferences(tx, this.ledger, { revaluationId: id }, user.id, description);
      await this.ledger.reverseEntriesFor(tx, 'FxRevaluation', id, { date: day, createdById: user.id, description });
      await this.audit.log(tx, { action: 'fx.revalue_undo', entityType: 'FxRevaluation', entityId: id, entityCode: day, summary: description });
      return { ok: true };
    }, { timeout: 60_000 });
  }
}
type OpenDocLike = Pick<OpenDoc, 'side' | 'partnerId' | 'ref' | 'currency' | 'bookRate'>;

class DocumentsQuery {
  @IsIn(['KHACH_HANG', 'NHA_CUNG_CAP']) side!: Side;
  @Text(60) partnerId!: string;
  @Matches(DAY, DAY_MESSAGE) date!: string;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/fx')
export class FxController {
  constructor(private readonly svc: FxService) {}

  @RequirePermissions('accounting.view')
  @Get()
  overview() {
    return this.svc.overview();
  }

  @RequireAnyPermission('accounting.view', 'voucher.create_receipt', 'voucher.create_payment')
  @Get('documents')
  documents(@Query() q: DocumentsQuery) {
    return this.svc.documents(q.side, q.partnerId, q.date);
  }

  @RequirePermissions('accounting.manual')
  @Post('rates')
  saveRate(@Body() dto: RateDto, @CurrentUser() user: AuthUser) {
    return this.svc.saveRate(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Delete('rates/:currency/:date')
  removeRate(@Param('currency') currency: string, @Param('date') date: string) {
    return this.svc.removeRate(currency, date);
  }

  @RequireAnyPermission('voucher.create_receipt', 'voucher.create_payment')
  @Post('vouchers')
  createVoucher(@Body() dto: FxVoucherDto, @CurrentUser() user: AuthUser) {
    const need = dto.kind === 'THU' ? 'voucher.create_receipt' : 'voucher.create_payment';
    if (!user.permissions.includes(need)) throw new ForbiddenException(`Chức vụ của bạn chưa có quyền: ${need}`);
    return this.svc.createVoucher(dto, user);
  }

  @RequirePermissions('accounting.view')
  @Get('revaluation-preview')
  preview(@Query('date') date = '', @Query('rates') rates = '') {
    return this.svc.preview(date, rates);
  }

  @RequirePermissions('accounting.manual')
  @Post('revaluations')
  revalue(@Body() dto: RevaluationDto, @CurrentUser() user: AuthUser) {
    return this.svc.revalue(dto, user);
  }

  @RequirePermissions('accounting.manual')
  @Post('revaluations/:id/undo')
  @HttpCode(HttpStatus.OK)
  undo(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.undo(id, user);
  }
}

@Module({ imports: [CashVouchersModule, AccountingModule], controllers: [FxController], providers: [FxService] })
export class FxModule {}
