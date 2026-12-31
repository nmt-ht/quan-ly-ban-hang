import { Component, ElementRef, HostListener, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Product } from '../../core/models/domain.models';
import { DataStore } from '../../core/services/data-store.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { errorText } from '../../core/api/api.service';
import { HasUnsavedChanges, warnBeforeUnload } from '../../core/guards/unsaved-changes.guard';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ProductPickerComponent } from '../../shared/product-picker/product-picker.component';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { formatVnd } from '../../shared/format.util';
import { isoDay } from '../../shared/period';
import { vndInWords } from '../../shared/vnd-words';
import { PrintDocumentComponent } from '../../shared/print/print-document.component';
import { PrintMenuComponent } from '../../shared/print/print-menu.component';
import { VietQrComponent, qrReady } from '../../shared/vietqr/vietqr.component';
import { FrozenColsDirective } from '../../shared/frozen-cols.directive';
import { priceFor } from '../sales-orders/sales-order.rules';
import { BuyerForm, buyerFormIssue, buyerLine, cleanBuyer, emptyBuyer } from '../einvoice/invoice-buyer';
import { CartLine, RetailReceipt, addToCart, findScanned, neededInBase, cartTotals, change, payIssue, paymentsOf, receiptOf, retailTransferNote } from './retail.rules';
import { RetailConfig, RetailService } from './retail.service';
import { RetailShiftDialogComponent } from './retail-shift-dialog.component';

const KEEP_WAREHOUSE = 'nt.retail.warehouseId';
const KEEP_ACCOUNT = 'nt.retail.accountId';
const KEEP_TILL = 'nt.retail.tillId';

/**
 * Bán lẻ tại quầy: chọn hàng vào giỏ, chọn quỹ nhận tiền, Thanh toán (F9). Máy chủ lập đơn cho khách lẻ, xuất kho và lập
 * phiếu thu trong một lần; kho và quỹ của quầy được nhớ trên máy này cho lần bán sau.
 * Máy quét mã vạch gõ vào ô quét. Khách trả hai cách thì hai phiếu thu. Có ca đang mở thì đơn thuộc ca đó.
 * Giấy in (K80 hoặc A5): phiếu tạm tính của giỏ đang bán, kèm mã VietQR khi thu vào tài khoản ngân hàng, và phiếu bán lẻ
 * của lần bán vừa xong.
 */
@Component({
  selector: 'app-retail-sale',
  standalone: true,
  imports: [FormsModule, RouterLink, NavIconComponent, ProductPickerComponent, MoneyInputDirective, PrintDocumentComponent, PrintMenuComponent, VietQrComponent, FrozenColsDirective, RetailShiftDialogComponent],
  templateUrl: './retail-sale.component.html',
  styleUrls: ['../../shared/voucher/voucher.scss', './retail-sale.component.scss'],
})
export class RetailSaleComponent implements HasUnsavedChanges {
  private readonly retail = inject(RetailService);
  private readonly data = inject(DataStore);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);

  readonly config = signal<RetailConfig | null>(null);
  readonly loadError = signal<string | null>(null);
  readonly cart = signal<CartLine[]>([]);
  readonly warehouseId = signal(localStorage.getItem(KEEP_WAREHOUSE) ?? '');
  readonly accountId = signal(localStorage.getItem(KEEP_ACCOUNT) ?? '');
  readonly orderDiscount = signal<number | null>(null);
  readonly tendered = signal<number | null>(null);
  /** Khách trả hai cách: phần này vào quỹ thứ hai. */
  readonly splitting = signal(false);
  readonly secondId = signal('');
  readonly secondAmount = signal<number | null>(null);
  /** Quỹ tiền mặt của quầy này: ca bán theo quỹ đó, kể cả khi một khách chuyển khoản hết. */
  private readonly tillId = signal(localStorage.getItem(KEEP_TILL) ?? '');
  private readonly scanBox = viewChild<ElementRef<HTMLInputElement>>('scanInput');
  readonly shiftDialog = viewChild(RetailShiftDialogComponent);
  readonly scanMiss = signal('');
  readonly note = signal('');
  /** Khách lấy hoá đơn lẻ: người mua đi cùng đơn; không lấy thì đơn vào hoá đơn gộp theo ngày. */
  readonly wantsInvoice = signal(false);
  readonly buyer = signal<BuyerForm>(emptyBuyer());
  readonly busy = signal(false);
  readonly attempted = signal(false);
  /** The picker shows nothing chosen: each pick adds a line and the field is ready for the next one. */
  readonly pickValue = signal('');
  private seq = 0;

  readonly canPrice = this.auth.can('order.update_price');
  readonly canDiscount = this.auth.can('order.discount');
  readonly canSeeOrder = this.auth.can('order.view');
  readonly cashier = this.auth.user()?.name ?? '';

  readonly productOptions = computed(() =>
    this.data.products().filter((p) => p.isActive && p.isSellable).sort((a, b) => a.name.localeCompare(b.name, 'vi')),
  );
  private readonly productById = computed(() => new Map(this.data.products().map((p) => [p.id, p])));
  /** Tồn của kho đang bán, theo ĐVT chính. */
  readonly stock = computed(() => {
    const m = new Map<string, number>();
    for (const s of this.data.stockLevels()) if (s.warehouseId === this.warehouseId()) m.set(s.productId, s.quantity);
    return m;
  });
  readonly account = computed(() => this.config()?.accounts.find((a) => a.id === this.accountId()));
  readonly totals = computed(() => cartTotals(this.cart(), this.orderDiscount() ?? 0));
  private readonly second = computed(() => (this.splitting() ? { accountId: this.secondId(), amount: this.secondAmount() ?? 0 } : null));
  readonly payments = computed(() =>
    paymentsOf(this.accountId(), this.second(), this.totals().total).map((p) => ({ ...p, account: this.config()?.accounts.find((a) => a.id === p.accountId) })),
  );
  private readonly cashParts = computed(() => this.payments().filter((p) => p.account?.type === 'TIEN_MAT'));
  readonly isCash = computed(() => this.cashParts().length > 0);
  readonly cashDue = computed(() => this.cashParts().reduce((s, p) => s + p.amount, 0));
  readonly change = computed(() => change(this.isCash() ? this.tendered() : null, this.cashDue()));
  /** Quỹ tiền mặt đang dùng và ca đang mở của nó. */
  readonly till = computed(() => this.cashParts()[0]?.account ?? this.config()?.accounts.find((a) => a.id === this.tillId() && a.type === 'TIEN_MAT'));
  readonly shift = computed(() => this.config()?.openShifts.find((s) => s.accountId === this.till()?.id) ?? null);
  /** The bank account the customer can transfer to by scanning, when the chosen quỹ is one with a BIN and number. */
  readonly bankPart = computed(() => this.payments().find((p) => p.account?.type === 'NGAN_HANG') ?? null);
  readonly qrAccount = computed(() => {
    const a = this.bankPart()?.account;
    return a && qrReady(a) ? a : null;
  });
  readonly transferNote = signal(retailTransferNote(new Date()));
  /** The sale just paid, kept for "In phiếu" until the next one. */
  readonly lastSale = signal<RetailReceipt | null>(null);
  /** Which paper the print-only document shows: the cart (tạm tính) unless the last sale is being printed. */
  readonly printing = signal<'draft' | 'sale'>('draft');
  readonly draft = computed(() => (this.cart().length ? this.receipt() : null));
  readonly paper = computed(() => (this.printing() === 'sale' ? this.lastSale() : this.draft()));

  readonly buyerIssue = computed(() => (this.wantsInvoice() ? buyerFormIssue(this.buyer()) : null));
  readonly issue = computed(() =>
    payIssue({ cart: this.cart(), warehouseId: this.warehouseId(), accountId: this.accountId(), second: this.second(), tendered: this.isCash() ? this.tendered() : null, cashDue: this.cashDue(), total: this.totals().total })
      ?? this.buyerIssue(),
  );

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const c = await this.retail.config();
      this.config.set(c);
      // A kho / quỹ remembered from an earlier day that is gone now falls back to the first (or the default quỹ).
      if (!c.warehouses.some((w) => w.id === this.warehouseId())) this.warehouseId.set(c.warehouses[0]?.id ?? '');
      if (!c.accounts.some((a) => a.id === this.accountId())) {
        this.accountId.set((c.accounts.find((a) => a.isDefault && a.type === 'TIEN_MAT') ?? c.accounts.find((a) => a.type === 'TIEN_MAT') ?? c.accounts[0])?.id ?? '');
      }
      setTimeout(() => this.scanBox()?.nativeElement.focus());
    } catch (e) {
      this.loadError.set(errorText(e));
    }
  }

  /** Ca vừa mở, vừa kết, hoặc đổi ở máy khác: đọc lại, giữ nguyên giỏ hàng. */
  async refreshConfig(): Promise<void> {
    this.config.set(await this.retail.config().catch(() => this.config()));
  }

  /** Máy quét gõ mã rồi Enter: thêm một cái vào giỏ và chờ mã tiếp theo. */
  scan(box: HTMLInputElement): void {
    const code = box.value.trim();
    if (!code) return;
    const p = findScanned(this.productOptions(), code);
    this.scanMiss.set(p ? '' : code);
    if (p) this.add(p.id);
    box.value = '';
  }

  openShift(): void {
    const t = this.till();
    if (t) this.shiftDialog()?.openFor(t);
  }

  async closeShift(): Promise<void> {
    const s = this.shift();
    if (!s) return;
    try {
      this.shiftDialog()?.closeFor(await this.retail.shift(s.id));
    } catch (e) {
      this.toast.error(errorText(e));
    }
  }

  setSplitting(on: boolean): void {
    this.splitting.set(on);
    if (!on) return;
    const other = this.config()?.accounts.filter((a) => a.id !== this.accountId()) ?? [];
    const kind = this.account()?.type === 'TIEN_MAT' ? 'NGAN_HANG' : 'TIEN_MAT';
    this.secondId.set((other.find((a) => a.type === kind) ?? other[0])?.id ?? '');
  }

  product(id: string): Product | undefined {
    return this.productById().get(id);
  }

  units(id: string): { value: string; label: string }[] {
    const p = this.product(id);
    if (!p) return [];
    return [{ value: '', label: p.baseUnit }, ...p.unitConversions.map((u) => ({ value: u.unitName, label: u.unitName }))];
  }

  unitLabel(l: CartLine): string {
    return l.unitName || this.product(l.productId)?.baseUnit || '';
  }

  /** Tồn còn lại và phần thiếu của một dòng (hàng dịch vụ không có tồn). */
  lineStock(l: CartLine): { available: number; short: number } | null {
    const p = this.product(l.productId);
    if (!p || p.type === 'DICH_VU') return null;
    const needed = neededInBase(this.cart(), p);
    const available = this.stock().get(l.productId) ?? 0;
    return { available, short: Math.max(0, needed - available) };
  }

  add(productId: string): void {
    const p = this.product(productId);
    if (!p) return;
    this.cart.update((c) => addToCart(c, p, this.config()?.priceItems ?? [], `l${++this.seq}`));
    // The picker keeps what it chose; bind that id for one change-detection pass, then '' so the field is empty again.
    this.pickValue.set(productId);
    setTimeout(() => this.pickValue.set(''));
  }

  patch(i: number, v: Partial<CartLine>): void {
    this.cart.update((c) => c.map((l, k) => (k === i ? { ...l, ...v } : l)));
  }

  setUnit(i: number, unitName: string): void {
    const p = this.product(this.cart()[i].productId);
    if (p) this.patch(i, { unitName, unitPrice: priceFor(p, 'LE', unitName, this.config()?.priceItems ?? []) });
  }

  remove(i: number): void {
    this.cart.update((c) => c.filter((_, k) => k !== i));
  }

  setWarehouse(id: string): void {
    this.warehouseId.set(id);
    localStorage.setItem(KEEP_WAREHOUSE, id);
  }

  setAccount(id: string): void {
    this.accountId.set(id);
    localStorage.setItem(KEEP_ACCOUNT, id);
  }

  private receipt(code?: string, date = isoDay(new Date())): RetailReceipt {
    return receiptOf({
      cart: this.cart(), orderDiscount: this.orderDiscount() ?? 0, payments: this.payments().map((p) => ({ name: p.account?.name ?? '', amount: p.amount })), cashDue: this.cashDue(),
      tendered: this.isCash() ? this.tendered() : null, note: this.note(), date, code, buyer: this.wantsInvoice() ? buyerLine(this.buyer()) : '',
      describe: (l) => ({ name: this.product(l.productId)?.name ?? '', unit: this.unitLabel(l) }),
    });
  }

  clear(): void {
    this.transferNote.set(retailTransferNote(new Date()));
    this.cart.set([]);
    this.orderDiscount.set(null);
    this.tendered.set(null);
    this.splitting.set(false);
    this.secondAmount.set(null);
    this.scanMiss.set('');
    this.note.set('');
    this.wantsInvoice.set(false);
    this.buyer.set(emptyBuyer());
    this.attempted.set(false);
  }

  patchBuyer(v: Partial<BuyerForm>): void {
    this.buyer.update((b) => ({ ...b, ...v }));
  }

  vnd(n: number): string {
    return formatVnd(n);
  }

  readonly words = vndInWords;

  async pay(): Promise<void> {
    this.attempted.set(true);
    if (this.issue() || this.busy()) return;
    this.busy.set(true);
    const total = this.totals().total;
    const back = this.change().back;
    const till = this.cashParts()[0]?.accountId;
    try {
      const res = await this.retail.sell({
        warehouseId: this.warehouseId(), accountId: this.accountId(), second: this.second() ?? undefined, shiftId: this.shift()?.id, discountAmount: this.orderDiscount() ?? 0, amount: total,
        note: this.note().trim(), lines: this.cart(), buyer: this.wantsInvoice() ? cleanBuyer(this.buyer()) : undefined,
      }, (id) => this.product(id)?.baseUnit ?? '');
      this.lastSale.set(this.receipt(res.order.code, res.order.orderDate));
      this.toast.success(`Đã bán ${res.order.code} · thu ${formatVnd(total)}${back > 0 ? ` · trả lại khách ${formatVnd(back)}` : ''}`);
      if (till) {
        this.tillId.set(till);
        localStorage.setItem(KEEP_TILL, till);
      }
      this.clear();
      this.scanBox()?.nativeElement.focus();
    } catch (e) {
      this.toast.error(errorText(e));
      void this.refreshConfig(); // ca có thể vừa được kết ở máy khác
    } finally {
      this.busy.set(false);
    }
  }

  hasUnsavedChanges(): boolean {
    return this.cart().length > 0 && !this.busy();
  }

  @HostListener('window:beforeunload', ['$event'])
  onBeforeUnload(e: BeforeUnloadEvent): void {
    warnBeforeUnload(e, this.hasUnsavedChanges());
  }

  /** F9 thanh toán, như máy bán hàng ở quầy. */
  @HostListener('window:keydown', ['$event'])
  onKey(e: KeyboardEvent): void {
    if (e.key === 'F9') {
      e.preventDefault();
      void this.pay();
    }
  }
}
