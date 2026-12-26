import { BadRequestException, Body, Controller, Get, Injectable, Put, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsNumber, Matches, Max, Min, ValidateNested } from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { RequirePermissions } from '../../auth/permissions.decorator.js';
import { vnDay } from '../../common/text.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { budgetRows, overlapping, overspent } from './budget.rules.js';

export class BudgetLineDto {
  @Matches(/^\d{3,6}$/, { message: 'Số hiệu tài khoản là 3–6 chữ số.' }) accountCode!: string;
  /** Số tiền của 12 tháng. */
  @IsArray() @ArrayMinSize(12) @ArrayMaxSize(12) @IsNumber({}, { each: true }) @Min(0, { each: true, message: 'Dự toán không được âm' }) months!: number[];
}

export class BudgetDto {
  @IsInt() @Min(2000) @Max(2100) year!: number;
  @IsArray() @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => BudgetLineDto) lines!: BudgetLineDto[];
}

/** Ngân sách năm: dự toán từng tháng theo tài khoản doanh thu, chi phí, so với phát sinh trên sổ cái. */
@Injectable()
export class BudgetService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private async rows(year: number) {
    const [accounts, plans, moves] = await Promise.all([
      this.prisma.account.findMany({ where: { kind: { in: ['DOANH_THU', 'CHI_PHI'] } }, select: { code: true, name: true, kind: true, normalSide: true } }),
      this.prisma.budgetLine.findMany({ where: { year } }),
      this.prisma.$queryRaw<{ accountCode: string; month: number; debit: number; credit: number }[]>`
        SELECT l."accountCode", EXTRACT(MONTH FROM e."date")::int AS "month", SUM(l."debit")::float8 AS "debit", SUM(l."credit")::float8 AS "credit"
        FROM "JournalLine" l JOIN "JournalEntry" e ON e."id" = l."entryId" JOIN "Account" a ON a."code" = l."accountCode"
        WHERE e."date" >= make_date(${year}::int, 1, 1) AND e."date" < make_date(${year + 1}::int, 1, 1) AND e."source" <> 'CLOSING' AND a."kind" IN ('DOANH_THU', 'CHI_PHI')
        GROUP BY 1, 2`,
    ]);
    return budgetRows(accounts, plans.map((p) => ({ accountCode: p.accountCode, month: p.month, amount: p.amount.toNumber() })), moves);
  }

  async year(yearQ: string | undefined) {
    const year = Number(yearQ || vnDay().slice(0, 4));
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new BadRequestException('Năm không hợp lệ.');
    const rows = await this.rows(year), today = vnDay(), thisYear = Number(today.slice(0, 4));
    // Năm đang chạy so đến hết tháng này; năm đã qua so cả năm; năm chưa tới thì chưa có gì để so.
    const month = year < thisYear ? 12 : year > thisYear ? 0 : Number(today.slice(5, 7));
    return { year, month, rows, overspent: overspent(rows, month) };
  }

  /** Số khoản chi năm nay đã vượt dự toán luỹ kế, cho Thông báo. */
  async alert(): Promise<{ names: string[]; over: number }> {
    const { overspent: list } = await this.year(undefined);
    return { names: list.map((r) => r.name), over: list.reduce((s, r) => s + r.actual - r.plan, 0) };
  }

  /** Ghi lại toàn bộ dự toán của một năm: khoản không gửi lên là bỏ. */
  async save(dto: BudgetDto) {
    const codes = dto.lines.map((l) => l.accountCode);
    if (new Set(codes).size < codes.length) throw new BadRequestException('Mỗi tài khoản chỉ có một dòng dự toán.');
    const clash = overlapping(codes);
    if (clash) throw new BadRequestException(`${clash[1]} đã nằm trong ${clash[0]}: chỉ lập dự toán cho một trong hai.`);
    await this.prisma.$transaction(async (tx) => {
      const accounts = await tx.account.findMany({ where: { code: { in: codes }, kind: { in: ['DOANH_THU', 'CHI_PHI'] } }, select: { code: true } });
      const bad = codes.find((c) => !accounts.some((a) => a.code === c));
      if (bad) throw new BadRequestException(`Tài khoản ${bad} không phải tài khoản doanh thu, chi phí.`);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('budget'), ${dto.year}::int)`; // hai người lưu cùng lúc: người sau ghi đè trọn vẹn
      const before = await tx.budgetLine.aggregate({ where: { year: dto.year }, _sum: { amount: true } });
      await tx.budgetLine.deleteMany({ where: { year: dto.year } });
      const data = dto.lines.flatMap((l) => l.months.map((amount, i) => ({ year: dto.year, accountCode: l.accountCode, month: i + 1, amount: Math.round(amount) })));
      await tx.budgetLine.createMany({ data });
      await this.audit.log(tx, {
        action: 'budget.save', entityType: 'BudgetLine', entityId: String(dto.year),
        summary: `Lưu dự toán năm ${dto.year}: ${codes.length} khoản, tổng ${vnd(data.reduce((s, x) => s + x.amount, 0))} (trước đó ${vnd(before._sum.amount?.toNumber() ?? 0)})`,
      });
    });
    return this.year(String(dto.year));
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/budget')
export class BudgetController {
  constructor(private readonly svc: BudgetService) {}

  @RequirePermissions('accounting.view')
  @Get()
  year(@Query('year') year?: string) {
    return this.svc.year(year?.trim());
  }

  @RequirePermissions('accounting.manual')
  @Put()
  save(@Body() dto: BudgetDto) {
    return this.svc.save(dto);
  }
}
