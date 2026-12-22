// Số dư đầu kỳ của 131 / 331 theo từng khách hàng, nhà cung cấp. Lưu xong thì số dư đầu kỳ của TK là tổng các đối tượng.
import { BadRequestException, Body, Controller, Get, Injectable, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsNumber, Matches, Max, Min, ValidateNested } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { RequirePermissions } from '../../auth/permissions.decorator.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { Text } from '../../common/dto.js';
import { PARTNER_ACCOUNTS } from './books.js';

const YEAR = /^\d{4}$/;

class PartnerOpeningRowDto {
  @Text(60) partnerId!: string;
  @IsNumber() @Min(0) @Max(1e15) debit = 0;
  @IsNumber() @Min(0) @Max(1e15) credit = 0;
}

export class PartnerOpeningsDto {
  @Matches(YEAR, { message: 'Kỳ phải là năm, ví dụ 2026' }) period!: string;
  @IsArray() @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => PartnerOpeningRowDto) rows!: PartnerOpeningRowDto[];
}

@Injectable()
export class PartnerOpeningsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private names(code: string, ids: string[]) {
    const args = { where: { id: { in: ids } }, select: { id: true, code: true, name: true } } as const;
    return code === '131' ? this.prisma.customer.findMany(args) : this.prisma.supplier.findMany(args);
  }

  async list(code: string, period: string) {
    if (!PARTNER_ACCOUNTS.includes(code)) throw new BadRequestException('Chỉ TK 131 và 331 có số dư theo đối tượng.');
    if (!YEAR.test(period)) throw new BadRequestException('Kỳ phải là năm, ví dụ 2026');
    const [rows, account, carried] = await Promise.all([
      this.prisma.partnerOpeningBalance.findMany({ where: { accountCode: code, period } }),
      this.prisma.openingBalance.findUnique({ where: { accountCode_period: { accountCode: code, period } } }),
      this.prisma.fiscalYearClose.findUnique({ where: { year: Number(period) - 1 }, select: { year: true } }),
    ]);
    const who = new Map((await this.names(code, rows.map((r) => r.partnerId))).map((p) => [p.id, p]));
    return {
      code, period, locked: !!carried,
      account: { debit: account?.debit.toNumber() ?? 0, credit: account?.credit.toNumber() ?? 0 },
      rows: rows.map((r) => ({ partnerId: r.partnerId, code: who.get(r.partnerId)?.code ?? '', name: who.get(r.partnerId)?.name ?? '—', debit: r.debit.toNumber(), credit: r.credit.toNumber() }))
        .sort((a, b) => a.code.localeCompare(b.code)),
    };
  }

  async save(code: string, dto: PartnerOpeningsDto) {
    if (!PARTNER_ACCOUNTS.includes(code)) throw new BadRequestException('Chỉ TK 131 và 331 có số dư theo đối tượng.');
    const rows = dto.rows.map((r) => ({ partnerId: r.partnerId, debit: Math.round(r.debit), credit: Math.round(r.credit) })).filter((r) => r.debit || r.credit);
    const ids = rows.map((r) => r.partnerId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Một đối tượng xuất hiện hai dòng — gộp lại một dòng.');
    const who = await this.names(code, ids);
    if (who.length !== ids.length) throw new BadRequestException(code === '131' ? 'Có khách hàng không tồn tại.' : 'Có nhà cung cấp không tồn tại.');
    const both = rows.find((r) => r.debit && r.credit);
    if (both) throw new BadRequestException(`${who.find((p) => p.id === both.partnerId)!.name}: chỉ nhập một bên, dư Nợ hoặc dư Có.`);
    const debit = rows.reduce((s, r) => s + r.debit, 0), credit = rows.reduce((s, r) => s + r.credit, 0);
    await this.prisma.$transaction(async (tx) => {
      const before = Number(dto.period) - 1;
      if (await tx.fiscalYearClose.findUnique({ where: { year: before } })) {
        throw new BadRequestException(`Số dư đầu năm ${dto.period} lấy từ cuối năm ${before} đã đóng sổ. Mở lại năm ${before} nếu cần sửa.`);
      }
      await tx.partnerOpeningBalance.deleteMany({ where: { accountCode: code, period: dto.period } });
      await tx.partnerOpeningBalance.createMany({ data: rows.map((r) => ({ ...r, accountCode: code, period: dto.period })) });
      await tx.openingBalance.upsert({
        where: { accountCode_period: { accountCode: code, period: dto.period } }, update: { debit, credit }, create: { accountCode: code, period: dto.period, debit, credit },
      });
      await this.audit.log(tx, {
        action: 'accounting.opening', entityType: 'OpeningBalance', entityId: dto.period,
        summary: `Cập nhật số dư đầu kỳ ${dto.period} của TK ${code} theo ${rows.length} ${code === '131' ? 'khách hàng' : 'nhà cung cấp'}: dư Nợ ${vnd(debit)}, dư Có ${vnd(credit)}`,
      });
    });
    return this.list(code, dto.period);
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/partner-openings')
export class PartnerOpeningsController {
  constructor(private readonly svc: PartnerOpeningsService) {}

  @RequirePermissions('accounting.view')
  @Get(':code')
  list(@Param('code') code: string, @Query('period') period?: string) {
    return this.svc.list(code, period?.trim() || String(new Date().getFullYear()));
  }

  @RequirePermissions('accounting.opening')
  @Post(':code')
  save(@Param('code') code: string, @Body() dto: PartnerOpeningsDto) {
    return this.svc.save(code, dto);
  }
}
