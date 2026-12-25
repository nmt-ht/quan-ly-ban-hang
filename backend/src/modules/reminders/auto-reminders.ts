import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit, Post, Put, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { randomUUID } from 'node:crypto';
import type { ReminderSettings } from '@prisma/client';
import { AuditService } from '../../audit/audit.service.js';
import { vnd } from '../../audit/audit.diff.js';
import type { AuthUser } from '../../auth/auth.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { CurrentUser, RequirePermissions } from '../../auth/permissions.decorator.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { seal, unseal } from '../../common/company-secret.js';
import { OptionalText, Text } from '../../common/dto.js';
import { fromDay, toDay, vnDay } from '../../common/text.js';
import { PlatformDbService } from '../../platform/platform-db.service.js';
import { PlatformModule } from '../../platform/platform.module.js';
import { multiTenant } from '../../platform/secret-box.js';
import { TenantClientsService } from '../../platform/tenant-clients.service.js';
import { runInTenant } from '../../platform/tenant.context.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MailModule, MailService } from '../mail/mail.module.js';
import { ReceivablesService } from '../sales/receivables.service.js';
import { SalesModule } from '../sales/sales.module.js';
import { DEFAULT_SMS, FIELDS, candidates, fill, mobileOf, plainText, type AutoChannel, type Candidate, type LastReminder, type Values } from './auto-reminder.rules.js';
import { sendMessage, type OutMessage, type ProviderAccount, type SendResult } from './message-provider.js';

export class ZaloParamDto {
  @Text(60) key!: string;
  @IsIn(Object.keys(FIELDS), { message: 'Trường dữ liệu của mẫu Zalo không hợp lệ' }) field!: keyof typeof FIELDS;
}

export class ReminderSettingsDto {
  @IsBoolean() enabled!: boolean;
  @IsIn(['EMAIL', 'SMS', 'ZALO'], { message: 'Kênh gửi không hợp lệ' }) channel!: AutoChannel;
  @IsInt() @Min(8, { message: 'Giờ gửi từ 8 đến 19' }) @Max(19, { message: 'Giờ gửi từ 8 đến 19' }) sendHour!: number;
  @IsBoolean() skipSunday!: boolean;
  @IsInt() @Min(0) @Max(30, { message: 'Nhắc trước hạn tối đa 30 ngày' }) daysBefore!: number;
  @IsInt() @Min(1, { message: 'Khoảng cách giữa hai lần nhắc ít nhất 1 ngày' }) @Max(90) everyDays!: number;
  @IsNumber() @Min(0) minAmount!: number;
  @IsArray() @ArrayMaxSize(5000) @IsString({ each: true }) excluded!: string[];
  @OptionalText(500) smsTemplate?: string;
  @OptionalText(200) apiKey?: string;
  /** Chỉ ghi: vắng = giữ giá trị đang lưu, "" = xoá. */
  @IsOptional() @IsString() @MaxLength(300) secretKey?: string;
  @OptionalText(30) brandname?: string;
  @OptionalText(40) oaId?: string;
  @OptionalText(40) templateId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ZaloParamDto) zaloParams?: ZaloParamDto[];
  @IsBoolean() sandbox!: boolean;
}

export class TestReminderDto {
  @Matches(/^[0-9+ .()-]{9,20}$/, { message: 'Số điện thoại không hợp lệ' }) phone!: string;
}

const SKIP_LABEL = { EXCLUDED: 'Không nhắc tự động', NO_CONTACT: 'Thiếu địa chỉ nhận', RECENT: 'Mới nhắc gần đây', PROMISED: 'Đang chờ ngày hẹn trả' } as const;
const CHANNEL: Record<AutoChannel, string> = { EMAIL: 'email', SMS: 'SMS', ZALO: 'Zalo' };
/** Một lượt gửi nhiều nhất bằng này; khách còn lại gửi ở lượt hôm sau. */
const MAX_PER_RUN = 300;
const SYSTEM = { id: null, name: 'Hệ thống' };

type ZaloParam = { key: string; field: keyof typeof FIELDS };

/** Nhắc nợ tự động: mỗi ngày một lượt, tới khách quá hạn hoặc sắp đến hạn, qua email của doanh nghiệp hoặc SMS, Zalo của nhà cung cấp. */
@Injectable()
export class AutoRemindersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receivables: ReceivablesService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
  ) {}

  private async row(): Promise<ReminderSettings> {
    return (await this.prisma.reminderSettings.findUnique({ where: { id: 1 } })) ?? (await this.prisma.reminderSettings.create({ data: { id: 1 } }));
  }

  private account(s: ReminderSettings): ProviderAccount | null {
    const secretKey = s.secretSealed ? unseal(s.secretSealed) : null;
    return s.apiKey && secretKey ? { apiKey: s.apiKey, secretKey, sandbox: s.sandbox } : null;
  }

  /** Còn thiếu gì để gửi được qua kênh đang chọn; null = đủ. */
  private async missing(s: ReminderSettings): Promise<string | null> {
    if (s.channel === 'EMAIL') return (await this.mail.settings()).ready ? null : 'Chưa thiết lập email gửi đi (Hệ thống › Email gửi đi).';
    if (!this.account(s)) return 'Chưa nhập API Key và Secret Key của nhà cung cấp.';
    if (s.channel === 'SMS') return s.brandname ? null : 'Chưa nhập Brandname.';
    return !s.oaId || !s.templateId ? 'Chưa nhập mã OA và mã mẫu tin Zalo.' : null;
  }

  async settings() {
    const s = await this.row();
    const { secretSealed, lastRunDay, id: _id, ...rest } = s;
    return {
      ...rest, minAmount: s.minAmount.toNumber(), lastRunDay: toDay(lastRunDay), hasSecret: !!secretSealed, secretReadable: !secretSealed || unseal(secretSealed) !== null,
      smsTemplate: s.smsTemplate ?? DEFAULT_SMS, fields: FIELDS, missing: await this.missing(s),
    };
  }

  async save(dto: ReminderSettingsDto, user: AuthUser) {
    const before = await this.row();
    const { secretKey, zaloParams, ...rest } = dto;
    const data = {
      ...rest, excluded: [...new Set(dto.excluded)], smsTemplate: dto.smsTemplate ?? null, apiKey: dto.apiKey ?? null, brandname: dto.brandname ?? null, oaId: dto.oaId ?? null, templateId: dto.templateId ?? null,
      zaloParams: (zaloParams ?? []).map((p) => ({ key: p.key, field: p.field })),
      secretSealed: secretKey === undefined ? before.secretSealed : secretKey === '' ? null : seal(secretKey),
    };
    if (dto.enabled) {
      const missing = await this.missing({ ...before, ...data, minAmount: before.minAmount } as ReminderSettings);
      if (missing) throw new BadRequestException(`Chưa bật được nhắc nợ tự động. ${missing}`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.reminderSettings.update({ where: { id: 1 }, data });
      await this.audit.log(tx, {
        action: 'debt.auto_remind_settings', entityType: 'ReminderSettings', entityId: '1',
        summary: `${dto.enabled ? 'Bật' : 'Tắt'} nhắc nợ tự động qua ${CHANNEL[dto.channel]}, ${dto.sendHour} giờ, nhắc lại sau ${dto.everyDays} ngày${secretKey !== undefined ? ', đổi Secret Key' : ''}`,
        actor: { id: user.id, name: user.name },
      });
    });
    return this.settings();
  }

  /** Bỏ hoặc cho nhắc lại một khách, không phải mở thiết lập. */
  async exclude(customerId: string, excluded: boolean, user: AuthUser) {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { code: true, name: true } });
    if (!c) throw new BadRequestException('Khách hàng không tồn tại');
    const s = await this.row();
    const list = s.excluded.filter((id) => id !== customerId);
    await this.prisma.$transaction(async (tx) => {
      await tx.reminderSettings.update({ where: { id: 1 }, data: { excluded: excluded ? [...list, customerId] : list } });
      await this.audit.log(tx, { action: 'debt.auto_remind_settings', entityType: 'Customer', entityId: customerId, entityCode: c.code, summary: `${excluded ? 'Không nhắc nợ tự động' : 'Cho nhắc nợ tự động lại'} ${c.code} · ${c.name}`, actor: { id: user.id, name: user.name } });
    });
    return { ok: true };
  }

  private async due(s: ReminderSettings, today: string): Promise<Candidate[]> {
    const [rows, customers, reminders] = await Promise.all([
      this.receivables.rows(today),
      this.prisma.customer.findMany({ select: { id: true, code: true, name: true, companyName: true, phone: true, email: true, isActive: true } }),
      this.prisma.debtReminder.findMany({ orderBy: { createdAt: 'desc' }, distinct: ['customerId'], select: { customerId: true, createdAt: true, promisedDate: true } }),
    ]);
    const contacts = new Map(customers.map((c) => [c.id, { ...c, name: c.companyName || c.name }]));
    const last = new Map<string, LastReminder>(reminders.map((r) => [r.customerId, { day: vnDay(r.createdAt), promisedDate: toDay(r.promisedDate) }]));
    return candidates(rows, contacts, last, { channel: s.channel as AutoChannel, daysBefore: s.daysBefore, everyDays: s.everyDays, minAmount: s.minAmount.toNumber(), excluded: s.excluded }, today);
  }

  private async composer(s: ReminderSettings, today: string) {
    const company = await this.prisma.companyInfo.findUnique({ where: { id: 1 }, select: { name: true, phone: true } });
    const template = s.channel === 'EMAIL' ? (await this.mail.templates()).items.find((t) => t.kind === 'debt_reminder')! : null;
    const show = (d: string | null) => (d ? d.split('-').reverse().join('/') : '');
    return (c: Pick<Candidate, 'customer' | 'balance' | 'overdue' | 'due'>) => {
      const values: Values = {
        ten_khach: c.customer.name, ma_khach: c.customer.code, so_du: vnd(c.balance), qua_han: vnd(c.overdue), han: show(c.due), ngay: show(today),
        ten_cong_ty: company?.name ?? '', dien_thoai: company?.phone ?? '', nguoi_gui: 'Bộ phận kế toán',
      };
      if (template) return { subject: fill(template.subject, values), content: fill(template.body, values), params: [] };
      if (s.channel === 'SMS') return { subject: '', content: plainText(fill(s.smsTemplate ?? DEFAULT_SMS, values)), params: [] };
      const params = (s.zaloParams as unknown as ZaloParam[]).map((p) => ({ key: p.key, value: values[p.field] }));
      return { subject: '', content: params.map((p) => `${p.key}: ${p.value}`).join('\n'), params };
    };
  }

  /** Hôm nay ai được nhắc, ai chưa và vì sao, kèm nội dung sẽ gửi. */
  async preview() {
    const s = await this.row();
    const today = vnDay();
    const compose = await this.composer(s, today);
    const list = await this.due(s, today);
    return {
      channel: s.channel, missing: await this.missing(s),
      rows: list.map((c) => ({
        customerId: c.customer.id, customerCode: c.customer.code, customerName: c.customer.name, balance: c.balance, overdue: c.overdue, due: c.due, to: c.to,
        skip: c.skip, skipLabel: c.skip ? SKIP_LABEL[c.skip] : null, content: compose(c).content,
      })),
    };
  }

  async log() {
    const rows = await this.prisma.reminderMessage.findMany({ orderBy: { at: 'desc' }, take: 300, include: { customer: { select: { code: true, name: true, companyName: true } } } });
    return rows.map(({ customer, claimKey: _k, day, ...r }) => ({ ...r, day: toDay(day), customerCode: customer?.code ?? null, customerName: customer ? customer.companyName || customer.name : 'Tin thử' }));
  }

  private deliver(s: ReminderSettings, to: string, requestId: string, m: { content: string; params: { key: string; value: string }[] }): Promise<SendResult> {
    const out: OutMessage = s.channel === 'SMS'
      ? { channel: 'SMS', phone: to, requestId, brandname: s.brandname!, content: m.content }
      : { channel: 'ZALO', phone: to, requestId, oaId: s.oaId!, templateId: s.templateId!, params: m.params };
    return sendMessage(this.account(s)!, out);
  }

  /**
   * Gửi cho mọi khách đến lượt. Mỗi khách giữ chỗ trước bằng claimKey (ngày + khách) rồi mới gửi, nên hai lượt chạy cùng lúc hay bấm hai lần
   * không gửi trùng; máy chủ dừng giữa chừng thì dòng còn SENDING và khách đó không bị nhắc lần hai trong ngày.
   */
  async run(user: AuthUser | null) {
    const s = await this.row();
    const missing = await this.missing(s);
    if (missing) throw new BadRequestException(missing);
    const today = vnDay();
    const ready = (await this.due(s, today)).filter((c) => !c.skip);
    const compose = await this.composer(s, today);
    const result = { sent: 0, failed: 0, left: Math.max(0, ready.length - MAX_PER_RUN) };
    for (const c of ready.slice(0, MAX_PER_RUN)) {
      const m = compose(c);
      const id = randomUUID();
      const claimed = await this.prisma.reminderMessage.createMany({
        data: [{ id, day: fromDay(today)!, customerId: c.customer.id, channel: s.channel, to: c.to!, content: m.content, balance: c.balance, overdue: c.overdue, status: 'SENDING', claimKey: `${today}:${c.customer.id}`, sentByName: user?.name ?? 'Tự động' }],
        skipDuplicates: true,
      });
      if (!claimed.count) continue;
      const r: SendResult = s.channel === 'EMAIL'
        ? await this.mail.sendAutomatic({ docId: c.customer.id, docCode: c.customer.code, to: c.to!, subject: m.subject, body: m.content }, user ?? SYSTEM)
        : await this.deliver(s, c.to!, id, m);
      // Chạy thử (Sandbox) thì khách không nhận được gì, nên không tính là đã nhắc. Tin hỏng cũng trả chỗ để sửa xong gửi lại được ngay.
      const trial = s.sandbox && s.channel !== 'EMAIL';
      const free = r.ok ? trial : !r.unsure;
      await this.prisma.$transaction(async (tx) => {
        await tx.reminderMessage.update({ where: { id }, data: { ...(r.ok ? { status: 'SENT', providerId: r.id } : { status: 'FAILED', error: r.error }), ...(free ? { claimKey: null } : {}) } });
        if (r.ok && !trial) {
          await tx.debtReminder.create({ data: { customerId: c.customer.id, channel: s.channel as AutoChannel, note: 'Nhắc tự động', balance: c.balance, overdue: c.overdue, createdById: user?.id ?? null } });
        }
      });
      if (r.ok) result.sent++; else result.failed++;
    }
    await this.audit.log(this.prisma, {
      action: 'debt.auto_remind', entityType: 'ReminderSettings', entityId: '1',
      summary: `Nhắc nợ tự động qua ${CHANNEL[s.channel as AutoChannel]}: gửi ${result.sent}, lỗi ${result.failed}${result.left ? `, còn ${result.left} khách chờ lượt sau` : ''}`,
      actor: user ? { id: user.id, name: user.name } : SYSTEM,
    });
    return result;
  }

  /** Gửi một tin mẫu tới số của mình để thử tài khoản nhà cung cấp. */
  async test(dto: TestReminderDto, user: AuthUser) {
    const s = await this.row();
    if (s.channel === 'EMAIL') throw new BadRequestException('Thử email ở Hệ thống › Email gửi đi.');
    const missing = await this.missing(s);
    if (missing) throw new BadRequestException(missing);
    const phone = mobileOf(dto.phone);
    if (!phone) throw new BadRequestException('Nhập số di động 10 chữ số.');
    const today = vnDay();
    const m = (await this.composer(s, today))({ customer: { id: '', code: 'KH0000001', name: 'Khách hàng mẫu', phone, email: null, isActive: true }, balance: 1_500_000, overdue: 500_000, due: today });
    const id = randomUUID();
    const r = await this.deliver(s, phone, id, m);
    await this.prisma.$transaction(async (tx) => {
      await tx.reminderMessage.create({ data: { id, day: fromDay(today)!, channel: s.channel, to: phone, content: m.content, balance: 0, overdue: 0, status: r.ok ? 'SENT' : 'FAILED', providerId: r.ok ? r.id : null, error: r.ok ? null : r.error, sentByName: user.name } });
      await this.audit.log(tx, { action: 'debt.auto_remind_test', entityType: 'ReminderSettings', entityId: '1', summary: `Gửi thử tin nhắc nợ qua ${CHANNEL[s.channel as AutoChannel]}: ${r.ok ? 'nhà cung cấp đã nhận' : r.error}`, actor: { id: user.id, name: user.name } });
    });
    if (!r.ok) throw new BadRequestException(r.error);
    return { ok: true, sandbox: s.sandbox };
  }

  /** Lượt hằng ngày: đúng giờ đã đặt trở đi, một lần mỗi ngày dù có nhiều máy chủ. Trả về false khi chưa tới lượt. */
  async daily(now = new Date()): Promise<boolean> {
    const s = await this.prisma.reminderSettings.findUnique({ where: { id: 1 } });
    if (!s?.enabled) return false;
    const vn = new Date(now.getTime() + 7 * 3_600_000);
    if (vn.getUTCHours() < s.sendHour || vn.getUTCHours() >= 20 || (s.skipSunday && vn.getUTCDay() === 0)) return false;
    const day = fromDay(vn.toISOString().slice(0, 10))!;
    const mine = await this.prisma.reminderSettings.updateMany({ where: { id: 1, enabled: true, OR: [{ lastRunDay: null }, { lastRunDay: { lt: day } }] }, data: { lastRunDay: day } });
    if (!mine.count) return false;
    await this.run(null);
    return true;
  }
}

/** Năm phút xem một lần đã tới giờ gửi của từng doanh nghiệp chưa. REMINDER_POLL_MS đổi chu kỳ (0 = tắt). */
@Injectable()
export class AutoReminderClock implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('AutoReminders');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly reminders: AutoRemindersService, private readonly platform: PlatformDbService, private readonly clients: TenantClientsService) {}

  onModuleInit() {
    const every = Number(process.env.REMINDER_POLL_MS ?? 300_000);
    if (!every || process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.tick(), every);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      if (!multiTenant()) return await this.one('');
      for (const t of this.platform.list().filter((x) => x.status === 'ACTIVE')) {
        const url = this.platform.find(t.code)?.databaseUrl;
        if (url) await this.one(t.code, () => this.clients.get(t.code, url).then((client) => runInTenant({ code: t.code, client }, () => this.reminders.daily())));
      }
    } finally {
      this.running = false;
    }
  }

  private async one(code: string, run: () => Promise<unknown> = () => this.reminders.daily()): Promise<void> {
    try {
      await run();
    } catch (e) {
      this.logger.warn(`${code ? `${code}: ` : ''}${(e as Error).message}`);
    }
  }
}

export class ExcludeDto {
  @Text(60) customerId!: string;
  @IsBoolean() excluded!: boolean;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('auto-reminders')
export class AutoRemindersController {
  constructor(private readonly reminders: AutoRemindersService) {}

  @RequirePermissions('company.update')
  @Get('settings')
  settings() { return this.reminders.settings(); }

  @RequirePermissions('company.update')
  @Put('settings')
  save(@Body() dto: ReminderSettingsDto, @CurrentUser() user: AuthUser) { return this.reminders.save(dto, user); }

  @RequirePermissions('company.update')
  @Post('test')
  @HttpCode(HttpStatus.OK)
  test(@Body() dto: TestReminderDto, @CurrentUser() user: AuthUser) { return this.reminders.test(dto, user); }

  @RequirePermissions('debt.remind')
  @Get('preview')
  preview() { return this.reminders.preview(); }

  @RequirePermissions('debt.remind')
  @Get('log')
  log() { return this.reminders.log(); }

  @RequirePermissions('debt.remind')
  @Post('exclude')
  @HttpCode(HttpStatus.OK)
  exclude(@Body() dto: ExcludeDto, @CurrentUser() user: AuthUser) { return this.reminders.exclude(dto.customerId, dto.excluded, user); }

  @RequirePermissions('debt.remind')
  @Post('run')
  @HttpCode(HttpStatus.OK)
  run(@CurrentUser() user: AuthUser) { return this.reminders.run(user); }
}

@Module({ imports: [SalesModule, MailModule, PlatformModule], controllers: [AutoRemindersController], providers: [AutoRemindersService, AutoReminderClock] })
export class AutoRemindersModule {}
