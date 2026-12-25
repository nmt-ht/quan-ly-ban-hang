/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { errorText } from '../../../core/api/api.service';
import { ToastService } from '../../../core/services/toast.service';
import { NavIconComponent } from '../../../layout/nav-icon/nav-icon.component';
import { MoneyInputDirective } from '../../../shared/money-input.directive';
import { AutoRemindersService, AutoSettings } from './auto-reminders.service';

/** Thiết lập nhắc nợ tự động: lịch, kênh gửi, tài khoản nhà cung cấp và mẫu tin. */
@Component({
  selector: 'app-reminder-settings',
  standalone: true,
  imports: [FormsModule, MoneyInputDirective, NavIconComponent, RouterLink],
  template: `
    @if (s(); as v) {
      <section class="card section-block" aria-labelledby="nr-when">
        <h2 id="nr-when" class="form-section-title">Lịch nhắc</h2>
        <label class="check-line nr-on"><input type="checkbox" [ngModel]="v.enabled" (ngModelChange)="patch({ enabled: $event })" /> Tự gửi mỗi ngày</label>
        <div class="form-grid-3">
          <div class="field"><label for="nr-hour">Giờ gửi</label>
            <select id="nr-hour" [ngModel]="v.sendHour" (ngModelChange)="patch({ sendHour: +$event })">@for (h of hours; track h) { <option [ngValue]="h">{{ h }} giờ</option> }</select></div>
          <div class="field"><label for="nr-every">Nhắc lại sau (ngày)</label><input id="nr-every" type="number" min="1" max="90" class="num" [ngModel]="v.everyDays" (ngModelChange)="patch({ everyDays: +$event })" /></div>
          <div class="field"><label for="nr-before">Nhắc trước hạn (ngày)</label><input id="nr-before" type="number" min="0" max="30" class="num" [ngModel]="v.daysBefore" (ngModelChange)="patch({ daysBefore: +$event })" /><span class="hint">0 là chỉ nhắc khi đã quá hạn.</span></div>
          <div class="field"><label for="nr-min">Bỏ qua khách nợ dưới</label><input id="nr-min" type="text" appMoney class="num" placeholder="0" [ngModel]="v.minAmount || null" (ngModelChange)="patch({ minAmount: $event ?? 0 })" /></div>
        </div>
        <label class="check-line"><input type="checkbox" [ngModel]="v.skipSunday" (ngModelChange)="patch({ skipSunday: $event })" /> Không gửi Chủ nhật</label>
      </section>
      <section class="card section-block" aria-labelledby="nr-how">
        <h2 id="nr-how" class="form-section-title">Kênh gửi</h2>
        <div class="segmented" role="group" aria-label="Kênh gửi">
          <button type="button" [attr.aria-pressed]="v.channel === 'EMAIL'" (click)="patch({ channel: 'EMAIL' })">Email</button>
          <button type="button" [attr.aria-pressed]="v.channel === 'SMS'" (click)="patch({ channel: 'SMS' })">SMS</button>
          <button type="button" [attr.aria-pressed]="v.channel === 'ZALO'" (click)="patch({ channel: 'ZALO' })">Zalo</button>
        </div>
        @if (v.channel === 'EMAIL') {
          <p class="hint">Gửi từ hộp thư ở <a class="code-link" routerLink="/thiet-lap/email">Email gửi đi</a>, theo mẫu "Nhắc nợ" ở đó.</p>
        } @else {
          <p class="hint">Gửi qua eSMS. Cần tài khoản eSMS đã đăng ký {{ v.channel === 'SMS' ? 'Brandname và mẫu tin chăm sóc khách hàng' : 'Zalo OA và mẫu tin ZNS' }}. Phí tin nhắn trả cho eSMS.</p>
          <div class="form-grid-3">
            <div class="field"><label for="nr-key">API Key <span class="required-mark">*</span></label><input id="nr-key" type="text" autocomplete="off" [ngModel]="v.apiKey ?? ''" (ngModelChange)="patch({ apiKey: $event })" /></div>
            <div class="field"><label for="nr-secret">Secret Key <span class="required-mark">*</span></label><input id="nr-secret" type="password" autocomplete="new-password" [placeholder]="v.hasSecret ? 'Đã lưu, nhập để đổi' : ''" [ngModel]="secret()" (ngModelChange)="secret.set($event)" />
              @if (!v.secretReadable) { <span class="hint text-danger">Khoá đã lưu không đọc được nữa, nhập lại.</span> }</div>
            @if (v.channel === 'SMS') {
              <div class="field"><label for="nr-brand">Brandname <span class="required-mark">*</span></label><input id="nr-brand" type="text" maxlength="30" [ngModel]="v.brandname ?? ''" (ngModelChange)="patch({ brandname: $event })" /></div>
              <div class="field span-3"><label for="nr-sms">Nội dung tin</label><textarea id="nr-sms" rows="3" maxlength="500" [ngModel]="v.smsTemplate" (ngModelChange)="patch({ smsTemplate: $event })"></textarea>
                <span class="hint">Phải khớp mẫu đã đăng ký với nhà mạng. Tin gửi không dấu. Dùng được: {{ fieldCodes() }}</span></div>
            } @else {
              <div class="field"><label for="nr-oa">Mã Zalo OA <span class="required-mark">*</span></label><input id="nr-oa" type="text" class="num" maxlength="40" [ngModel]="v.oaId ?? ''" (ngModelChange)="patch({ oaId: $event })" /></div>
              <div class="field"><label for="nr-temp">Mã mẫu tin <span class="required-mark">*</span></label><input id="nr-temp" type="text" class="num" maxlength="40" [ngModel]="v.templateId ?? ''" (ngModelChange)="patch({ templateId: $event })" /></div>
            }
          </div>
          @if (v.channel === 'ZALO') {
            <h3 class="form-section-title">Trường trong mẫu Zalo</h3>
            @for (p of v.zaloParams; track $index; let i = $index) {
              <div class="form-grid-3">
                <div class="field"><label [for]="'nr-pk' + i">Tên trường ở mẫu</label><input [id]="'nr-pk' + i" type="text" maxlength="60" placeholder="VD: customer_name" [ngModel]="p.key" (ngModelChange)="setParam(i, { key: $event })" /></div>
                <div class="field"><label [for]="'nr-pf' + i">Lấy từ</label><select [id]="'nr-pf' + i" [ngModel]="p.field" (ngModelChange)="setParam(i, { field: $event })">@for (f of fields(); track f.code) { <option [value]="f.code">{{ f.label }}</option> }</select></div>
                <div class="field nr-remove"><button type="button" class="btn btn-danger-ghost" (click)="removeParam(i)">Bỏ trường</button></div>
              </div>
            }
            <button type="button" class="btn" (click)="addParam()"><app-nav-icon name="plus" />Thêm trường</button>
          }
          <label class="check-line"><input type="checkbox" [ngModel]="v.sandbox" (ngModelChange)="patch({ sandbox: $event })" /> Chạy thử: eSMS nhận yêu cầu nhưng không gửi tới khách, không tính phí</label>
        }
      </section>
      <div class="form-actions-bar">
        <span class="hint" role="status">{{ dirty() ? 'Có thay đổi chưa lưu' : v.missing || 'Đã đủ thiết lập' }}</span>
        <div class="form-actions">
          @if (v.channel !== 'EMAIL') {
            <input type="text" inputmode="tel" class="num nr-phone" aria-label="Số điện thoại nhận tin thử" placeholder="Số nhận tin thử" [ngModel]="phone()" (ngModelChange)="phone.set($event)" />
            <button type="button" class="btn" [disabled]="busy() || dirty() || !phone().trim()" (click)="test()">Gửi thử</button>
          }
          <button type="button" class="btn btn-primary" [disabled]="busy() || !dirty()" (click)="save()"><app-nav-icon name="check" />Lưu thiết lập</button>
        </div>
      </div>
    } @else { <p class="subtitle" role="status">Đang tải…</p> }
  `,
  styles: [`.nr-on { margin-bottom: var(--space-sm); } .nr-phone { width: 11rem; } .nr-remove { justify-content: end; align-items: start; }`],
})
export class ReminderSettingsComponent {
  readonly saved = output<void>();
  private readonly svc = inject(AutoRemindersService);
  private readonly toast = inject(ToastService);
  readonly hours = Array.from({ length: 12 }, (_, i) => i + 8);
  readonly s = signal<AutoSettings | null>(null);
  readonly secret = signal('');
  readonly phone = signal('');
  readonly busy = signal(false);
  private readonly edited = signal(false);
  readonly dirty = computed(() => this.edited() || !!this.secret());
  readonly fields = computed(() => Object.entries(this.s()?.fields ?? {}).map(([code, label]) => ({ code, label })));
  readonly fieldCodes = computed(() => this.fields().map((f) => `{${f.code}}`).join(', '));

  constructor() { this.svc.settings().then((s) => this.s.set(s)).catch((e) => this.toast.error(errorText(e))); }

  patch(p: Partial<AutoSettings>) { this.s.update((s) => (s ? { ...s, ...p } : s)); this.edited.set(true); }
  setParam(i: number, p: Partial<{ key: string; field: string }>) { this.patch({ zaloParams: this.s()!.zaloParams.map((x, k) => (k === i ? { ...x, ...p } : x)) }); }
  addParam() { this.patch({ zaloParams: [...this.s()!.zaloParams, { key: '', field: 'ten_khach' }] }); }
  removeParam(i: number) { this.patch({ zaloParams: this.s()!.zaloParams.filter((_, k) => k !== i) }); }

  async save() {
    const s = this.s()!;
    this.busy.set(true); this.toast.clear();
    try {
      const text = (v?: string) => v?.trim() || undefined;
      this.s.set(await this.svc.save({
        enabled: s.enabled, channel: s.channel, sendHour: s.sendHour, skipSunday: s.skipSunday, daysBefore: s.daysBefore, everyDays: s.everyDays, minAmount: s.minAmount, excluded: s.excluded, sandbox: s.sandbox,
        smsTemplate: text(s.smsTemplate), apiKey: text(s.apiKey), secretKey: text(this.secret()), brandname: text(s.brandname), oaId: text(s.oaId), templateId: text(s.templateId),
        zaloParams: s.zaloParams.filter((p) => p.key.trim()).map((p) => ({ key: p.key.trim(), field: p.field })),
      }));
      this.secret.set(''); this.edited.set(false);
      this.toast.success(s.enabled ? `Đã lưu. Tin tự gửi lúc ${s.sendHour} giờ mỗi ngày.` : 'Đã lưu, đang tắt gửi tự động.');
      this.saved.emit();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }

  async test() {
    this.busy.set(true); this.toast.clear();
    try {
      const r = await this.svc.test(this.phone().trim());
      this.toast.success(r.sandbox ? 'eSMS đã nhận tin thử. Đang chạy thử nên máy không nhận được tin.' : 'eSMS đã nhận tin thử, xem điện thoại trong ít phút.');
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }
}
