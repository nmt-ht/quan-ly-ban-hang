import { BadRequestException, Body, Controller, Delete, Get, Injectable, NotFoundException, Param, Post, Put, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEnum, IsNumber, IsOptional, IsPositive, Matches, ValidateNested } from 'class-validator';
import { InsuranceChange, Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { OptionalDay, OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { DeclaredLine, isDecrease, isIncrease, lineProblem, shiftMonth, stateAt, suggestChange } from './insurance.rules.js';
import { PERIOD, PayrollService } from './payroll.js';
import { PayrollParams, premiums } from './payroll.rules.js';

type Db = Prisma.TransactionClient | PrismaService;
const my = (period: string) => period.split('-').reverse().join('/');
/** Soát các tháng trước chưa báo trong hai năm gần nhất. */
const LOOK_BACK = 24;

class InsuranceLineDto {
  @Text(60) employeeId!: string;
  @IsEnum(InsuranceChange) kind!: InsuranceChange;
  @IsNumber() @IsPositive({ message: 'Lương đóng bảo hiểm phải lớn hơn 0' }) salary!: number;
  @Matches(PERIOD, { message: 'Chọn tháng áp dụng' }) fromMonth!: string;
  @IsOptional() @Matches(PERIOD, { message: 'Tháng kết thúc phải có dạng YYYY-MM' }) toMonth?: string | null;
  @OptionalDay() effectiveDate?: string;
  @OptionalText(300) note?: string;
}

export class InsuranceDeclarationDto {
  @Matches(PERIOD, { message: 'Tháng kê khai phải có dạng YYYY-MM' }) period!: string;
  @OptionalDay() date?: string;
  @OptionalText(60) no?: string;
  @OptionalText(300) note?: string;
  /** Người đã tham gia từ trước khi dùng phần mềm: ghi nhận hiện trạng, không phải tờ khai. */
  @IsOptional() @IsBoolean() isOpening?: boolean;
  @IsArray() @ArrayMinSize(1, { message: 'Chọn ít nhất một người' }) @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => InsuranceLineDto) lines!: InsuranceLineDto[];
}

export class InsuranceUnitDto {
  @OptionalText(40) code?: string;
  @OptionalText(200) office?: string;
  @OptionalText(120) representative?: string;
  @OptionalText(20) representativeNo?: string;
  @OptionalText(120) businessKind?: string;
  @OptionalText(200) industry?: string;
  @OptionalText(120) payMethod?: string;
  @OptionalText(200) subject?: string;
}

const PROFILE = { code: true, name: true, socialNo: true, birthDate: true, jobTitle: true, workplace: true, laborContract: true, contractDate: true, clinic: true } as const;
type Profile = Prisma.EmployeeGetPayload<{ select: typeof PROFILE }>;

const profileView = (e: Profile) => ({ ...e, birthDate: toDay(e.birthDate), contractDate: toDay(e.contractDate) });
/** Những mục D02-LT cần mà hồ sơ nhân viên còn trống. */
const missingOf = (e: Profile) => ([
  [e.socialNo, 'mã số BHXH'], [e.birthDate, 'ngày sinh'], [e.jobTitle, 'chức danh'], [e.laborContract, 'loại hợp đồng'], [e.contractDate, 'ngày hợp đồng'],
] as const).filter(([v]) => !v).map(([, label]) => label);

function sumPremiums(bases: number[], p: PayrollParams) {
  const t = { people: 0, fund: 0, bhxh: 0, bhyt: 0, bhtn: 0, total: 0 };
  for (const b of bases) {
    if (!b) continue;
    const x = premiums(b, p);
    t.people += 1; t.fund += b;
    t.bhxh += x.bhxhEe + x.bhxhEr; t.bhyt += x.bhytEe + x.bhytEr; t.bhtn += x.bhtnEe + x.bhtnEr;
  }
  t.total = t.bhxh + t.bhyt + t.bhtn;
  return t;
}

@Injectable()
export class InsuranceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payroll: PayrollService,
    private readonly audit: AuditService,
  ) {}

  /** Các dòng đã báo theo từng người, xếp theo tháng áp dụng rồi thứ tự lập. */
  private async declared(db: Db, employeeIds?: string[]) {
    const lines = await db.insuranceDeclarationLine.findMany({
      where: employeeIds ? { employeeId: { in: employeeIds } } : {}, orderBy: [{ fromMonth: 'asc' }, { declaration: { createdAt: 'asc' } }],
    });
    const by = new Map<string, DeclaredLine[]>();
    for (const l of lines) by.set(l.employeeId, [...(by.get(l.employeeId) ?? []), { kind: l.kind, salary: l.salary.toNumber(), jobTitle: l.jobTitle, fromMonth: l.fromMonth }]);
    return by;
  }

  private checkPeriod(period: string) {
    if (!PERIOD.test(period)) throw new BadRequestException('Tháng kê khai phải có dạng YYYY-MM.');
    if (period > shiftMonth(vnDay().slice(0, 7), 1)) throw new BadRequestException('Chỉ kê khai được đến hết tháng sau.');
  }

  /** Việc cần báo của một tháng, người đang tham gia và số phải đóng theo những gì đã báo so với bảng lương. */
  async overview(period: string) {
    this.checkPeriod(period);
    const db = this.prisma;
    const [declared, { hasRun, bases }, history, sheet, params, unit, people] = await Promise.all([
      this.declared(db), this.payroll.insuranceBases(db, period), this.payroll.insuranceHistory(db, shiftMonth(period, -LOOK_BACK), shiftMonth(period, -1)),
      db.timesheet.findUnique({ where: { period }, include: { lines: true } }), this.payroll.loadParams(db, period), this.unit(),
      db.employee.findMany({ orderBy: { code: 'asc' }, select: { id: true, isActive: true, ...PROFILE } }),
    ]);
    const marks = new Map((sheet?.lines ?? []).map((l) => [l.employeeId, l.marks as string[]]));
    const suggestions = [];
    const participants = [];
    for (const { id, isActive, ...e } of people) {
      const lines = declared.get(id) ?? [];
      const base = bases.get(id) ?? 0;
      const days = marks.get(id) ?? [];
      const s = suggestChange(lines, period, base, e.jobTitle, { isActive, sickDays: days.filter((m) => m === 'O').length, unpaidDays: days.filter((m) => m === 'K').length }, history.map((h) => ({ period: h.period, base: h.bases.get(id) ?? 0 })));
      if (s) suggestions.push({ employeeId: id, ...profileView(e), ...s, missing: missingOf(e) });
      const now = stateAt(lines, period);
      if (now?.insured) participants.push({ employeeId: id, code: e.code, name: e.name, socialNo: e.socialNo, jobTitle: now.jobTitle, salary: now.salary, since: now.since, last: now.last });
    }
    return {
      period, hasRun, unit, started: declared.size > 0, suggestions, participants,
      declared: sumPremiums(participants.map((p) => p.salary), params), payroll: sumPremiums([...bases.values()], params),
    };
  }

  async declarations() {
    const rows = await this.prisma.insuranceDeclaration.findMany({
      orderBy: [{ period: 'desc' }, { createdAt: 'desc' }], take: 200, include: { lines: { orderBy: { sortOrder: 'asc' }, include: { employee: { select: PROFILE } } } },
    });
    return rows.map((d) => ({
      id: d.id, period: d.period, date: toDay(d.date), no: d.no, note: d.note, isOpening: d.isOpening, createdBy: d.createdByName,
      lines: d.lines.map((l) => ({
        employeeId: l.employeeId, ...profileView(l.employee), jobTitle: l.jobTitle ?? l.employee.jobTitle, kind: l.kind, salary: l.salary.toNumber(), previousSalary: l.previousSalary?.toNumber() ?? null,
        fromMonth: l.fromMonth, toMonth: l.toMonth, effectiveDate: toDay(l.effectiveDate), note: l.note, missing: missingOf(l.employee),
      })),
    }));
  }

  async create(dto: InsuranceDeclarationDto, user: AuthUser) {
    this.checkPeriod(dto.period);
    const date = dto.date ?? vnDay();
    if (Number.isNaN(fromDay(date)!.getTime())) throw new BadRequestException('Ngày lập không đúng.');
    const ids = dto.lines.map((l) => l.employeeId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Mỗi người chỉ một dòng trong một lần báo.');
    if (dto.isOpening && dto.lines.some((l) => l.kind !== 'TANG_MOI')) throw new BadRequestException('Danh sách đã tham gia từ trước chỉ gồm người đang tham gia.');
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('insurance-declarations'))`;
      const [declared, people] = await Promise.all([this.declared(tx, ids), tx.employee.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true, jobTitle: true } })]);
      const staff = new Map(people.map((p) => [p.id, p]));
      const lines = dto.lines.map((l, sortOrder) => {
        const e = staff.get(l.employeeId);
        if (!e) throw new NotFoundException('Không tìm thấy nhân viên.');
        const before = declared.get(e.id) ?? [];
        const problem = l.fromMonth > dto.period ? `tháng áp dụng sau tháng kê khai ${my(dto.period)}` : dto.isOpening && before.length ? 'đã có lần báo trước đó' : lineProblem(before, l);
        if (problem) throw new BadRequestException(`${e.code} ${e.name}: ${problem}.`);
        const now = stateAt(before, l.fromMonth);
        return {
          employeeId: e.id, sortOrder, kind: l.kind, previousSalary: now?.insured ? now.salary : null,
          // Báo giảm giữ mức đang đóng, để đối chiếu và để biết mức cũ khi đi làm lại.
          salary: isDecrease(l.kind) ? now!.salary : l.salary,
          jobTitle: e.jobTitle ?? now?.jobTitle ?? null, fromMonth: l.fromMonth, toMonth: l.toMonth || null, effectiveDate: fromDay(l.effectiveDate), note: l.note ?? null,
        };
      });
      const d = await tx.insuranceDeclaration.create({
        data: { period: dto.period, date: fromDay(date)!, no: dto.no ?? null, note: dto.note ?? null, isOpening: !!dto.isOpening, createdById: user.id, createdByName: user.name, lines: { create: lines } },
      });
      const up = lines.filter((l) => isIncrease(l.kind)).length;
      const down = lines.filter((l) => isDecrease(l.kind)).length;
      await this.audit.log(tx, {
        action: 'insurance.declare', entityType: 'InsuranceDeclaration', entityId: d.id, entityCode: dto.period,
        summary: dto.isOpening ? `Ghi nhận ${lines.length} người đã tham gia bảo hiểm từ trước` : `Lập danh sách bảo hiểm tháng ${my(dto.period)}: tăng ${up}, giảm ${down}, điều chỉnh ${lines.length - up - down}`,
      });
      return { id: d.id };
    });
  }

  /** Xoá một lần báo lập nhầm; người trong đó đã có lần báo sau thì phải xoá lần sau trước. */
  async remove(id: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('insurance-declarations'))`;
      const d = await tx.insuranceDeclaration.findUnique({ where: { id }, include: { lines: { select: { employeeId: true } } } });
      if (!d) throw new NotFoundException('Không tìm thấy lần báo này.');
      const later = await tx.insuranceDeclarationLine.findFirst({
        where: { employeeId: { in: d.lines.map((l) => l.employeeId) }, declaration: { createdAt: { gt: d.createdAt } } }, include: { employee: { select: { code: true, name: true } }, declaration: { select: { period: true } } },
      });
      if (later) throw new BadRequestException(`${later.employee.code} ${later.employee.name} đã có lần báo sau (tháng ${my(later.declaration.period)}): xoá lần đó trước.`);
      await tx.insuranceDeclaration.delete({ where: { id } });
      await this.audit.log(tx, { action: 'insurance.remove', entityType: 'InsuranceDeclaration', entityId: id, entityCode: d.period, summary: `Xoá ${d.isOpening ? 'danh sách đã tham gia từ trước' : `danh sách bảo hiểm tháng ${my(d.period)}`} (${d.lines.length} người)` });
    });
    return { ok: true };
  }

  async unit() {
    const { id: _id, ...u } = (await this.prisma.insuranceUnit.findUnique({ where: { id: 1 } })) ?? { id: 1 };
    return u;
  }

  async saveUnit(dto: InsuranceUnitDto) {
    const f = (v?: string) => v ?? null;
    const data = {
      code: f(dto.code), office: f(dto.office), representative: f(dto.representative), representativeNo: f(dto.representativeNo),
      businessKind: f(dto.businessKind), industry: f(dto.industry), payMethod: f(dto.payMethod), subject: f(dto.subject),
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.insuranceUnit.upsert({ where: { id: 1 }, update: data, create: { id: 1, ...data } });
      await this.audit.log(tx, { action: 'insurance.unit', entityType: 'InsuranceUnit', entityId: '1', summary: `Cập nhật thông tin đơn vị với cơ quan BHXH${dto.code ? ` (mã ${dto.code})` : ''}` });
    });
    return this.unit();
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/insurance')
export class InsuranceController {
  constructor(private readonly svc: InsuranceService) {}

  @RequirePermissions('accounting.payroll')
  @Get('declarations')
  declarations() {
    return this.svc.declarations();
  }

  @RequirePermissions('accounting.payroll')
  @Post('declarations')
  create(@Body() dto: InsuranceDeclarationDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user);
  }

  @RequirePermissions('accounting.payroll')
  @Delete('declarations/:id')
  remove(@Param('id') id: string) {
    return this.svc.remove(id);
  }

  @RequirePermissions('accounting.payroll')
  @Put('unit')
  saveUnit(@Body() dto: InsuranceUnitDto) {
    return this.svc.saveUnit(dto);
  }

  @RequirePermissions('accounting.payroll')
  @Get('months/:period')
  overview(@Param('period') period: string) {
    return this.svc.overview(period);
  }
}
