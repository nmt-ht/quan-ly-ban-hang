/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { FxAccountView, FxDocument, FxSide } from '../../core/models/fx.models';
import { AuthService } from '../../core/services/auth.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { formatVnd } from '../../shared/format.util';
import { formatDay, isoDay } from '../../shared/period';
import { SearchOption, SearchSelectComponent } from '../../shared/search-select/search-select.component';
import { TRANSFER_CATEGORY_NAMES } from '../cash-vouchers/transfer-categories';
import { FxPageService } from './fx-page.service';

export const fxText = (x: number, currency = '') => `${x.toLocaleString('vi-VN', { maximumFractionDigits: 2 })}${currency ? ' ' + currency : ''}`;
const cents = (x: number) => Math.round(x * 100) / 100;

/** Phần "Thu, chi ngoại tệ" của trang Ngoại tệ: một phiếu trên quỹ ngoại tệ, chọn đơn nợ cùng loại tiền để thanh toán. */
@Component({
  selector: 'app-fx-voucher',
  standalone: true,
  imports: [DateInputDirective, FormsModule, NavIconComponent, SearchSelectComponent],
  template: `
    @if (!usable().length) {
      <p class="form-note">Chưa có quỹ ngoại tệ. Thêm ở Thu, chi tiền › Tài khoản tiền và chọn loại tiền khác VND.</p>
    } @else {
      <section class="card section-block" aria-labelledby="nt-form">
        <h2 id="nt-form" class="form-section-title">Phiếu trên quỹ ngoại tệ</h2>
        <div class="form-grid-3">
          <div class="field"><span class="field-label">Loại phiếu</span>
            <div class="segmented" role="group" aria-label="Loại phiếu">
              @if (canReceive) { <button type="button" [attr.aria-pressed]="kind() === 'THU'" (click)="setKind('THU')">Thu</button> }
              @if (canPay) { <button type="button" [attr.aria-pressed]="kind() === 'CHI'" (click)="setKind('CHI')">Chi</button> }
            </div></div>
          <div class="field"><label for="nt-account">Quỹ <span class="required-mark">*</span></label>
            <select id="nt-account" [ngModel]="account()?.id" (ngModelChange)="setAccount($event)">@for (a of usable(); track a.id) { <option [value]="a.id">{{ a.name }} (còn {{ fx(a.fx, a.currency) }})</option> }</select></div>
          <div class="field"><label for="nt-date">Ngày <span class="required-mark">*</span></label><input id="nt-date" appDate [max]="today" [ngModel]="date()" (ngModelChange)="date.set($event); loadDocs()" /></div>
          <div class="field"><label for="nt-cat">Loại thu, chi <span class="required-mark">*</span></label>
            <select id="nt-cat" [ngModel]="category()" (ngModelChange)="setCategory($event)">@for (c of categories(); track c.code) { <option [value]="c.name">{{ c.name }}</option> }</select></div>
          @if (side(); as s) {
            <div class="field span-2"><label for="nt-partner">{{ s === 'KHACH_HANG' ? 'Khách hàng' : 'Nhà cung cấp' }} <span class="required-mark">*</span></label>
              <app-search-select inputId="nt-partner" [options]="partners()" [value]="partnerId()" (valueChange)="partnerId.set($event); loadDocs()" placeholder="— Chọn —" searchPlaceholder="Tìm mã hoặc tên…" [invalid]="attempted() && !partnerId()" /></div>
          }
          <div class="field"><label for="nt-fx">Số {{ currency() }} <span class="required-mark">*</span></label><input id="nt-fx" type="number" min="0" step="0.01" class="num" [ngModel]="amount()" (ngModelChange)="amount.set($event)" /></div>
          @if (kind() === 'THU') {
            <div class="field"><label for="nt-rate">Tỷ giá lúc thu <span class="required-mark">*</span></label><input id="nt-rate" type="number" min="0" step="any" class="num" [ngModel]="rate()" (ngModelChange)="rate.set($event)" />
              <span class="hint">Tỷ giá mua của ngân hàng nơi nhận tiền.</span></div>
          } @else {
            <div class="field"><span class="field-label">Tỷ giá xuất quỹ</span><p class="field-value num">{{ fx(account()?.bookRate ?? 0) }}</p><span class="hint">Bình quân của số dư đang ghi sổ.</span></div>
          }
          <div class="field"><span class="field-label">Quy đổi</span><p class="field-value num">{{ money(vnd()) }}</p></div>
          <div class="field span-3"><label for="nt-desc">Diễn giải</label><input id="nt-desc" type="text" maxlength="500" [ngModel]="description()" (ngModelChange)="description.set($event)" /></div>
        </div>
      </section>
      @if (payable() && partnerId()) {
        <div class="rp-surface book-wrap">
          <table class="line-table book-table">
            <thead><tr><th scope="col">Đơn còn nợ</th><th scope="col">Ngày</th><th scope="col" class="r">Còn nợ {{ currency() }}</th><th scope="col" class="r">Tỷ giá ghi sổ</th><th scope="col" class="r">Còn nợ quy đổi</th><th scope="col" class="r">Thanh toán lần này</th></tr></thead>
            <tbody>
              @for (d of sameCurrency(); track d.ref) {
                <tr><td class="num">{{ d.ref }}</td><td class="num">{{ day(d.date) }}</td><td class="r num">{{ fx(d.fxOpen) }}</td><td class="r num">{{ fx(d.bookRate) }}</td><td class="r num">{{ money(d.vndOpen) }}</td>
                  <td class="r"><input type="number" min="0" step="0.01" [max]="d.fxOpen" class="num nt-pay" [attr.aria-label]="'Thanh toán ' + d.ref" [ngModel]="pays()[d.ref] ?? null" (ngModelChange)="setPay(d.ref, $event)" placeholder="0" /></td></tr>
              } @empty { <tr><td class="book-none" colspan="6">Đối tác này không còn đơn nợ bằng {{ currency() }} vào ngày {{ day(date()) }}.</td></tr> }
            </tbody>
          </table>
        </div>
        @if (left() > 0) {
          @if (room()) { <p class="hint">Còn {{ fx(left(), currency()) }} chưa gắn đơn. <button type="button" class="btn btn-sm" (click)="spread()">Trừ lần lượt từ đơn cũ</button></p> }
          @else { <p class="hint">{{ fx(left(), currency()) }} ghi là trả trước vì không còn đơn nợ bằng {{ currency() }}.</p> }
        }
      }
      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && issue()" role="status">{{ attempted() && issue() ? issue() : 'Điền thông tin rồi bấm Lưu' }}</span>
        <div class="form-actions"><button type="button" class="btn btn-primary" [disabled]="busy()" (click)="save()"><app-nav-icon name="check" />Lưu phiếu {{ kind() === 'THU' ? 'thu' : 'chi' }}</button></div>
      </div>
    }
  `,
  styles: [`.nt-pay { width: 9rem; text-align: right; }`],
})
export class FxVoucherComponent {
  readonly accounts = input.required<FxAccountView[]>();
  readonly saved = output<void>();
  private readonly svc = inject(FxPageService);
  private readonly store = inject(DataStore);
  private readonly toast = inject(ToastService);
  private readonly auth = inject(AuthService);
  readonly canReceive = this.auth.can('voucher.create_receipt');
  readonly canPay = this.auth.can('voucher.create_payment');
  readonly fx = fxText;
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly today = isoDay(new Date());

  readonly kind = signal<'THU' | 'CHI'>(this.canReceive ? 'THU' : 'CHI');
  private readonly picked = signal('');
  readonly date = signal(this.today);
  private readonly pickedCategory = signal('');
  readonly partnerId = signal('');
  readonly amount = signal<number | null>(null);
  readonly rate = signal<number | null>(null);
  readonly description = signal('');
  readonly docs = signal<FxDocument[]>([]);
  readonly pays = signal<Record<string, number | null>>({});
  readonly attempted = signal(false);
  readonly busy = signal(false);

  readonly usable = computed(() => this.accounts().filter((a) => a.isActive));
  readonly account = computed(() => this.usable().find((a) => a.id === this.picked()) ?? this.usable()[0]);
  readonly currency = computed(() => this.account()?.currency ?? '');
  readonly categories = computed(() => this.store.cashCategories().filter((c) => c.kind === this.kind() && c.isActive !== false && !TRANSFER_CATEGORY_NAMES.has(c.name)));
  readonly category = computed(() => this.categories().find((c) => c.name === this.pickedCategory())?.name ?? (this.categories().find((c) => c.isDefault) ?? this.categories()[0])?.name ?? '');
  readonly side = computed<FxSide | null>(() => { const t = this.categories().find((c) => c.name === this.category())?.partnerType; return t && t !== 'KHAC' ? t : null; });
  /** Thu của khách, chi cho nhà cung cấp mới trừ nợ; phiếu hoàn tiền thì không chọn đơn. */
  readonly payable = computed(() => (this.kind() === 'THU' ? this.side() === 'KHACH_HANG' : this.side() === 'NHA_CUNG_CAP'));
  readonly partners = computed<SearchOption[]>(() => (this.side() === 'KHACH_HANG'
    ? this.store.customers().map((c) => ({ value: c.id, code: c.code, label: c.name })) : this.store.suppliers().map((s) => ({ value: s.id, code: s.code, label: s.name }))));
  readonly sameCurrency = computed(() => this.docs().filter((d) => d.currency === this.currency()));
  readonly vnd = computed(() => Math.round((this.amount() ?? 0) * (this.kind() === 'THU' ? this.rate() ?? 0 : this.account()?.bookRate ?? 0)));
  readonly paid = computed(() => cents(this.sameCurrency().reduce((s, d) => s + (this.pays()[d.ref] ?? 0), 0)));
  readonly left = computed(() => cents((this.amount() ?? 0) - this.paid()));
  readonly room = computed(() => this.sameCurrency().some((d) => cents(d.fxOpen - (this.pays()[d.ref] ?? 0)) > 0));
  readonly issue = computed(() => {
    if (!this.date()) return 'Chọn ngày.';
    if (this.side() && !this.partnerId()) return 'Chọn đối tác.';
    if (!((this.amount() ?? 0) > 0)) return `Nhập số ${this.currency()}.`;
    if (this.kind() === 'THU' && !((this.rate() ?? 0) > 0)) return 'Nhập tỷ giá lúc thu.';
    if (this.kind() === 'CHI' && (this.amount() ?? 0) > (this.account()?.fx ?? 0)) return `Quỹ chỉ còn ${fxText(this.account()?.fx ?? 0, this.currency())}.`;
    const over = this.sameCurrency().find((d) => (this.pays()[d.ref] ?? 0) > d.fxOpen);
    if (over) return `${over.ref} chỉ còn nợ ${fxText(over.fxOpen, over.currency)}.`;
    if (this.payable() && this.left() < 0) return 'Tổng thanh toán các đơn vượt số ngoại tệ của phiếu.';
    if (this.payable() && this.left() > 0 && this.room()) return `Còn ${fxText(this.left(), this.currency())} chưa gắn đơn.`;
    return '';
  });

  setAccount(id: string) { this.picked.set(id); this.pays.set({}); }
  setKind(kind: 'THU' | 'CHI') { this.kind.set(kind); this.partnerId.set(''); this.docs.set([]); this.pays.set({}); }
  setCategory(name: string) { const before = this.side(); this.pickedCategory.set(name); if (this.side() !== before) { this.partnerId.set(''); this.docs.set([]); this.pays.set({}); } }
  /** Chia số ngoại tệ của phiếu cho các đơn còn nợ, đơn cũ trước. */
  spread() {
    let left = this.amount() ?? 0;
    const pays: Record<string, number> = {};
    for (const d of [...this.sameCurrency()].sort((a, b) => a.date.localeCompare(b.date))) { const x = cents(Math.min(left, d.fxOpen)); if (x > 0) pays[d.ref] = x; left = cents(left - x); }
    this.pays.set(pays);
  }
  setPay(ref: string, value: number | null) { this.pays.update((p) => ({ ...p, [ref]: value })); }

  private seq = 0;
  async loadDocs() {
    const seq = ++this.seq, side = this.side();
    this.docs.set([]); this.pays.set({});
    if (!side || !this.partnerId() || !this.date() || !this.payable()) return;
    try {
      const docs = await this.svc.documents(side, this.partnerId(), this.date());
      if (seq === this.seq) this.docs.set(docs);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async save() {
    this.attempted.set(true);
    if (this.issue() || this.busy()) return;
    this.busy.set(true); this.toast.clear();
    try {
      const lines = this.payable() ? this.sameCurrency().filter((d) => (this.pays()[d.ref] ?? 0) > 0).map((d) => ({ ref: d.ref, fxAmount: this.pays()[d.ref]! })) : [];
      const v = await this.svc.createVoucher({
        kind: this.kind(), date: this.date(), accountId: this.account()!.id, category: this.category(), partnerId: this.partnerId() || undefined, fxAmount: this.amount()!,
        rate: this.kind() === 'THU' ? this.rate()! : undefined, lines: lines.length ? lines : undefined, description: this.description().trim() || undefined,
      });
      this.toast.success(`Đã lập ${v.code}, ${formatVnd(v.amount)}.${v.difference ? ` ${v.difference > 0 ? 'Lãi' : 'Lỗ'} tỷ giá ${formatVnd(Math.abs(v.difference))}.` : ''}`);
      this.amount.set(null); this.description.set(''); this.attempted.set(false);
      this.saved.emit();
      await this.loadDocs();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.busy.set(false); }
  }
}
