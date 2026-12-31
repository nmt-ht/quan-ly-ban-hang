/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { DatePipe, NgClass } from '@angular/common';
import { Component, HostListener, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { HasUnsavedChanges, isSaveShortcut, warnBeforeUnload } from '../../core/guards/unsaved-changes.guard';
import { Purchase, TicketDetail, TicketDraft, TicketResult } from '../../core/models/ticket.models';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { AuditHistoryComponent } from '../../shared/audit/audit-history.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { CopyButtonComponent } from '../../shared/copy-button/copy-button.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { formatDay, isoDay } from '../../shared/period';
import { PrintDocumentComponent } from '../../shared/print/print-document.component';
import { PrintMenuComponent } from '../../shared/print/print-menu.component';
import { SearchOption, SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { TICKET_STATUS_LABEL, ticketStatusClass } from '../../shared/status-labels';
import { DEFAULT_DUE_DAYS, TICKET_KIND_LABEL, TICKET_RESULT_LABEL, addDays, draftOf, isHolding, isLate, isOpenTicket, purchaseKey, ticketIssues, uniquePurchases, warrantyText } from './ticket.rules';
import { TicketService } from './ticket.service';

/** /ho-tro/them-moi, /ho-tro/:id, /ho-tro/:id/sua — một yêu cầu hỗ trợ, bảo hành. */
@Component({
  selector: 'app-ticket-page',
  standalone: true,
  imports: [DatePipe, NgClass, FormsModule, RouterLink, NavIconComponent, AuditHistoryComponent, CopyButtonComponent, DateInputDirective, PrintDocumentComponent, PrintMenuComponent, SearchSelectComponent],
  templateUrl: './ticket-page.component.html',
  styleUrls: ['../../shared/voucher/voucher.scss', './ticket-page.component.scss'],
})
export class TicketPageComponent implements HasUnsavedChanges {
  private readonly svc = inject(TicketService);
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(ConfirmService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  readonly data = inject(DataStore);

  readonly today = isoDay(new Date());
  readonly canManage = this.auth.can('ticket.manage');
  private readonly editRoute = this.route.snapshot.url.at(-1)?.path === 'sua';
  readonly id = signal<string | null>(null);
  readonly ticket = signal<TicketDetail | null>(null);
  readonly failed = signal(false);
  readonly mode = computed<'create' | 'edit' | 'view'>(() => (!this.id() ? 'create' : this.editRoute && this.canManage && !!this.ticket() && isOpenTicket(this.ticket()!.status) ? 'edit' : 'view'));
  readonly editable = computed(() => this.mode() !== 'view');
  readonly draft = signal<TicketDraft>({ kind: 'BAO_HANH', urgent: false, title: '', customerId: '', receivedDate: this.today, dueDate: addDays(this.today, DEFAULT_DUE_DAYS) });
  readonly purchases = signal<Purchase[]>([]);
  readonly attempted = signal(false);
  readonly saving = signal(false);
  private baseline = '';

  readonly noteText = signal('');
  readonly noteStatus = signal('');

  readonly kinds = Object.entries(TICKET_KIND_LABEL) as [TicketDraft['kind'], string][];
  readonly kindLabel = TICKET_KIND_LABEL;
  readonly resultLabel = TICKET_RESULT_LABEL;
  readonly statusLabel = TICKET_STATUS_LABEL;
  readonly statusClass = ticketStatusClass;
  readonly day = formatDay;
  readonly n = (x: number) => x.toLocaleString('vi-VN');
  readonly late = computed(() => !!this.ticket() && isLate(this.ticket()!, this.today));
  readonly holding = computed(() => !!this.ticket() && isHolding(this.ticket()!));
  readonly open = computed(() => !!this.ticket() && isOpenTicket(this.ticket()!.status));
  readonly warranty = computed(() => warrantyText(this.draft().warrantyUntil, this.draft().receivedDate || this.today));
  readonly issues = computed(() => ticketIssues(this.draft(), this.today));

  readonly customers = computed<SearchOption[]>(() => this.data.customers().filter((c) => c.isActive || c.id === this.draft().customerId)
    .map((c) => ({ value: c.id, code: c.code, label: c.companyName || c.name, hint: c.phone, search: c.name })));
  readonly products = computed<SearchOption[]>(() => this.data.products().filter((p) => p.isActive || p.id === this.draft().productId).map((p) => ({ value: p.id, code: p.code, label: p.name })));
  readonly assignees = computed<SearchOption[]>(() => {
    const roles = new Map(this.data.roles().map((r) => [r.id, r.name]));
    return this.data.users().filter((u) => u.status === 'ACTIVE' || u.email === this.draft().assignee)
      .map((u) => ({ value: u.email, label: u.name, hint: roles.get(u.roleId) ?? '', search: u.email })).sort((a, b) => a.label.localeCompare(b.label, 'vi'));
  });

  /** Hàng khách đã nhận, thêm "cả đơn" cho từng đơn; giữ lựa chọn đang có dù người dùng không xem được đơn đó. */
  readonly purchaseOptions = computed<SearchOption[]>(() => {
    const list = uniquePurchases(this.purchases());
    const out: SearchOption[] = list.map((p) => ({ value: purchaseKey(p), code: p.orderCode, label: `${p.productCode} · ${p.productName}`, hint: `nhận ${formatDay(p.deliveredDate)}` }));
    for (const p of list) if (!out.some((o) => o.value === purchaseKey({ orderId: p.orderId }))) out.push({ value: purchaseKey({ orderId: p.orderId }), code: p.orderCode, label: 'Cả đơn' });
    const now = this.purchaseValue(), t = this.ticket();
    if (now && !out.some((o) => o.value === now)) out.unshift({ value: now, code: t?.orderId === this.draft().orderId ? t?.orderCode : undefined, label: t?.productId && t.productId === this.draft().productId ? `${t.productCode} · ${t.productName}` : 'Cả đơn' });
    return out;
  });
  readonly purchaseValue = computed(() => (this.draft().orderId ? purchaseKey(this.draft()) : ''));

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((p) => {
      this.id.set(p.get('id'));
      if (p.get('id')) void this.load(p.get('id')!); else void this.prefill();
    });
  }

  private async load(id: string) {
    this.failed.set(false);
    if (this.ticket()?.id !== id) this.ticket.set(null);
    try {
      this.show(await this.svc.one(id));
      if (this.mode() === 'edit') this.purchases.set(await this.svc.purchases({ customerId: this.draft().customerId }));
    } catch (e) { this.failed.set(!this.ticket()); this.toast.error(errorText(e)); }
  }

  private show(t: TicketDetail) {
    this.ticket.set(t);
    this.draft.set(draftOf(t));
    this.baseline = JSON.stringify(this.draft());
  }

  /** Mở từ đơn bán, khách hàng hoặc Tra bảo hành: điền sẵn, chưa lưu gì. */
  private async prefill() {
    const q = this.route.snapshot.queryParamMap;
    this.baseline = JSON.stringify(this.draft());
    const [customerId, orderId, productId] = ['customerId', 'orderId', 'productId'].map((k) => q.get(k) ?? undefined);
    if (!customerId) return;
    await this.pickCustomer(customerId);
    if (!orderId) return;
    const mine = uniquePurchases(this.purchases()).filter((p) => p.orderId === orderId);
    this.pickPurchase(purchaseKey({ orderId, productId: productId ?? (mine.length === 1 ? mine[0].productId : undefined) }));
    this.patch({ serial: q.get('serial') ?? undefined, ...(q.get('bh') ? { warrantyUntil: q.get('bh')! } : {}) });
  }

  patch(p: Partial<TicketDraft>) { this.draft.update((d) => ({ ...d, ...p })); }

  async pickCustomer(id: string) {
    const c = this.data.customers().find((x) => x.id === id);
    this.patch({ customerId: id, contactName: c?.name, contactPhone: c?.phone || undefined, orderId: undefined, productId: undefined, quantity: undefined, serial: undefined, warrantyUntil: undefined });
    this.purchases.set([]);
    if (!id) return;
    try {
      const rows = await this.svc.purchases({ customerId: id });
      if (this.draft().customerId === id) this.purchases.set(rows);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  pickPurchase(key: string) {
    const [orderId, productId] = key.split('|').map((x) => x || undefined);
    const p = this.purchases().find((x) => purchaseKey(x) === key);
    this.patch({ orderId, productId, serial: undefined, quantity: p && p.quantity === 1 ? 1 : undefined, warrantyUntil: p?.warrantyUntil });
  }

  async save() {
    this.attempted.set(true);
    if (this.issues().length || this.saving()) return;
    this.saving.set(true);
    const clean = Object.fromEntries(Object.entries(this.draft()).filter(([, v]) => v !== '' && v !== null)) as unknown as TicketDraft;
    try {
      const t = this.mode() === 'edit' ? await this.svc.update(this.id()!, clean, this.ticket()!.updatedAt) : await this.svc.create(clean);
      this.show(t);
      await this.router.navigate(['/ho-tro', t.id], { replaceUrl: this.mode() === 'create' });
    } catch (e) { this.toast.error(errorText(e)); } finally { this.saving.set(false); }
  }

  cancelEditing() {
    this.baseline = JSON.stringify(this.draft());
    void this.router.navigate(this.id() ? ['/ho-tro', this.id()] : ['/ho-tro']);
  }

  async addNote() {
    const text = this.noteText().trim();
    if (!text || this.saving()) return;
    this.saving.set(true);
    try {
      this.show(await this.svc.note(this.id()!, text, this.noteStatus()));
      this.noteText.set('');
      this.noteStatus.set('');
    } catch (e) { this.toast.error(errorText(e)); } finally { this.saving.set(false); }
  }

  close() {
    const t = this.ticket()!;
    void this.dialogs.form({
      title: `Đóng yêu cầu ${t.code}?`,
      message: this.holding() ? 'Đang giữ hàng của khách: chỉ đóng được với kết quả Đổi hàng hoặc Nhận lại hàng. Còn lại thì ghi ngày trả hàng trước.' : 'Đổi, trả hàng và giảm giá làm ở đơn bán hàng; ở đây chỉ ghi lại kết quả.',
      confirmLabel: 'Đóng yêu cầu', tone: 'primary',
      fields: [
        { key: 'result', label: 'Kết quả', type: 'select', required: true, options: Object.entries(TICKET_RESULT_LABEL).map(([value, label]) => ({ value, label })) },
        { key: 'resolution', label: 'Đã xử lý thế nào', type: 'textarea', required: true, maxLength: 3000 },
        { key: 'date', label: 'Ngày xong', type: 'date', required: true, value: this.today, min: t.receivedDate, max: this.today },
      ],
      run: async (v) => this.show(await this.svc.close(t.id, v['result'] as TicketResult, v['resolution'], v['date'])),
    });
  }

  giveBack() {
    const t = this.ticket()!;
    void this.dialogs.form({
      title: 'Đã trả hàng cho khách?', confirmLabel: 'Ghi ngày trả', tone: 'primary',
      fields: [{ key: 'date', label: 'Ngày trả', type: 'date', required: true, value: this.today, min: t.goodsInDate, max: this.today }],
      run: async (v) => this.show(await this.svc.update(t.id, { ...draftOf(t), goodsOutDate: v['date'] }, t.updatedAt)),
    });
  }

  cancel() {
    const t = this.ticket()!;
    void this.dialogs.form({
      title: `Huỷ yêu cầu ${t.code}?`, message: 'Dùng khi lập nhầm hoặc khách rút yêu cầu. Mở lại được.', confirmLabel: 'Huỷ yêu cầu', cancelLabel: 'Không', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do', required: true, maxLength: 300 }],
      run: async (v) => this.show(await this.svc.cancel(t.id, v['reason'])),
    });
  }

  reopen() {
    const t = this.ticket()!;
    void this.dialogs.form({
      title: `Mở lại ${t.code}?`, message: 'Kết quả cũ vẫn nằm trong phần Tiến độ.', confirmLabel: 'Mở lại', tone: 'primary',
      fields: [{ key: 'reason', label: 'Lý do', required: true, maxLength: 300 }],
      run: async (v) => this.show(await this.svc.reopen(t.id, v['reason'])),
    });
  }

  hasUnsavedChanges(): boolean {
    return this.editable() ? JSON.stringify(this.draft()) !== this.baseline : !!this.noteText().trim();
  }

  @HostListener('window:beforeunload', ['$event'])
  onBeforeUnload(e: BeforeUnloadEvent): void { warnBeforeUnload(e, this.hasUnsavedChanges()); }

  @HostListener('document:keydown', ['$event'])
  onKeydown(e: KeyboardEvent): void {
    if (!this.editable() || !isSaveShortcut(e)) return;
    e.preventDefault();
    void this.save();
  }
}
