/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { errorText } from '../../../core/api/api.service';
import { AuthService } from '../../../core/services/auth.service';
import { ToastService } from '../../../core/services/toast.service';
import { NavIconComponent } from '../../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../../shared/confirm/confirm.service';
import { DataTableColumn, DataTableComponent } from '../../../shared/data-table/data-table.component';
import { formatVnd } from '../../../shared/format.util';
import { AutoMessage, AutoPreview, AutoRemindersService, AutoRow } from './auto-reminders.service';
import { ReminderSettingsComponent } from './reminder-settings.component';

type Tab = 'today' | 'log' | 'settings';
const CHANNEL = { EMAIL: 'Email', SMS: 'SMS', ZALO: 'Zalo' };
const STATUS = { SENT: 'Đã gửi', FAILED: 'Lỗi', SENDING: 'Chưa rõ kết quả' };

/** /cong-no/nhac-no-tu-dong — hôm nay phần mềm nhắc ai, đã gửi gì, và thiết lập lịch, kênh gửi. */
@Component({
  selector: 'app-auto-reminders',
  standalone: true,
  imports: [DataTableComponent, NavIconComponent, ReminderSettingsComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Nhắc nợ tự động</h1>
        <p class="subtitle">Mỗi ngày nhắc khách quá hạn hoặc sắp đến hạn. Khách vừa được nhắc hoặc đang hẹn trả thì chờ.</p>
      </div>
      @if (tab() === 'today' && ready().length && !data()?.missing) {
        <div class="toolbar"><button type="button" class="btn btn-primary" [disabled]="busy()" (click)="run()"><app-nav-icon name="bell" />{{ busy() ? 'Đang gửi…' : 'Gửi ngay ' + ready().length + ' khách' }}</button></div>
      }
    </div>
    <div class="filters-bar">
      <div class="segmented" role="group" aria-label="Xem">
        <button type="button" [attr.aria-pressed]="tab() === 'today'" (click)="open('today')">Đến lượt hôm nay</button>
        <button type="button" [attr.aria-pressed]="tab() === 'log'" (click)="open('log')">Đã gửi</button>
        @if (canSet) { <button type="button" [attr.aria-pressed]="tab() === 'settings'" (click)="open('settings')">Thiết lập</button> }
      </div>
    </div>
    @switch (tab()) {
      @case ('today') {
        @if (data(); as d) {
          @if (d.missing) { <p class="form-note">Chưa gửi được. {{ d.missing }}</p> }
          <app-data-table [columns]="columns" [rows]="d.rows" [actions]="actions()" emptyTitle="Hôm nay không cần nhắc ai" emptyHint="Khách quá hạn hoặc sắp đến hạn theo thiết lập sẽ hiện ở đây." />
          @if (shown(); as r) {
            <section class="card section-block nr-msg" aria-labelledby="nr-msg">
              <h2 id="nr-msg" class="form-section-title">Tin gửi {{ r.customerName }}</h2>
              <p class="nr-text">{{ r.content }}</p>
              <button type="button" class="btn" (click)="shown.set(null)">Đóng</button>
            </section>
          }
        }
      }
      @case ('log') { <app-data-table [columns]="logColumns" [rows]="messages()" emptyTitle="Chưa gửi tin nào" emptyHint="Mỗi tin đã gửi, kể cả tin thử và tin lỗi, được lưu ở đây." /> }
      @case ('settings') { <app-reminder-settings (saved)="load()" /> }
    }
    <ng-template #actionsTpl let-r>
      <span class="row-actions">
        <button type="button" class="btn row-act-btn" (click)="shown.set(r)">Xem tin</button>
        <button type="button" class="btn row-act-btn" [disabled]="busy()" (click)="toggle(r)">{{ r.skip === 'EXCLUDED' ? 'Cho nhắc lại' : 'Không nhắc' }}</button>
      </span>
    </ng-template>
  `,
  styles: [`.nr-msg { margin-top: var(--space-md); } .nr-text { white-space: pre-line; max-width: 70ch; }`],
})
export class AutoRemindersComponent {
  private readonly svc = inject(AutoRemindersService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  readonly canSet = inject(AuthService).can('company.update');
  private readonly actionsRef = viewChild<TemplateRef<{ $implicit: AutoRow }>>('actionsTpl');
  readonly actions = computed(() => this.actionsRef());
  readonly tab = signal<Tab>('today');
  readonly data = signal<AutoPreview | null>(null);
  readonly messages = signal<AutoMessage[]>([]);
  readonly shown = signal<AutoRow | null>(null);
  readonly busy = signal(false);
  readonly ready = computed(() => this.data()?.rows.filter((r) => !r.skip) ?? []);

  readonly columns: DataTableColumn<AutoRow>[] = [
    { key: 'customerCode', label: 'Mã khách', mono: true },
    { key: 'customerName', label: 'Khách hàng' },
    { key: 'to', label: 'Gửi tới', format: (r) => r.to ?? 'Chưa có', mono: true },
    { key: 'balance', label: 'Còn nợ', align: 'right', format: (r) => formatVnd(r.balance) },
    { key: 'overdue', label: 'Quá hạn', align: 'right', format: (r) => formatVnd(r.overdue) },
    { key: 'skip', label: 'Hôm nay', format: (r) => r.skipLabel ?? 'Sẽ nhắc', badge: (r) => (r.skip ? 'badge-muted' : 'badge-success') },
  ];
  readonly logColumns: DataTableColumn<AutoMessage>[] = [
    { key: 'at', label: 'Lúc', format: (m) => new Date(m.at).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' }), mono: true },
    { key: 'customerName', label: 'Khách hàng' },
    { key: 'channel', label: 'Kênh', format: (m) => CHANNEL[m.channel] },
    { key: 'to', label: 'Gửi tới', mono: true },
    { key: 'status', label: 'Kết quả', format: (m) => STATUS[m.status], badge: (m) => (m.status === 'SENT' ? 'badge-success' : m.status === 'FAILED' ? 'badge-danger' : 'badge-warning') },
    { key: 'error', label: 'Lý do lỗi', format: (m) => m.error ?? '' },
    { key: 'sentByName', label: 'Người gửi' },
  ];

  constructor() { void this.load(); }

  open(tab: Tab) { this.tab.set(tab); if (tab !== 'settings') void this.load(); }

  async load() {
    try {
      if (this.tab() === 'log') this.messages.set(await this.svc.log());
      else this.data.set(await this.svc.preview());
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async toggle(r: AutoRow) {
    this.busy.set(true);
    try { await this.svc.exclude(r.customerId, r.skip !== 'EXCLUDED'); await this.load(); }
    catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }

  async run() {
    const n = this.ready().length;
    if (!(await this.confirm.ask({ title: `Gửi tin nhắc nợ tới ${n} khách?`, message: `Tin gửi ngay qua ${CHANNEL[this.data()!.channel]} và không thu hồi được.`, confirmLabel: 'Gửi' }))) return;
    this.busy.set(true); this.toast.clear();
    try {
      const r = await this.svc.run();
      const text = `Đã gửi ${r.sent} tin.${r.failed ? ` ${r.failed} tin lỗi, xem ở Đã gửi.` : ''}${r.left ? ` Còn ${r.left} khách, bấm gửi tiếp.` : ''}`;
      if (r.failed) this.toast.error(text); else this.toast.success(text);
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }
}
