import { BadRequestException, Body, Controller, Delete, Get, Injectable, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsNumber, IsOptional, IsPositive, Matches, Max, Min, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay } from '../../common/text.js';
import { documentDay } from '../../common/period-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { PERIOD } from './payroll.js';
import { MARKS, daysIn, defaultMarks } from './timesheet.rules.js';

type Tx = Prisma.TransactionClient;

/** Tháng đã chốt bảng lương thì công và lương khoán của tháng đó đứng yên. */
export async function assertPayrollOpen(tx: Tx, period: string): Promise<void> {
  if (await tx.payrollRun.findUnique({ where: { period }, select: { id: true } })) throw new BadRequestException(`Kỳ ${period} đã chốt bảng lương: huỷ bảng lương trước khi sửa công, lương khoán.`);
}

export class TimesheetLineDto {
  @Text(60) employeeId!: string;
  @IsArray() @ArrayMaxSize(31) marks!: string[];
  @IsOptional() @IsNumber() @Min(0) @Max(744) otWeekday?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(744) otWeekend?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(744) otHoliday?: number;
}

export class TimesheetDto {
  @IsNumber() @IsPositive({ message: 'Ngày công chuẩn phải lớn hơn 0' }) @Max(31) standardDays!: number;
  @IsArray() @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => TimesheetLineDto) lines!: TimesheetLineDto[];
}

export class PieceworkDto {
  @Text(60) employeeId!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Ngày phải có dạng YYYY-MM-DD' }) date!: string;
  @Text(200) description!: string;
  @IsNumber() @IsPositive({ message: 'Số lượng phải lớn hơn 0' }) quantity!: number;
  @IsNumber() @IsPositive({ message: 'Đơn giá phải lớn hơn 0' }) unitPrice!: number;
  @OptionalText(60) productionOrderId?: string;
}

const PIECE = { employee: { select: { code: true, name: true } }, productionOrder: { select: { code: true } }, stepEntry: { select: { id: true } } } as const satisfies Prisma.PieceworkEntryInclude;
const pieceToApi = (p: Prisma.PieceworkEntryGetPayload<{ include: typeof PIECE }>) => ({
  id: p.id, date: toDay(p.date)!, employeeId: p.employeeId, employeeCode: p.employee.code, employeeName: p.employee.name, description: p.description,
  quantity: p.quantity.toNumber(), unitPrice: p.unitPrice.toNumber(), amount: p.amount.toNumber(), productionOrderId: p.productionOrderId, orderCode: p.productionOrder?.code ?? null, fromStep: !!p.stepEntry, createdBy: p.createdByName,
});

/** Chấm công tháng và lương khoán: đầu vào của bảng lương. Kỳ đã chốt lương thì chỉ xem. */
@Injectable()
export class TimesheetsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private checkPeriod(period: string) {
    if (!PERIOD.test(period)) throw new BadRequestException('Tháng chấm công phải có dạng YYYY-MM.');
  }

  /** Bảng công của tháng; chưa lưu thì là bảng gợi ý (thứ Hai đến thứ Bảy đủ công). */
  async get(period: string) {
    this.checkPeriod(period);
    const [sheet, run] = await Promise.all([
      this.prisma.timesheet.findUnique({ where: { period }, include: { lines: true } }),
      this.prisma.payrollRun.findUnique({ where: { period }, select: { id: true } }),
    ]);
    const lines = new Map((sheet?.lines ?? []).map((l) => [l.employeeId, l]));
    const employees = await this.prisma.employee.findMany({ where: { OR: [{ isActive: true }, { id: { in: [...lines.keys()] } }] }, orderBy: { code: 'asc' } });
    const marks = defaultMarks(period);
    return {
      period, days: daysIn(period), saved: !!sheet, locked: !!run, standardDays: sheet?.standardDays.toNumber() ?? marks.filter(Boolean).length, updatedBy: sheet?.updatedBy ?? null,
      lines: employees.map((e) => {
        const l = lines.get(e.id);
        return {
          employeeId: e.id, code: e.code, name: e.name, center: e.center, payType: e.payType, isNew: !!sheet && !l, marks: (l?.marks as string[] | undefined) ?? marks,
          otWeekday: l?.otWeekday.toNumber() ?? 0, otWeekend: l?.otWeekend.toNumber() ?? 0, otHoliday: l?.otHoliday.toNumber() ?? 0,
        };
      }),
    };
  }

  async save(period: string, dto: TimesheetDto, user: AuthUser) {
    this.checkPeriod(period);
    const days = daysIn(period);
    if (!dto.lines.length) throw new BadRequestException('Bảng công chưa có nhân viên nào.');
    if (new Set(dto.lines.map((l) => l.employeeId)).size !== dto.lines.length) throw new BadRequestException('Mỗi nhân viên chỉ có một dòng trong bảng công.');
    for (const l of dto.lines) {
      if (l.marks.length !== days || l.marks.some((m) => m !== '' && !(MARKS as readonly string[]).includes(m))) {
        throw new BadRequestException(`Bảng công phải đủ ${days} ngày, mỗi ngày để trống hoặc một ký hiệu ${MARKS.join(', ')}.`);
      }
    }
    await this.prisma.$transaction(async (tx) => {
      await assertPayrollOpen(tx, period);
      if ((await tx.employee.count({ where: { id: { in: dto.lines.map((l) => l.employeeId) } } })) !== dto.lines.length) throw new BadRequestException('Có nhân viên không tồn tại trong bảng công.');
      const head = { standardDays: dto.standardDays, updatedBy: user.name };
      await tx.timesheet.upsert({ where: { period }, update: head, create: { period, ...head } });
      await tx.timesheetLine.deleteMany({ where: { period } });
      await tx.timesheetLine.createMany({ data: dto.lines.map((l) => ({ period, employeeId: l.employeeId, marks: l.marks, otWeekday: l.otWeekday ?? 0, otWeekend: l.otWeekend ?? 0, otHoliday: l.otHoliday ?? 0 })) });
      await this.audit.log(tx, { action: 'timesheet.save', entityType: 'Timesheet', entityId: period, entityCode: period, summary: `Lưu bảng chấm công ${period}: ${dto.lines.length} nhân viên, công chuẩn ${dto.standardDays} ngày` });
    });
    return this.get(period);
  }

  /** Bỏ bảng công: kỳ đó lại tính đủ lương tháng. */
  async clear(period: string) {
    this.checkPeriod(period);
    await this.prisma.$transaction(async (tx) => {
      await assertPayrollOpen(tx, period);
      if (!(await tx.timesheet.deleteMany({ where: { period } })).count) throw new NotFoundException('Tháng này chưa có bảng công.');
      await this.audit.log(tx, { action: 'timesheet.clear', entityType: 'Timesheet', entityId: period, entityCode: period, summary: `Xoá bảng chấm công ${period}` });
    });
    return this.get(period);
  }

  async pieces(period: string) {
    this.checkPeriod(period);
    const [rows, orders, run] = await Promise.all([
      this.prisma.pieceworkEntry.findMany({ where: { date: { gte: fromDay(`${period}-01`)!, lte: fromDay(`${period}-${daysIn(period)}`)! } }, include: PIECE, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] }),
      this.prisma.productionOrder.findMany({ where: { status: { in: ['NHAP', 'DANG_SAN_XUAT'] } }, select: { id: true, code: true, product: { select: { name: true } } }, orderBy: { code: 'desc' }, take: 300 }),
      this.prisma.payrollRun.findUnique({ where: { period }, select: { id: true } }),
    ]);
    return { period, locked: !!run, rows: rows.map(pieceToApi), orders: orders.map((o) => ({ id: o.id, code: o.code, productName: o.product.name })) };
  }

  async addPiece(dto: PieceworkDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const day = await documentDay(tx, dto.date, 'Lương khoán');
      await assertPayrollOpen(tx, day.slice(0, 7));
      const e = await tx.employee.findUnique({ where: { id: dto.employeeId } });
      if (!e || !e.isActive) throw new BadRequestException('Chọn nhân viên đang làm việc.');
      const order = dto.productionOrderId ? await tx.productionOrder.findUnique({ where: { id: dto.productionOrderId }, select: { code: true, status: true } }) : null;
      if (dto.productionOrderId && (!order || order.status === 'HUY')) throw new BadRequestException('Lệnh sản xuất không có hoặc đã huỷ.');
      const p = await tx.pieceworkEntry.create({
        data: {
          date: fromDay(day)!, employeeId: e.id, description: dto.description, quantity: dto.quantity, unitPrice: dto.unitPrice, amount: Math.round(dto.quantity * dto.unitPrice),
          productionOrderId: dto.productionOrderId ?? null, createdById: user.id, createdByName: user.name,
        }, include: PIECE,
      });
      await this.audit.log(tx, { action: 'piecework.create', entityType: 'PieceworkEntry', entityId: p.id, entityCode: e.code, summary: `Lương khoán ${e.code} ${e.name}: ${dto.description}, ${vnd(p.amount)}`, related: order ? [order.code] : [] });
      return pieceToApi(p);
    });
  }

  async removePiece(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.pieceworkEntry.findUnique({ where: { id }, include: PIECE });
      if (!p) throw new NotFoundException('Không tìm thấy dòng lương khoán.');
      await assertPayrollOpen(tx, toDay(p.date)!.slice(0, 7));
      if (p.stepEntry) throw new BadRequestException(`Dòng này sinh từ sản lượng công đoạn của lệnh ${p.productionOrder?.code ?? ''}: xoá ở lệnh sản xuất.`);
      await tx.pieceworkEntry.delete({ where: { id } });
      await this.audit.log(tx, { action: 'piecework.delete', entityType: 'PieceworkEntry', entityId: id, entityCode: p.employee.code, summary: `Xoá lương khoán ${p.employee.code} ${p.employee.name}: ${p.description}, ${vnd(p.amount)}` });
      return { ok: true };
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/timesheets')
export class TimesheetsController {
  constructor(private readonly svc: TimesheetsService) {}

  @RequirePermissions('accounting.payroll')
  @Get(':period')
  get(@Param('period') period: string) {
    return this.svc.get(period);
  }

  @RequirePermissions('accounting.payroll')
  @Post(':period')
  save(@Param('period') period: string, @Body() dto: TimesheetDto, @CurrentUser() user: AuthUser) {
    return this.svc.save(period, dto, user);
  }

  @RequirePermissions('accounting.payroll')
  @Delete(':period')
  clear(@Param('period') period: string) {
    return this.svc.clear(period);
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/piecework')
export class PieceworkController {
  constructor(private readonly svc: TimesheetsService) {}

  @RequirePermissions('accounting.payroll')
  @Get()
  list(@Query('period') period = '') {
    return this.svc.pieces(period);
  }

  @RequirePermissions('accounting.payroll')
  @Post()
  add(@Body() dto: PieceworkDto, @CurrentUser() user: AuthUser) {
    return this.svc.addPiece(dto, user);
  }

  @RequirePermissions('accounting.payroll')
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.svc.removePiece(id);
  }
}
