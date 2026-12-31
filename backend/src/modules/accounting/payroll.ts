import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, HttpStatus, Injectable, NotFoundException, Param, ParseIntPipe, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsPositive, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { DependentRelation, LaborContract, OvertimeTax, PayType, PayrollCenter, PayrollTaxMode, Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceService } from '../../prisma/sequence.service.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import { LedgerService } from './ledger.service.js';
import { CENTER_ACCOUNT, DEFAULT_BRACKETS, PayrollParams, TaxBracket, computePayroll, premiums } from './payroll.rules.js';
import { attendance } from './timesheet.rules.js';
import { PIT_WAIVER, monthsInYear, settlePit } from './pit-year.rules.js';

type Db = Prisma.TransactionClient | PrismaService;
const num = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : 0);
const CENTERS = ['QUAN_LY', 'BAN_HANG', 'SAN_XUAT'] as const;
export const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Kỳ bắt đầu của bộ tham số đầu tiên (mặc định ở schema.prisma): coi như áp dụng từ trước tới nay. */
const FIRST_PERIOD = '2000-01';
const my = (period: string) => period.split('-').reverse().join('/');

function monthEnd(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return `${period}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
}

// ---------- DTOs ----------
export class DependentDto {
  @Text(120) name!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Nhập ngày sinh người phụ thuộc' }) birthDate!: string;
  @Matches(/^(\d{10}|\d{12})$/, { message: 'Mã số thuế hoặc số định danh người phụ thuộc phải có 10 hoặc 12 chữ số' }) taxCode!: string;
  @IsEnum(DependentRelation) relation!: DependentRelation;
  @Matches(PERIOD, { message: 'Chọn tháng bắt đầu giảm trừ' }) fromMonth!: string;
  @IsOptional() @Matches(PERIOD, { message: 'Tháng kết thúc giảm trừ phải có dạng YYYY-MM' }) toMonth?: string | null;
}

export class PitAuthorizationDto {
  @IsArray() @ArrayMaxSize(5000) @IsString({ each: true }) employeeIds!: string[];
  @IsBoolean() authorized!: boolean;
}

/** Thông tin tham gia bảo hiểm; "" xoá giá trị đang ghi, không gửi là giữ nguyên. */
class InsuranceProfileDto {
  @IsOptional() @IsString() @MaxLength(20) socialNo?: string;
  @IsOptional() @Matches(/^(\d{4}-\d{2}-\d{2})?$/, { message: 'Ngày sinh phải có dạng YYYY-MM-DD' }) birthDate?: string;
  @IsOptional() @IsString() @MaxLength(160) jobTitle?: string;
  @IsOptional() @IsString() @MaxLength(200) workplace?: string;
  @IsOptional() @IsEnum(LaborContract) laborContract?: LaborContract | null;
  @IsOptional() @Matches(/^(\d{4}-\d{2}-\d{2})?$/, { message: 'Ngày hợp đồng phải có dạng YYYY-MM-DD' }) contractDate?: string;
  @IsOptional() @IsString() @MaxLength(200) clinic?: string;
}

const PROFILE_TEXT = ['socialNo', 'jobTitle', 'workplace', 'clinic'] as const;
function profileData(dto: InsuranceProfileDto) {
  const day = (v: string | undefined, label: string) => {
    if (!v) return v === undefined ? undefined : null;
    const d = fromDay(v)!;
    if (Number.isNaN(d.getTime()) || toDay(d) !== v) throw new BadRequestException(`${label} không đúng.`);
    return d;
  };
  if (dto.birthDate && dto.birthDate > vnDay()) throw new BadRequestException('Ngày sinh không đúng.');
  return {
    ...Object.fromEntries(PROFILE_TEXT.flatMap((k) => (dto[k] === undefined ? [] : [[k, dto[k].trim() || null]]))) as { [K in (typeof PROFILE_TEXT)[number]]?: string | null },
    birthDate: day(dto.birthDate, 'Ngày sinh'), contractDate: day(dto.contractDate, 'Ngày hợp đồng'), laborContract: dto.laborContract,
  };
}

export class EmployeeDto extends InsuranceProfileDto {
  @Text(120) name!: string;
  @IsIn(CENTERS as unknown as string[]) center!: PayrollCenter;
  @IsNumber() @Min(0) baseSalary!: number;
  @IsOptional() @IsNumber() @Min(0) allowance?: number;
  @IsOptional() @IsNumber() @Min(0) insuranceSalary?: number | null;
  @IsOptional() @IsInt() @Min(0) dependents?: number;
  @IsOptional() @IsEnum(PayType) payType?: PayType;
  @IsOptional() @IsEnum(PayrollTaxMode) taxMode?: PayrollTaxMode;
  @IsOptional() @OptionalText(20) taxCode?: string;
  @IsOptional() @OptionalText(120) bankName?: string;
  @IsOptional() @OptionalText(40) bankAccount?: string;
  @IsOptional() @OptionalText(300) note?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => DependentDto) dependentList?: DependentDto[];
}

export class EmployeeUpdateDto extends InsuranceProfileDto {
  @IsOptional() @Text(120) name?: string;
  @IsOptional() @IsIn(CENTERS as unknown as string[]) center?: PayrollCenter;
  @IsOptional() @IsNumber() @Min(0) baseSalary?: number;
  @IsOptional() @IsNumber() @Min(0) allowance?: number;
  @IsOptional() @IsNumber() @Min(0) insuranceSalary?: number | null;
  @IsOptional() @IsInt() @Min(0) dependents?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsEnum(PayType) payType?: PayType;
  @IsOptional() @IsEnum(PayrollTaxMode) taxMode?: PayrollTaxMode;
  // "" xoá số đang ghi (khác OptionalText: rỗng là không đổi).
  @IsOptional() @IsString() @MaxLength(20) taxCode?: string;
  @IsOptional() @IsString() @MaxLength(120) bankName?: string;
  @IsOptional() @IsString() @MaxLength(40) bankAccount?: string;
  @IsOptional() @OptionalText(300) note?: string;
  /** Gửi thì thay cả danh sách; không gửi là giữ nguyên. */
  @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => DependentDto) dependentList?: DependentDto[];
}

export class BracketDto {
  @IsOptional() @IsNumber() @Min(0) upTo?: number | null;
  @IsNumber() @Min(0) @Max(100) rate!: number;
}

export class PayrollSettingsDto {
  /** Kỳ bắt đầu áp dụng; trùng kỳ đã có thì sửa bộ đó, chưa có thì thêm bộ mới. Không gửi = sửa bộ đang áp dụng. */
  @IsOptional() @Matches(PERIOD, { message: 'Kỳ áp dụng phải có dạng YYYY-MM' }) effectiveFrom?: string;
  @IsNumber() @Min(0) @Max(100) bhxhEmployee!: number;
  @IsNumber() @Min(0) @Max(100) bhytEmployee!: number;
  @IsNumber() @Min(0) @Max(100) bhtnEmployee!: number;
  @IsNumber() @Min(0) @Max(100) bhxhEmployer!: number;
  @IsNumber() @Min(0) @Max(100) bhytEmployer!: number;
  @IsNumber() @Min(0) @Max(100) bhtnEmployer!: number;
  @IsNumber() @Min(0) @Max(100) kpcd!: number;
  @IsNumber() @Min(0) socialCap!: number;
  @IsNumber() @Min(0) unemploymentCap!: number;
  @IsNumber() @Min(0) personalDeduction!: number;
  @IsNumber() @Min(0) dependentDeduction!: number;
  // Các mục thêm sau: không gửi thì giữ giá trị đang lưu.
  @IsOptional() @IsNumber() @IsPositive() @Max(24) hoursPerDay?: number;
  @IsOptional() @IsBoolean() prorateAllowance?: boolean;
  @IsOptional() @IsEnum(OvertimeTax) overtimeTax?: OvertimeTax;
  @IsOptional() @IsNumber() @Min(0) @Max(100) flatTaxRate?: number;
  @IsOptional() @IsNumber() @Min(0) flatTaxThreshold?: number;
  @IsArray() @ValidateNested({ each: true }) @Type(() => BracketDto) brackets!: BracketDto[];
}

export class AdjustmentDto {
  @Text(60) employeeId!: string;
  @IsNumber() amount!: number;
}

export class PayrollPeriodDto {
  @Matches(PERIOD, { message: 'Kỳ lương phải có dạng YYYY-MM' }) period!: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => AdjustmentDto) adjustments?: AdjustmentDto[];
}

/** Kiểm tra biểu thuế: tăng dần, chỉ bậc cuối được để trống cận trên. */
function checkBrackets(b: BracketDto[]): TaxBracket[] {
  if (!b.length) throw new BadRequestException('Biểu thuế cần ít nhất một bậc.');
  let prev = 0;
  return b.map((x, i) => {
    const last = i === b.length - 1;
    if (last) {
      if (x.upTo != null) throw new BadRequestException('Bậc cuối của biểu thuế phải để trống cận trên (không giới hạn).');
    } else {
      if (x.upTo == null) throw new BadRequestException('Chỉ bậc cuối được để trống cận trên.');
      if (x.upTo <= prev) throw new BadRequestException('Cận trên các bậc thuế phải tăng dần.');
      prev = x.upTo;
    }
    return { upTo: x.upTo ?? null, rate: x.rate };
  });
}

@Injectable()
export class PayrollService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  // ---------- Thiết lập ----------
  /** Bộ tham số áp dụng cho một kỳ lương: bộ có kỳ bắt đầu gần nhất không sau kỳ đó; kỳ trước mọi bộ thì lấy bộ đầu tiên. */
  private async settingsRow(db: Db, period: string) {
    const row = (await db.payrollSettings.findFirst({ where: { effectiveFrom: { lte: period } }, orderBy: { effectiveFrom: 'desc' } }))
      ?? (await db.payrollSettings.findFirst({ orderBy: { effectiveFrom: 'asc' } }));
    return row ?? db.payrollSettings.upsert({ where: { effectiveFrom: FIRST_PERIOD }, update: {}, create: { effectiveFrom: FIRST_PERIOD, brackets: DEFAULT_BRACKETS as unknown as Prisma.InputJsonValue } });
  }

  async loadParams(db: Db, period: string): Promise<PayrollParams & { effectiveFrom: string }> {
    const s = await this.settingsRow(db, period);
    return {
      effectiveFrom: s.effectiveFrom,
      bhxhEmployee: num(s.bhxhEmployee), bhytEmployee: num(s.bhytEmployee), bhtnEmployee: num(s.bhtnEmployee),
      bhxhEmployer: num(s.bhxhEmployer), bhytEmployer: num(s.bhytEmployer), bhtnEmployer: num(s.bhtnEmployer),
      kpcd: num(s.kpcd), socialCap: num(s.socialCap), unemploymentCap: num(s.unemploymentCap),
      personalDeduction: num(s.personalDeduction), dependentDeduction: num(s.dependentDeduction),
      hoursPerDay: num(s.hoursPerDay), prorateAllowance: s.prorateAllowance, overtimeTax: s.overtimeTax, flatTaxRate: num(s.flatTaxRate), flatTaxThreshold: num(s.flatTaxThreshold),
      brackets: s.brackets as unknown as TaxBracket[],
    };
  }

  settings(period = vnDay().slice(0, 7)) {
    if (!PERIOD.test(period)) throw new BadRequestException('Kỳ lương phải có dạng YYYY-MM.');
    return this.loadParams(this.prisma, period);
  }

  /** Các bộ tham số, mới nhất trước; `runs` = số kỳ đã chốt lương trong thời gian áp dụng của bộ đó. */
  async settingsVersions() {
    await this.settingsRow(this.prisma, FIRST_PERIOD);
    const [rows, runs] = await Promise.all([
      this.prisma.payrollSettings.findMany({ orderBy: { effectiveFrom: 'asc' }, select: { effectiveFrom: true } }),
      this.prisma.payrollRun.findMany({ select: { period: true } }),
    ]);
    return rows.map((r, i) => ({
      effectiveFrom: r.effectiveFrom, first: i === 0,
      runs: runs.filter((x) => (i === 0 || x.period >= r.effectiveFrom) && (i === rows.length - 1 || x.period < rows[i + 1].effectiveFrom)).length,
    })).reverse();
  }

  async removeSettings(effectiveFrom: string) {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.payrollSettings.findMany({ orderBy: { effectiveFrom: 'asc' }, select: { effectiveFrom: true } });
      if (!rows.some((r) => r.effectiveFrom === effectiveFrom)) throw new NotFoundException('Không tìm thấy bộ tham số lương của kỳ này.');
      if (rows[0].effectiveFrom === effectiveFrom) throw new BadRequestException('Không xoá được bộ tham số đầu tiên: các kỳ cũ nhất đang dùng bộ này.');
      await tx.payrollSettings.delete({ where: { effectiveFrom } });
      await this.audit.log(tx, { action: 'payroll.settings_remove', entityType: 'PayrollSettings', entityId: effectiveFrom, summary: `Xoá bộ tham số lương áp dụng từ kỳ ${my(effectiveFrom)}` });
    });
    return { ok: true };
  }

  async setSettings(dto: PayrollSettingsDto) {
    const brackets = checkBrackets(dto.brackets);
    const { brackets: _b, effectiveFrom: from, ...rest } = dto;
    let saved = '';
    await this.prisma.$transaction(async (tx) => {
      // Mục không gửi (thêm sau): bộ mới lấy theo bộ đang áp dụng tại kỳ đó.
      const { id: _i, effectiveFrom: inForce, ...base } = await this.settingsRow(tx, from ?? vnDay().slice(0, 7));
      const effectiveFrom = from ?? inForce;
      const next = { ...rest, brackets: brackets as unknown as Prisma.InputJsonValue };
      await tx.payrollSettings.upsert({ where: { effectiveFrom }, update: next, create: { ...base, ...next, effectiveFrom } });
      saved = effectiveFrom;
      await this.audit.log(tx, { action: 'payroll.settings', entityType: 'PayrollSettings', entityId: saved, summary: `Cập nhật thiết lập lương${saved === FIRST_PERIOD ? '' : ` áp dụng từ kỳ ${my(saved)}`} (tỷ lệ bảo hiểm, giảm trừ, biểu thuế TNCN)` });
    });
    return this.settings(saved);
  }

  // ---------- Nhân viên ----------
  /** Số người phụ thuộc của một tháng: theo danh sách đã kê, chưa kê ai thì lấy số nhập tay. */
  private dependentsAt(e: { dependents: number; dependentList: { fromMonth: string; toMonth: string | null }[] }, period: string) {
    return e.dependentList.length ? e.dependentList.filter((d) => d.fromMonth <= period && (!d.toMonth || d.toMonth >= period)).length : e.dependents;
  }

  /** Thay danh sách người phụ thuộc. Mỗi người chỉ được giảm trừ cho một người nộp thuế trong cùng tháng. */
  private async saveDependents(tx: Prisma.TransactionClient, employeeId: string, list: DependentDto[]) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('employee-dependents'))`;
    const overlap = (a: { fromMonth: string; toMonth?: string | null }, b: { fromMonth: string; toMonth?: string | null }) =>
      a.fromMonth <= (b.toMonth ?? '9999-12') && b.fromMonth <= (a.toMonth ?? '9999-12');
    for (const [i, d] of list.entries()) {
      const born = fromDay(d.birthDate)!;
      if (Number.isNaN(born.getTime()) || toDay(born) !== d.birthDate || d.birthDate > vnDay()) throw new BadRequestException(`Ngày sinh của ${d.name} không đúng.`);
      if (d.toMonth && d.toMonth < d.fromMonth) throw new BadRequestException(`Tháng kết thúc giảm trừ của ${d.name} trước tháng bắt đầu.`);
      if (list.slice(0, i).some((x) => x.taxCode === d.taxCode && overlap(x, d))) throw new BadRequestException(`${d.name} được kê hai lần trong cùng thời gian.`);
    }
    const others = await tx.employeeDependent.findMany({ where: { taxCode: { in: list.map((d) => d.taxCode) }, employeeId: { not: employeeId } }, include: { employee: { select: { code: true, name: true } } } });
    for (const o of others) {
      const d = list.find((x) => x.taxCode === o.taxCode && overlap(x, o));
      if (d) throw new ConflictException(`${d.name} (${d.taxCode}) đang được ${o.employee.code} ${o.employee.name} đăng ký giảm trừ trong cùng thời gian.`);
    }
    await tx.employeeDependent.deleteMany({ where: { employeeId } });
    await tx.employeeDependent.createMany({ data: list.map((d) => ({ employeeId, name: d.name, birthDate: fromDay(d.birthDate)!, taxCode: d.taxCode, relation: d.relation, fromMonth: d.fromMonth, toMonth: d.toMonth || null })) });
  }

  private employeeView(e: Prisma.EmployeeGetPayload<{ include: { dependentList: true } }>) {
    return {
      id: e.id, code: e.code, name: e.name, center: e.center, baseSalary: num(e.baseSalary), allowance: num(e.allowance),
      insuranceSalary: e.insuranceSalary ? num(e.insuranceSalary) : null, dependents: this.dependentsAt(e, vnDay().slice(0, 7)), isActive: e.isActive, note: e.note,
      payType: e.payType, taxMode: e.taxMode, taxCode: e.taxCode, bankName: e.bankName, bankAccount: e.bankAccount,
      socialNo: e.socialNo, birthDate: toDay(e.birthDate), jobTitle: e.jobTitle, workplace: e.workplace, laborContract: e.laborContract, contractDate: toDay(e.contractDate), clinic: e.clinic,
      dependentList: e.dependentList.map((d) => ({ name: d.name, birthDate: toDay(d.birthDate)!, taxCode: d.taxCode, relation: d.relation, fromMonth: d.fromMonth, toMonth: d.toMonth })),
    };
  }

  async employees() {
    return (await this.prisma.employee.findMany({ orderBy: { code: 'asc' }, include: { dependentList: { orderBy: { birthDate: 'asc' } } } })).map((e) => this.employeeView(e));
  }

  async createEmployee(dto: EmployeeDto) {
    return this.prisma.$transaction(async (tx) => {
      const code = await this.sequences.nextCode('NV', tx);
      const e = await tx.employee.create({
        data: {
          code, name: dto.name, center: dto.center, baseSalary: dto.baseSalary, allowance: dto.allowance ?? 0,
          insuranceSalary: dto.insuranceSalary ?? null, dependents: dto.dependents ?? 0, note: dto.note ?? null,
          payType: dto.payType, taxMode: dto.taxMode, taxCode: dto.taxCode ?? null, bankName: dto.bankName ?? null, bankAccount: dto.bankAccount ?? null, ...profileData(dto),
        },
      });
      await this.audit.log(tx, { action: 'employee.create', entityType: 'Employee', entityId: e.id, entityCode: code, summary: `Thêm nhân viên ${code} ${dto.name}` });
      if (dto.dependentList?.length) await this.saveDependents(tx, e.id, dto.dependentList);
      return this.employeeView(await tx.employee.findUniqueOrThrow({ where: { id: e.id }, include: { dependentList: true } }));
    });
  }

  async updateEmployee(id: string, { dependentList, ...dto }: EmployeeUpdateDto) {
    return this.prisma.$transaction(async (tx) => {
      const cur = await tx.employee.findUnique({ where: { id } });
      if (!cur) throw new NotFoundException('Không tìm thấy nhân viên.');
      if (dependentList) await this.saveDependents(tx, id, dependentList);
      const e = await tx.employee.update({ where: { id }, include: { dependentList: true }, data: { ...dto, ...profileData(dto), ...(dto.taxCode !== undefined && { taxCode: dto.taxCode || null }), ...(dto.bankName !== undefined && { bankName: dto.bankName || null }), ...(dto.bankAccount !== undefined && { bankAccount: dto.bankAccount || null }) } });
      await this.audit.log(tx, { action: 'employee.update', entityType: 'Employee', entityId: id, entityCode: cur.code, summary: `Sửa nhân viên ${cur.code} ${cur.name}` });
      return this.employeeView(e);
    });
  }

  // ---------- Tính lương ----------
  /** Tính bảng lương, chưa lưu gì: nhân viên đang làm việc, và người đã nghỉ còn ngày công hoặc lương khoán trong kỳ. */
  private async compute(db: Db, period: string, adjustments: AdjustmentDto[] = []) {
    const params = await this.loadParams(db, period);
    const adj = new Map(adjustments.map((a) => [a.employeeId, a.amount]));
    const [sheet, pieces] = await Promise.all([
      db.timesheet.findUnique({ where: { period }, include: { lines: true } }),
      db.pieceworkEntry.groupBy({ by: ['employeeId'], where: { date: { gte: fromDay(`${period}-01`)!, lte: fromDay(monthEnd(period))! } }, _sum: { amount: true } }),
    ]);
    const lines = new Map((sheet?.lines ?? []).map((l) => [l.employeeId, l]));
    const piecework = new Map(pieces.map((p) => [p.employeeId, num(p._sum.amount)]));
    const employees = await db.employee.findMany({ where: { OR: [{ isActive: true }, { id: { in: [...lines.keys(), ...piecework.keys()] } }] }, orderBy: { code: 'asc' }, include: { dependentList: true } });
    const rows = employees.map((e) => {
      const adjustment = adj.get(e.id) ?? 0;
      const l = lines.get(e.id);
      const attended = sheet && l ? {
        standardDays: num(sheet.standardDays), ...attendance(l.marks as string[]), otWeekday: num(l.otWeekday), otWeekend: num(l.otWeekend), otHoliday: num(l.otHoliday),
      } : null;
      const r = computePayroll({
        baseSalary: num(e.baseSalary), allowance: num(e.allowance), insuranceSalary: e.insuranceSalary ? num(e.insuranceSalary) : null,
        dependents: this.dependentsAt(e, period), adjustment, payType: e.payType, taxMode: e.taxMode, piecework: piecework.get(e.id) ?? 0, attended,
      }, params);
      // missingTimesheet: kỳ này có chấm công nhưng nhân viên chưa có dòng, đang tính đủ lương.
      return { employeeId: e.id, code: e.code, name: e.name, center: e.center, taxMode: e.taxMode, paidDays: attended?.paidDays ?? null, missingTimesheet: !!sheet && !l, adjustment, ...r };
    });
    return rows;
  }

  /** Mức lương đóng bảo hiểm của từng người trong một tháng: theo bảng lương đã chốt, chưa chốt thì tính thử. */
  async insuranceBases(db: Db, period: string): Promise<{ hasRun: boolean; bases: Map<string, number> }> {
    const run = await db.payrollRun.findUnique({ where: { period }, select: { id: true } });
    const bases = run ? (await this.insuranceHistory(db, period, period))[0].bases : new Map((await this.compute(db, period)).map((r) => [r.employeeId, r.insuranceBase]));
    return { hasRun: !!run, bases };
  }

  /** Mức đóng các tháng đã chốt lương trong khoảng, mới nhất trước. Bảng lương cũ chưa ghi mức đóng: suy từ BHXH đã trừ. */
  async insuranceHistory(db: Db, from: string, to: string): Promise<{ period: string; bases: Map<string, number> }[]> {
    const runs = await db.payrollRun.findMany({
      where: { period: { gte: from, lte: to } }, orderBy: { period: 'desc' },
      select: { period: true, lines: { select: { employeeId: true, insuranceBase: true, bhxhEe: true, employee: { select: { baseSalary: true, insuranceSalary: true } } } } },
    });
    return Promise.all(runs.map(async (r) => {
      const p = await this.loadParams(db, r.period);
      return {
        period: r.period,
        bases: new Map(r.lines.map((l) => {
          if (l.insuranceBase) return [l.employeeId, num(l.insuranceBase)];
          const paid = num(l.bhxhEe);
          const current = num(l.employee.insuranceSalary ?? l.employee.baseSalary);
          // Mức hiện tại cho đúng số đã trừ (kể cả khi chạm trần) thì lấy mức đó, khỏi lệch do làm tròn.
          return [l.employeeId, !paid || !p.bhxhEmployee ? 0 : premiums(current, p).bhxhEe === paid ? current : Math.round((paid * 100) / p.bhxhEmployee)];
        })),
      };
    }));
  }

  private totals(rows: { gross: number; net: number; pit: number; bhxhEe: number; bhytEe: number; bhtnEe: number; bhxhEr: number; bhytEr: number; bhtnEr: number; kpcd: number }[]) {
    const s = (f: (r: (typeof rows)[number]) => number) => rows.reduce((t, r) => t + f(r), 0);
    return {
      gross: s((r) => r.gross), net: s((r) => r.net), pit: s((r) => r.pit),
      employeeInsurance: s((r) => r.bhxhEe + r.bhytEe + r.bhtnEe),
      employerCost: s((r) => r.bhxhEr + r.bhytEr + r.bhtnEr + r.kpcd),
    };
  }

  async preview(dto: PayrollPeriodDto) {
    const rows = await this.compute(this.prisma, dto.period, dto.adjustments);
    const existing = !!(await this.prisma.payrollRun.findUnique({ where: { period: dto.period }, select: { id: true } }));
    return { period: dto.period, existing, rows, totals: this.totals(rows) };
  }

  async run(dto: PayrollPeriodDto, user: AuthUser) {
    if (dto.period > vnDay().slice(0, 7)) throw new BadRequestException('Chưa tới kỳ lương này.');
    return this.prisma.$transaction(async (tx) => {
      if (await tx.payrollRun.findUnique({ where: { period: dto.period }, select: { id: true } })) {
        throw new BadRequestException(`Kỳ ${dto.period} đã có bảng lương. Huỷ bảng lương cũ nếu cần tính lại.`);
      }
      const rows = await this.compute(tx, dto.period, dto.adjustments);
      if (!rows.length) throw new BadRequestException('Chưa có nhân viên nào đang làm việc để tính lương.');
      const short = rows.find((r) => r.net < 0);
      if (short) throw new BadRequestException(`Lương của ${short.code} ${short.name} không đủ trừ bảo hiểm và khoản giảm tháng này: xem lại ngày công, khoản trừ hoặc lương đóng bảo hiểm.`);
      const date = monthEnd(dto.period);
      const run = await tx.payrollRun.create({
        data: {
          period: dto.period, date: fromDay(date)!, createdById: user.id,
          lines: {
            create: rows.map((r) => ({
              employeeId: r.employeeId, center: r.center, gross: r.gross, adjustment: r.adjustment,
              bhxhEe: r.bhxhEe, bhytEe: r.bhytEe, bhtnEe: r.bhtnEe, taxable: r.taxable, pit: r.pit, net: r.net,
              bhxhEr: r.bhxhEr, bhytEr: r.bhytEr, bhtnEr: r.bhtnEr, kpcd: r.kpcd, timePay: r.timePay, allowance: r.allowance, piecework: r.piecework,
              overtime: r.overtime, taxExempt: r.taxExempt, deduction: r.deduction, paidDays: r.paidDays, taxMode: r.taxMode, insuranceBase: r.insuranceBase,
            })),
          },
        },
      });

      // Kế toán: (1) tính lương và chi phí bên doanh nghiệp, (2) khấu trừ từ lương nhân viên.
      if (await this.ledger.isLedgerActive(tx, date)) {
        const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((t, r) => t + f(r), 0);
        const expense = new Map<string, number>();
        for (const r of rows) {
          const acc = CENTER_ACCOUNT[r.center];
          expense.set(acc, (expense.get(acc) ?? 0) + r.gross + r.bhxhEr + r.bhytEr + r.bhtnEr + r.kpcd);
        }
        const base = { date, source: 'PAYROLL' as const, refType: 'PayrollRun', refId: run.id, createdById: user.id };
        await this.ledger.postEntry(tx, {
          ...base, description: `Tính lương kỳ ${dto.period}`,
          lines: [
            ...[...expense].map(([accountCode, debit]) => ({ accountCode, debit })),
            { accountCode: '334', credit: sum((r) => r.gross) },
            { accountCode: '3383', credit: sum((r) => r.bhxhEr) },
            { accountCode: '3384', credit: sum((r) => r.bhytEr) },
            { accountCode: '3385', credit: sum((r) => r.bhtnEr) },
            { accountCode: '3382', credit: sum((r) => r.kpcd) },
          ],
        });
        const deductions = sum((r) => r.bhxhEe + r.bhytEe + r.bhtnEe + r.pit);
        if (deductions > 0) {
          await this.ledger.postEntry(tx, {
            ...base, description: `Khấu trừ bảo hiểm và thuế TNCN từ lương kỳ ${dto.period}`,
            lines: [
              { accountCode: '334', debit: deductions },
              { accountCode: '3383', credit: sum((r) => r.bhxhEe) },
              { accountCode: '3384', credit: sum((r) => r.bhytEe) },
              { accountCode: '3385', credit: sum((r) => r.bhtnEe) },
              { accountCode: '3335', credit: sum((r) => r.pit) },
            ],
          });
        }
      }
      const t = this.totals(rows);
      await this.audit.log(tx, {
        action: 'payroll.run', entityType: 'PayrollRun', entityId: run.id, entityCode: dto.period,
        summary: `Chốt bảng lương ${dto.period}: ${rows.length} nhân viên, tổng thu nhập ${vnd(t.gross)}, thực lĩnh ${vnd(t.net)}, thuế TNCN ${vnd(t.pit)}`,
      });
      return { id: run.id, period: dto.period, employees: rows.length, ...t };
    });
  }

  async runs() {
    const runs = await this.prisma.payrollRun.findMany({ orderBy: { period: 'desc' }, include: { lines: true, payments: { where: { isCancelled: false }, select: { amount: true } } } });
    return runs.map((r) => {
      const rows = r.lines.map((l) => ({
        gross: num(l.gross), net: num(l.net), pit: num(l.pit), bhxhEe: num(l.bhxhEe), bhytEe: num(l.bhytEe), bhtnEe: num(l.bhtnEe),
        bhxhEr: num(l.bhxhEr), bhytEr: num(l.bhytEr), bhtnEr: num(l.bhtnEr), kpcd: num(l.kpcd),
      }));
      return { id: r.id, period: r.period, date: toDay(r.date), employees: rows.length, ...this.totals(rows), paid: r.payments.reduce((s, p) => s + num(p.amount), 0) };
    });
  }

  async runDetail(period: string) {
    const run = await this.prisma.payrollRun.findUnique({ where: { period }, include: {
      lines: { include: { employee: { select: { code: true, name: true, bankName: true, bankAccount: true } } } }, payments: { where: { isCancelled: false }, select: { lines: { select: { employeeId: true, amount: true } } } },
    } });
    if (!run) throw new NotFoundException('Không có bảng lương của kỳ này.');
    const paid = new Map<string, number>();
    for (const l of run.payments.flatMap((p) => p.lines)) paid.set(l.employeeId, (paid.get(l.employeeId) ?? 0) + num(l.amount));
    const rows = run.lines
      .map((l) => ({
        employeeId: l.employeeId, code: l.employee.code, name: l.employee.name, center: l.center, adjustment: num(l.adjustment),
        gross: num(l.gross), bhxhEe: num(l.bhxhEe), bhytEe: num(l.bhytEe), bhtnEe: num(l.bhtnEe), taxable: num(l.taxable), pit: num(l.pit), net: num(l.net),
        bhxhEr: num(l.bhxhEr), bhytEr: num(l.bhytEr), bhtnEr: num(l.bhtnEr), kpcd: num(l.kpcd), timePay: num(l.timePay), allowance: num(l.allowance), piecework: num(l.piecework),
        overtime: num(l.overtime), taxExempt: num(l.taxExempt), deduction: num(l.deduction), paidDays: l.paidDays?.toNumber() ?? null, taxMode: l.taxMode, missingTimesheet: false,
        bankName: l.employee.bankName, bankAccount: l.employee.bankAccount, paid: paid.get(l.employeeId) ?? 0,
      }))
      .sort((a, b) => a.code.localeCompare(b.code));
    return { period, existing: true, rows, totals: this.totals(rows) };
  }

  /** Số liệu kê khai thuế TNCN từ các bảng lương đã chốt trong khoảng tháng: tổng theo chỉ tiêu và từng người. */
  async pit(from: string, to: string) {
    if (!PERIOD.test(from) || !PERIOD.test(to) || from > to) throw new BadRequestException('Chọn khoảng tháng kê khai.');
    const runs = await this.prisma.payrollRun.findMany({
      where: { period: { gte: from, lte: to } }, orderBy: { period: 'asc' }, include: { lines: { include: { employee: { select: { code: true, name: true, taxCode: true } } } } },
    });
    const people = new Map<string, { employeeId: string; code: string; name: string; taxCode: string | null; taxMode: PayrollTaxMode; months: number; gross: number; taxExempt: number; insurance: number; deduction: number; taxable: number; pit: number }>();
    for (const l of runs.flatMap((r) => r.lines)) {
      const key = `${l.employeeId}|${l.taxMode}`; // đổi cách khấu trừ giữa kỳ thì kê thành hai dòng
      const p = people.get(key) ?? { employeeId: l.employeeId, ...l.employee, taxMode: l.taxMode, months: 0, gross: 0, taxExempt: 0, insurance: 0, deduction: 0, taxable: 0, pit: 0 };
      p.months += 1; p.gross += num(l.gross); p.taxExempt += num(l.taxExempt); p.insurance += num(l.bhxhEe) + num(l.bhytEe) + num(l.bhtnEe);
      p.deduction += num(l.deduction); p.taxable += num(l.taxable); p.pit += num(l.pit);
      people.set(key, p);
    }
    const rows = [...people.values()].sort((a, b) => a.code.localeCompare(b.code));
    const side = (list: typeof rows) => {
      const s = (f: (r: (typeof rows)[number]) => number) => list.reduce((t, r) => t + f(r), 0);
      const withheld = list.filter((r) => r.pit > 0);
      return {
        people: new Set(list.map((r) => r.employeeId)).size, income: s((r) => r.gross - r.taxExempt), taxExempt: s((r) => r.taxExempt), pit: s((r) => r.pit),
        withheldPeople: new Set(withheld.map((r) => r.employeeId)).size, withheldIncome: withheld.reduce((t, r) => t + r.gross - r.taxExempt, 0),
        withheldTaxable: withheld.reduce((t, r) => t + r.taxable, 0),
      };
    };
    return {
      from, to, periods: runs.map((r) => r.period), rows,
      contract: side(rows.filter((r) => r.taxMode === 'LUY_TIEN')), casual: side(rows.filter((r) => r.taxMode === 'KHAU_TRU')), total: side(rows),
    };
  }

  /** Quyết toán thuế TNCN cả năm (05/QTT-TNCN): từng người có hợp đồng, người thời vụ và người phụ thuộc được giảm trừ. */
  async pitYear(year: number) {
    if (year < 2000 || year > 2100) throw new BadRequestException('Chọn năm quyết toán.');
    const [data, params, granted] = await Promise.all([
      this.pit(`${year}-01`, `${year}-12`), this.loadParams(this.prisma, `${year}-12`),
      this.prisma.pitAuthorization.findMany({ where: { year }, select: { employeeId: true } }),
    ]);
    const authorized = new Set(granted.map((g) => g.employeeId));
    const staff = new Map((await this.prisma.employee.findMany({
      where: { id: { in: data.rows.map((r) => r.employeeId) } }, select: { id: true, dependents: true, dependentList: { orderBy: { birthDate: 'asc' } } },
    })).map((e) => [e.id, e]));
    const contract = data.rows.filter((r) => r.taxMode === 'LUY_TIEN').map((r) => {
      const e = staff.get(r.employeeId)!;
      const dependents = e.dependentList.flatMap((d) => {
        const m = monthsInYear(d.fromMonth, d.toMonth, year);
        return m.months ? [{ name: d.name, birthDate: toDay(d.birthDate)!, taxCode: d.taxCode, relation: d.relation, ...m }] : [];
      });
      const income = r.gross - r.taxExempt;
      const isAuthorized = authorized.has(r.employeeId);
      return {
        employeeId: r.employeeId, code: r.code, name: r.name, taxCode: r.taxCode, months: r.months, income, taxExempt: r.taxExempt, insurance: r.insurance, withheld: r.pit,
        authorized: isAuthorized, dependents,
        // Bảng lương đã trừ người phụ thuộc theo số nhập tay, chưa có tên để kê ở phụ lục 05-3.
        missingDependents: !e.dependentList.length && e.dependents > 0,
        ...settlePit({ income, insurance: r.insurance, withheld: r.pit, monthlyDeduction: r.deduction, authorized: isAuthorized, dependentMonths: dependents.reduce((s, d) => s + d.months, 0) }, params),
      };
    });
    const casual = data.rows.filter((r) => r.taxMode === 'KHAU_TRU').map((r) => ({
      employeeId: r.employeeId, code: r.code, name: r.name, taxCode: r.taxCode, months: r.months, income: r.gross - r.taxExempt, taxExempt: r.taxExempt, withheld: r.pit,
    }));
    const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
    return { year, waiver: PIT_WAIVER, people: data.total.people, missingPeriods: months.filter((m) => !data.periods.includes(m)), contract, casual };
  }

  async setPitAuthorization(year: number, dto: PitAuthorizationDto) {
    const ids = [...new Set(dto.employeeIds)];
    await this.prisma.$transaction(async (tx) => {
      const known = await tx.employee.findMany({ where: { id: { in: ids } }, select: { code: true, name: true } });
      if (known.length !== ids.length) throw new NotFoundException('Không tìm thấy nhân viên.');
      if (dto.authorized) await tx.pitAuthorization.createMany({ data: ids.map((employeeId) => ({ year, employeeId })), skipDuplicates: true });
      else await tx.pitAuthorization.deleteMany({ where: { year, employeeId: { in: ids } } });
      const who = known.length > 3 ? `${known.length} nhân viên` : known.map((e) => `${e.code} ${e.name}`).join(', ');
      await this.audit.log(tx, { action: 'payroll.pit_authorize', entityType: 'PitAuthorization', entityId: String(year), summary: `${dto.authorized ? 'Ghi nhận' : 'Bỏ'} uỷ quyền quyết toán thuế TNCN năm ${year}: ${who}` });
    });
    return this.pitYear(year);
  }

  /** Huỷ bảng lương để tính lại: đảo bút toán đã ghi, xoá bảng lương (nhật ký hoạt động vẫn giữ dấu vết). */
  async cancel(period: string, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PayrollRun" WHERE "period" = ${period} FOR UPDATE`;
      const run = await tx.payrollRun.findUnique({ where: { period }, include: { payments: { where: { isCancelled: false }, select: { voucher: { select: { code: true } } } } } });
      if (!run) throw new NotFoundException('Không có bảng lương của kỳ này.');
      if (run.payments.length) throw new BadRequestException(`Kỳ ${period} đã chi lương (${run.payments.map((p) => p.voucher.code).join(', ')}): huỷ lần chi lương trước.`);
      const reversed = await this.ledger.reverseEntriesFor(tx, 'PayrollRun', run.id, {
        date: toDay(run.date)!, createdById: user.id, description: `Huỷ bảng lương kỳ ${period}`,
      });
      await tx.payrollRun.delete({ where: { id: run.id } });
      await this.audit.log(tx, {
        action: 'payroll.cancel', entityType: 'PayrollRun', entityId: run.id, entityCode: period,
        summary: `Huỷ bảng lương ${period}${reversed ? ` (đảo ${reversed} bút toán)` : ''}`,
      });
      return { ok: true, period, reversed };
    });
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/employees')
export class EmployeesController {
  constructor(private readonly svc: PayrollService) {}

  @RequirePermissions('accounting.payroll')
  @Get()
  list() {
    return this.svc.employees();
  }

  @RequirePermissions('accounting.payroll')
  @Post()
  create(@Body() dto: EmployeeDto) {
    return this.svc.createEmployee(dto);
  }

  @RequirePermissions('accounting.payroll')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: EmployeeUpdateDto) {
    return this.svc.updateEmployee(id, dto);
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/payroll')
export class PayrollController {
  constructor(private readonly svc: PayrollService) {}

  @RequirePermissions('accounting.payroll')
  @Get('settings')
  settings(@Query('period') period?: string) {
    return this.svc.settings(period || undefined);
  }

  @RequirePermissions('accounting.payroll')
  @Get('settings/versions')
  settingsVersions() {
    return this.svc.settingsVersions();
  }

  @RequirePermissions('accounting.payroll')
  @Delete('settings/:effectiveFrom')
  removeSettings(@Param('effectiveFrom') effectiveFrom: string) {
    return this.svc.removeSettings(effectiveFrom);
  }

  @RequirePermissions('accounting.payroll')
  @Post('settings')
  @HttpCode(HttpStatus.OK)
  setSettings(@Body() dto: PayrollSettingsDto) {
    return this.svc.setSettings(dto);
  }

  @RequirePermissions('accounting.payroll')
  @Post('preview')
  @HttpCode(HttpStatus.OK)
  preview(@Body() dto: PayrollPeriodDto) {
    return this.svc.preview(dto);
  }

  @RequirePermissions('accounting.payroll')
  @Post('run')
  run(@Body() dto: PayrollPeriodDto, @CurrentUser() user: AuthUser) {
    return this.svc.run(dto, user);
  }

  @RequirePermissions('accounting.payroll')
  @Get('pit')
  pit(@Query('from') from = '', @Query('to') to = '') {
    return this.svc.pit(from, to);
  }

  @RequirePermissions('accounting.payroll')
  @Get('pit-year/:year')
  pitYear(@Param('year', ParseIntPipe) year: number) {
    return this.svc.pitYear(year);
  }

  @RequirePermissions('accounting.payroll')
  @Post('pit-year/:year/authorizations')
  @HttpCode(HttpStatus.OK)
  setPitAuthorization(@Param('year', ParseIntPipe) year: number, @Body() dto: PitAuthorizationDto) {
    return this.svc.setPitAuthorization(year, dto);
  }

  @RequirePermissions('accounting.payroll')
  @Get('runs')
  runs() {
    return this.svc.runs();
  }

  @RequirePermissions('accounting.payroll')
  @Get('runs/:period')
  runDetail(@Param('period') period: string) {
    return this.svc.runDetail(period);
  }

  @RequirePermissions('accounting.payroll')
  @Post('runs/:period/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('period') period: string, @CurrentUser() user: AuthUser) {
    return this.svc.cancel(period, user);
  }
}
