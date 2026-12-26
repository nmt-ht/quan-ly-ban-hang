import {
  Body, ConflictException, Controller, Delete, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, Patch, Post, UseGuards,
} from '@nestjs/common';
import { AccountKind, NormalSide, Prisma } from '@prisma/client';
import { IsBoolean, IsIn, IsOptional, Matches } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { RequirePermissions } from '../../auth/permissions.decorator.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { Text } from '../../common/dto.js';
import { AuditService } from '../../audit/audit.service.js';
import { diff } from '../../audit/audit.diff.js';
import { fromDay } from '../../common/text.js';

const KINDS: AccountKind[] = ['TAI_SAN', 'NO_PHAI_TRA', 'VON_CSH', 'DOANH_THU', 'CHI_PHI', 'KQKD'];
const SIDES: NormalSide[] = ['NO', 'CO'];
/** TK chuẩn mà phần mềm tự ghi sổ (bán hàng, mua hàng, kho, lương, thuế, kết chuyển): không cho ngừng dùng. */
const AUTO_POSTED = new Set([
  '111', '112', '113', '131', '133', '1381', '141', '152', '153', '154', '155', '156', '211', '214', '2411', '2412', '2413', '242', '331', '3331', '33312', '3332', '3333', '3334', '3335', '33381', '334', '335', '341',
  '3381', '3382', '3383', '3384', '3385', '3387', '413', '421', '511', '5211', '5213', '632', '635', '642', '711', '811', '821', '911',
]);
const ACCOUNT_FIELDS = { name: 'Tên', kind: 'Loại', normalSide: 'Dư thường', parentCode: 'TK cha', isDetail: 'Chi tiết' };

export class CreateAccountDto {
  @Matches(/^\d{3,6}$/, { message: 'Số hiệu tài khoản là 3–6 chữ số.' }) code!: string;
  @Text(200) name!: string;
  @IsIn(KINDS) kind!: AccountKind;
  @IsIn(SIDES) normalSide!: NormalSide;
  @IsOptional() @Matches(/^\d{3,6}$/, { message: 'TK cha là 3–6 chữ số.' }) parentCode?: string | null;
  @IsBoolean() isDetail!: boolean;
}

export class UpdateAccountDto {
  @Text(200) name!: string;
  @IsOptional() @IsIn(KINDS) kind?: AccountKind;
  @IsOptional() @IsIn(SIDES) normalSide?: NormalSide;
  /** Bỏ trống = giữ nguyên TK cha; null = gỡ TK cha. */
  @IsOptional() @Matches(/^\d{3,6}$/) parentCode?: string | null;
  @IsOptional() @IsBoolean() isDetail?: boolean;
}

export class AccountActiveDto {
  @IsBoolean() isActive!: boolean;
}

/** Hệ thống tài khoản: thêm / sửa / ngừng dùng / xoá. TK chuẩn (isSystem) chỉ đổi được tên; cấu trúc và việc xoá chỉ áp dụng cho TK người dùng tự thêm. */
@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Số chỗ đang dùng số hiệu TK làm TK mặc định (không có khoá ngoại nên phải đếm tay). */
  private async defaultRefs(db: Prisma.TransactionClient, code: string): Promise<number> {
    const counts = await Promise.all([
      db.purchaseBillLine.count({ where: { accountCode: code } }),
      db.cashCategory.count({ where: { defaultAccountCode: code } }),
      db.fixedAsset.count({ where: { expenseAccount: code } }),
      db.prepaidItem.count({ where: { OR: [{ expenseAccount: code }, { fundingAccount: code }] } }),
      db.productionCost.count({ where: { creditAccount: code } }),
      db.advanceSettlementLine.count({ where: { accountCode: code } }),
      db.deferredRevenue.count({ where: { revenueAccount: code } }),
      db.budgetLine.count({ where: { accountCode: code } }),
    ]);
    return counts.reduce((s, n) => s + n, 0);
  }

  /** Nơi còn dùng số hiệu TK cho các lần ghi sổ SẮP TỚI (khác defaultRefs: chứng từ đã ghi xong không tính). */
  private async upcomingUses(code: string): Promise<string[]> {
    const [categories, assets, prepaid, deferred] = await Promise.all([
      this.prisma.cashCategory.findMany({ where: { defaultAccountCode: code, isActive: true }, select: { name: true } }),
      this.prisma.fixedAsset.findMany({ where: { expenseAccount: code, status: 'DANG_DUNG' }, select: { code: true } }),
      this.prisma.prepaidItem.findMany({ where: { expenseAccount: code, status: 'DANG_PHAN_BO' }, select: { code: true } }),
      this.prisma.deferredRevenue.findMany({ where: { revenueAccount: code, status: 'DANG_PHAN_BO', isCancelled: false }, select: { code: true } }),
    ]);
    const list = (label: string, xs: string[]) => (xs.length ? [`${label} ${xs.slice(0, 3).join(', ')}${xs.length > 3 ? ` và ${xs.length - 3} mục khác` : ''}`] : []);
    return [
      ...list('khoản mục thu chi', categories.map((c) => c.name)), ...list('tài sản cố định', assets.map((a) => a.code)), ...list('công cụ dụng cụ', prepaid.map((p) => p.code)),
      ...list('doanh thu nhận trước', deferred.map((d) => d.code)),
    ];
  }

  private async requireParent(parentCode: string, selfCode?: string): Promise<void> {
    if (parentCode === selfCode) throw new ConflictException('Tài khoản không thể là tài khoản cha của chính nó.');
    const parent = await this.prisma.account.findUnique({ where: { code: parentCode }, select: { isDetail: true } });
    if (!parent) throw new ConflictException(`Không có tài khoản cha ${parentCode}.`);
    if (parent.isDetail) throw new ConflictException(`TK ${parentCode} là tài khoản chi tiết — không thể làm tài khoản cha. Chọn một tài khoản tổng hợp.`);
    // Tối đa 20 bước để không treo nếu dữ liệu cũ đã có vòng lặp.
    for (let up = parentCode, hops = 0; selfCode && up && hops < 20; hops++) {
      const row = await this.prisma.account.findUnique({ where: { code: up }, select: { parentCode: true } });
      up = row?.parentCode ?? '';
      if (up === selfCode) throw new ConflictException('Tài khoản cha này nằm dưới tài khoản đang sửa — sẽ tạo vòng lặp.');
    }
  }

  async create(dto: CreateAccountDto) {
    const exists = await this.prisma.account.findUnique({ where: { code: dto.code }, select: { code: true } });
    if (exists) throw new ConflictException(`Đã có tài khoản ${dto.code}.`);
    if (dto.parentCode) await this.requireParent(dto.parentCode);
    const data = {
      code: dto.code, name: dto.name, kind: dto.kind, normalSide: dto.normalSide,
      parentCode: dto.parentCode ?? null, isDetail: dto.isDetail, isSystem: false,
    };
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.account.create({ data });
      await this.audit.log(tx, { action: 'account.create', entityType: 'Account', entityId: a.code, entityCode: a.code, summary: `Tạo tài khoản ${a.code} — ${a.name}` });
      return a;
    });
  }

  async update(code: string, dto: UpdateAccountDto) {
    const before = await this.prisma.account.findUnique({ where: { code } });
    if (!before) throw new NotFoundException('Không tìm thấy tài khoản.');
    // TK chuẩn: chỉ đổi tên. TK tự thêm: đổi được cả cấu trúc.
    const data = before.isSystem
      ? { name: dto.name }
      : {
          name: dto.name,
          kind: dto.kind ?? before.kind,
          normalSide: dto.normalSide ?? before.normalSide,
          parentCode: dto.parentCode === undefined ? before.parentCode : dto.parentCode,
          isDetail: dto.isDetail ?? before.isDetail,
        };
    if (!before.isSystem) {
      const d = data as { kind: AccountKind; normalSide: NormalSide; parentCode: string | null; isDetail: boolean };
      const [lines, opening, children, refs] = await Promise.all([
        this.prisma.journalLine.count({ where: { accountCode: code } }),
        this.prisma.openingBalance.count({ where: { accountCode: code } }),
        this.prisma.account.count({ where: { parentCode: code } }),
        this.defaultRefs(this.prisma, code),
      ]);
      if ((lines || opening || refs) && (d.kind !== before.kind || d.normalSide !== before.normalSide || d.isDetail !== before.isDetail)) {
        throw new ConflictException('Tài khoản đã có phát sinh, số dư đầu kỳ hoặc đang là TK mặc định của chứng từ — chỉ đổi được tên và TK cha, không đổi loại / dư thường / cấp tài khoản.');
      }
      if (d.isDetail && children) throw new ConflictException('Tài khoản còn tài khoản con — phải là tài khoản tổng hợp.');
      if (d.parentCode) await this.requireParent(d.parentCode, code);
    }
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.account.update({ where: { code }, data });
      await this.audit.log(tx, {
        action: 'account.update', entityType: 'Account', entityId: code, entityCode: code,
        summary: `Sửa tài khoản ${code} — ${a.name}`, changes: diff(before, data, ACCOUNT_FIELDS),
      });
      return a;
    });
  }

  /** Số dư hiện tại (Nợ − Có): số dư đầu kỳ của năm gần nhất đã nhập + phát sinh từ đầu năm đó. */
  private async balance(code: string): Promise<number> {
    const open = await this.prisma.openingBalance.findFirst({ where: { accountCode: code }, orderBy: { period: 'desc' } });
    const since = open ? fromDay(`${open.period}-01-01`)! : undefined;
    const moves = await this.prisma.journalLine.aggregate({
      where: { accountCode: code, ...(since ? { entry: { date: { gte: since } } } : {}) },
      _sum: { debit: true, credit: true },
    });
    const n = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : 0);
    return Math.round((open ? n(open.debit) - n(open.credit) : 0) + n(moves._sum.debit) - n(moves._sum.credit));
  }

  async setActive(code: string, isActive: boolean) {
    const before = await this.prisma.account.findUnique({ where: { code }, select: { code: true, name: true, isSystem: true } });
    if (!before) throw new NotFoundException('Không tìm thấy tài khoản.');
    if (!isActive) {
      if (before.isSystem && AUTO_POSTED.has(code)) {
        throw new ConflictException(`TK ${code} được phần mềm tự ghi sổ (bán hàng, mua hàng, lương, thuế, kết chuyển) — không ngừng dùng được.`);
      }
      const uses = await this.upcomingUses(code);
      if (uses.length) throw new ConflictException(`TK ${code} đang dùng cho ${uses.join('; ')}. Đổi các mục đó sang tài khoản khác trước khi ngừng dùng.`);
      if ((await this.balance(code)) !== 0) throw new ConflictException(`TK ${code} còn số dư — đưa số dư về 0 trước khi ngừng dùng.`);
    }
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.account.update({ where: { code }, data: { isActive } });
      await this.audit.log(tx, {
        action: isActive ? 'account.activate' : 'account.deactivate', entityType: 'Account', entityId: code, entityCode: code,
        summary: `${isActive ? 'Dùng lại' : 'Ngừng dùng'} tài khoản ${code} — ${a.name}`,
      });
      return a;
    });
  }

  /** Chỉ xoá được TK tự thêm, chưa phát sinh: không bút toán, không số dư đầu kỳ, không TK con. TK đang dùng thì Ngừng dùng. */
  async remove(code: string): Promise<void> {
    const acc = await this.prisma.account.findUnique({ where: { code }, select: { code: true, name: true, isSystem: true } });
    if (!acc) throw new NotFoundException('Không tìm thấy tài khoản.');
    if (acc.isSystem) throw new ConflictException('Tài khoản chuẩn (theo TT133) không xoá được — chọn Ngừng dùng nếu không dùng.');
    await this.prisma.$transaction(async (tx) => {
      const [lines, opening, children, refs] = await Promise.all([
        tx.journalLine.count({ where: { accountCode: code } }),
        tx.openingBalance.count({ where: { accountCode: code } }),
        tx.account.count({ where: { parentCode: code } }),
        this.defaultRefs(tx, code),
      ]);
      if (lines) throw new ConflictException('Tài khoản đã có phát sinh bút toán — chọn Ngừng dùng thay vì xoá.');
      if (opening) throw new ConflictException('Tài khoản đã có số dư đầu kỳ — xoá số dư trước, hoặc chọn Ngừng dùng.');
      if (children) throw new ConflictException('Tài khoản còn tài khoản con — xoá tài khoản con trước.');
      if (refs) throw new ConflictException('Tài khoản đang được dùng làm TK mặc định (hoá đơn mua, loại thu chi, tài sản cố định, chi phí chờ phân bổ hoặc chi phí sản xuất) — chọn Ngừng dùng thay vì xoá.');
      await tx.account.delete({ where: { code } });
      await this.audit.log(tx, { action: 'account.delete', entityType: 'Account', entityId: code, entityCode: code, summary: `Xoá tài khoản ${code} — ${acc.name} (chưa phát sinh)` });
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @RequirePermissions('accounting.manage_account')
  @Post()
  create(@Body() dto: CreateAccountDto) {
    return this.accounts.create(dto);
  }

  @RequirePermissions('accounting.manage_account')
  @Patch(':code')
  update(@Param('code') code: string, @Body() dto: UpdateAccountDto) {
    return this.accounts.update(code, dto);
  }

  @RequirePermissions('accounting.manage_account')
  @Patch(':code/active')
  setActive(@Param('code') code: string, @Body() dto: AccountActiveDto) {
    return this.accounts.setActive(code, dto.isActive);
  }

  @RequirePermissions('accounting.manage_account')
  @Delete(':code')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('code') code: string) {
    return this.accounts.remove(code);
  }
}
