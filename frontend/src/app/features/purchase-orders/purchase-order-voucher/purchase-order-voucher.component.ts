import { NextCodeComponent } from '../../../shared/next-code/next-code.component';
import { NextCodeService } from '../../../shared/next-code/next-code.service';
import { ConfirmService } from '../../../shared/confirm/confirm.service';
import { Component, HostListener, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { EmailComposeComponent } from '../../../shared/email-compose/email-compose.component';
import { pdfName } from '../../../shared/print/print-pdf';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { NgClass } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { DataStore } from '../../../core/services/data-store.service';
import { Product, PurchaseOrder, PurchaseOrderLine, PurchaseReceipt, PurchaseReturn } from '../../../core/models/domain.models';
import { NavIconComponent } from '../../../layout/nav-icon/nav-icon.component';
import { CopyButtonComponent } from '../../../shared/copy-button/copy-button.component';
import { MoneyInputDirective } from '../../../shared/money-input.directive';
import { ProductPickerComponent } from '../../../shared/product-picker/product-picker.component';
import { HasUnsavedChanges, isSaveShortcut, warnBeforeUnload } from '../../../core/guards/unsaved-changes.guard';
import { PrintDocumentComponent } from '../../../shared/print/print-document.component';
import { PrintMenuComponent } from '../../../shared/print/print-menu.component';
import { vndInWords } from '../../../shared/vnd-words';
import { PaginationComponent } from '../../../shared/pagination/pagination.component';
import { PURCHASE_ORDER_STATUS_LABEL, purchaseOrderStatusClass } from '../../../shared/status-labels';
import { formatVnd } from '../../../shared/format.util';
import { formatDay, isoDay } from '../../../shared/period';
import {
  VAT_RATES, canCancel, canComplete, canEdit, canReceive, canSend, lineAmount, lineRemaining, lineVat, orderTotals,
  receivedPercent,
} from '../purchase-order.rules';
import { purchaseOrderSteps } from '../purchase-order.rules';
import { AuthService } from '../../../core/services/auth.service';
import { seesPurchasePrices } from '../../../core/auth/purchase-prices';
import { WarehouseVoucherService } from '../../warehouse-vouchers/warehouse-voucher.service';
import { PurchaseOrderService } from '../purchase-order.service';
import { ReceiveGoodsDialogComponent } from '../receive-goods-dialog/receive-goods-dialog.component';
import { PurchaseReturnDialogComponent } from '../purchase-return-dialog/purchase-return-dialog.component';
import { AllowedLinkDirective } from '../../../shared/allowed-link.directive';
import { errorText } from '../../../core/api/api.service';
import { AuditHistoryComponent } from '../../../shared/audit/audit-history.component';
import { FrozenColsDirective } from '../../../shared/frozen-cols.directive';
import { PickableWarehousesPipe } from '../../../shared/pickable-warehouses.pipe';
import type { ReorderDraft } from '../../inventory/reorder.rules';
import { pickableContracts } from '../../contracts/contract.rules';
import { SearchOption, SearchSelectComponent } from '../../../shared/search-select/search-select.component';
import { StatusStepsComponent } from '../../../shared/status-steps/status-steps.component';
import { QuickSupplierDialogComponent } from '../../../shared/quick-create/quick-supplier-dialog.component';
import { DateInputDirective } from '../../../shared/date-input/date-input.directive';
import { CURRENCIES, fromFx, toFx } from '../../sales-orders/sales-order.rules';
import { ToastService } from '../../../core/services/toast.service';

type Mode = 'create' | 'edit' | 'view';

interface DraftLine {
  key: string;
  productId: string;
  unitName: string; // '' = base unit
  quantity: number | null;
  unitPrice: number | null;
  unitPriceFx: number | null; // đơn giá ngoại tệ; đơn giá VND tính theo tỷ giá
  vatRate: number;
  warehouseId: string;
  receivedQuantity: number;
}

interface UnitOption {
  value: string; // '' = base unit
  label: string;
  ratio: number;
}

const newKey = () => crypto.randomUUID();
const emptyLine = (): DraftLine => ({
  key: newKey(), productId: '', unitName: '', quantity: null, unitPrice: null, unitPriceFx: null, vatRate: 0, warehouseId: '', receivedQuantity: 0,
});

// Đơn nhập hàng as one accounting-style voucher screen (create / view / edit), laid out like
// the MISA "Chứng từ" the customer asked for: header fields + totals panel, an editable goods
// grid, totals footer, and a sticky action bar.
@Component({
  selector: 'app-purchase-order-voucher',
  standalone: true,
  imports: [NextCodeComponent, DateInputDirective, EmailComposeComponent, SearchSelectComponent, StatusStepsComponent, QuickSupplierDialogComponent, PickableWarehousesPipe, FrozenColsDirective, 
    NgClass, FormsModule, RouterLink, AllowedLinkDirective, NavIconComponent, CopyButtonComponent, MoneyInputDirective, ProductPickerComponent,
    ReceiveGoodsDialogComponent, PurchaseReturnDialogComponent, PaginationComponent, PrintDocumentComponent, PrintMenuComponent, AuditHistoryComponent,
  ],
  templateUrl: './purchase-order-voucher.component.html',
  styleUrl: '../../../shared/voucher/voucher.scss',
})
export class PurchaseOrderVoucherComponent implements HasUnsavedChanges {
  protected readonly toast = inject(ToastService);
  private readonly nextCode = inject(NextCodeService);
  private readonly dialogs = inject(ConfirmService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly data = inject(DataStore);
  private readonly orders = inject(PurchaseOrderService);
  private readonly vouchers = inject(WarehouseVoucherService);
  private readonly auth = inject(AuthService);
  /** Giá nhập hidden from roles that only receive goods (Thủ kho…): the server sends no prices to them. */
  readonly prices = seesPurchasePrices((c) => this.auth.can(c));
  private readonly receiveDialog = viewChild<ReceiveGoodsDialogComponent>('receiveDialog');
  private readonly returnDialog = viewChild<PurchaseReturnDialogComponent>('returnDialog');

  // The same instance is reused when navigating between orders (/mua-hang/a → /mua-hang/b),
  // so the id is a signal and the draft is reloaded whenever it changes.
  readonly id = toSignal(this.route.paramMap.pipe(map((p) => p.get('id'))), { initialValue: this.route.snapshot.paramMap.get('id') });
  private readonly editRoute = this.route.snapshot.url.at(-1)?.path === 'sua';

  readonly steps = computed(() => purchaseOrderSteps(this.order()?.status ?? 'HUY'));
  readonly order = computed(() => {
    const id = this.id();
    return id ? this.data.purchaseOrders().find((o) => o.id === id) : undefined;
  });
  /** An order older than what the app loads at sign-in is read on demand (Pha 1.1), with its phiếu nhập kho. */
  readonly fetching = signal(false);
  readonly notFound = computed(() => !!this.id() && !this.order() && !this.fetching());
  private readonly fetchMissing = effect(() => {
    const id = this.id();
    if (!id || untracked(() => this.order())) return;
    this.fetching.set(true);
    void this.orders.ensureMany([id]).finally(() => this.fetching.set(false));
  });
  private readonly loadReceipts = effect(() => {
    const o = this.order();
    if (o) untracked(() => void this.vouchers.ensureOf(o.id, o.code));
  });
  readonly mode = computed<Mode>(() => {
    if (!this.id()) return 'create';
    const o = this.order();
    return this.editRoute && o && canEdit(o.status) ? 'edit' : 'view';
  });
  readonly editable = computed(() => this.mode() !== 'view');

  // ---------- draft (create / edit) ----------
  readonly supplierId = signal('');
  readonly date = signal(isoDay(new Date()));
  readonly expectedDate = signal('');
  readonly note = signal('');
  // ---------- hợp đồng ----------
  readonly contractId = signal('');
  readonly currency = signal(''); // '' = VND
  readonly exchangeRate = signal<number | null>(null);
  readonly currencies = CURRENCIES.filter((c) => c !== 'VND');
  /** Hợp đồng còn nhận được đơn của đối tác này (cộng hợp đồng đơn vốn đã gắn). */
  readonly contractOptions = computed<SearchOption[]>(() =>
    pickableContracts(this.data.contracts(), 'MUA', this.supplierId(), this.order()?.contractId).map((c) => ({
      value: c.id, code: c.code, label: c.title, hint: c.contractNo ?? '', search: c.contractNo ?? '',
    })),
  );
  readonly contractOf = computed(() => this.data.contracts().find((c) => c.id === this.contractId()));
  /** Chỉ gửi hợp đồng còn khớp đối tác (đổi khách / nhà cung cấp thì hợp đồng cũ tự bỏ). */
  private effectiveContract(): string | undefined {
    return this.contractOptions().some((o) => o.value === this.contractId()) ? this.contractId() : undefined;
  }

  readonly lines = signal<DraftLine[]>([emptyLine()]);
  readonly attempted = signal(false);
  readonly tab = signal<'hang' | 'phieu' | 'hoa-don' | 'tra-hang' | 'nhat-ky'>('hang');

  // ---------- gửi email: đơn mua hàng cho nhà cung cấp + PDF ----------
  private readonly emailDlg = viewChild<EmailComposeComponent>('emailDlg');
  readonly canEmail = computed(() => this.auth.can('email.send'));

  email(): void {
    const o = this.order();
    if (!o) return;
    const s = this.data.suppliers().find((x) => x.id === o.supplierId);
    void this.emailDlg()?.open({
      kind: 'purchase_order', docId: o.id, docCode: o.code, to: [s?.email], partner: s?.name,
      vars: { ten_khach: s?.name, so_chung_tu: o.code, ngay: formatDay(o.date), tong_tien: o.totalValue === null ? '' : formatVnd(o.totalValue) },
      pdf: { filename: pdfName('Don mua hang', o.code) },
    });
  }
  /** A save or status change the server refused (or that could not reach it). */
  readonly busy = signal(false);

  readonly vatRates = VAT_RATES;
  readonly statusLabel = PURCHASE_ORDER_STATUS_LABEL;
  readonly statusClass = purchaseOrderStatusClass;
  readonly money = formatVnd;
  readonly words = vndInWords;
  readonly day = formatDay;

  constructor() {
    // Load the draft from the order once per id (not on every store change, or edits would be lost).
    effect(() => {
      const id = this.id();
      untracked(() => {
        const o = this.order();
        // "Lập đơn nhập" from a supplier passes ?ncc=<id> to pre-select it.
        // Hoặc ?contractId=… từ hợp đồng mua: nhà cung cấp và hợp đồng điền sẵn.
        const fromContract = !id ? this.data.contracts().find((c) => c.id === this.route.snapshot.queryParamMap.get('contractId') && c.kind === 'MUA' && c.status === 'DANG_THUC_HIEN') : undefined;
        const fromQuery = this.route.snapshot.queryParamMap.get('ncc') ?? fromContract?.partnerId ?? '';
        const preset = !id && this.data.suppliers().some((s) => s.id === fromQuery && s.isActive) ? fromQuery : '';
        this.supplierId.set(o?.supplierId ?? preset);
        this.date.set(o ? o.date.slice(0, 10) : isoDay(new Date()));
        this.expectedDate.set(o?.expectedDate ?? '');
        this.note.set(o?.note ?? '');
        this.currency.set(o?.currency ?? '');
        this.exchangeRate.set(o?.exchangeRate ?? null);
        this.contractId.set(o?.contractId ?? fromContract?.id ?? '');
        // "Gợi ý lập đơn nhập" (Tồn kho) hands over the lines to buy in history.state — nothing is saved until Lập đơn.
        const handed = id ? null : (history.state as Partial<ReorderDraft> | null);
        const reorder = handed?.reorder ?? [];
        this.baseline = '';
        this.lines.set(o ? o.lines.map((l) => this.toDraft(l)) : reorder.length ? reorder.map((r) => this.suggested(r.productId, r.quantity)) : [emptyLine()]);
        this.attempted.set(false);
        this.tab.set('hang');
        this.page.set(1);
        if (id) this.toast.fromNavigation();
        else if (reorder.length) this.toast.success(`Đã điền ${reorder.length} vật tư ${handed?.reorderSource === 'production' ? 'sản xuất còn thiếu' : 'dưới tồn tối thiểu theo gợi ý'}. Xem lại số lượng, giá rồi bấm Tạo đơn mua hàng.`);
        // A suggested order counts as unsaved work: leaving asks first.
        if (!reorder.length) this.baseline = this.snapshot();
      });
    });
  }

  // ---------- lookups ----------
  private readonly productById = computed(() => new Map(this.data.products().map((p) => [p.id, p])));
  readonly supplier = computed(() => this.data.suppliers().find((s) => s.id === this.supplierId()));
  /** NCC đang hợp tác (và NCC đang chọn), Mã tăng dần — tìm theo mã, tên, số điện thoại, mã số thuế. */
  readonly supplierOptions = computed<SearchOption[]>(() =>
    this.data.suppliers().filter((s) => s.isActive || s.id === this.supplierId())
      .sort((a, b) => a.code.localeCompare(b.code, 'vi', { numeric: true }))
      .map((s) => ({ value: s.id, code: s.code, label: s.name, hint: s.contactPhone, search: s.taxCode })),
  );
  // Danh mục hàng của NCC đang chọn: productId → giá mua (đơn vị cơ bản).
  private readonly catalog = computed(() => {
    const sup = this.supplierId();
    return new Map(this.data.supplierProducts().filter((c) => c.supplierId === sup).map((c) => [c.productId, c.purchasePrice]));
  });
  // Bought items: everything except Thành phẩm (made in-house); the supplier's catalog first.
  readonly productOptions = computed(() => {
    const cat = this.catalog();
    return this.data.products()
      .filter((p) => p.type !== 'THANH_PHAM' && p.isActive)
      .sort((a, b) => Number(cat.has(b.id)) - Number(cat.has(a.id)) || a.name.localeCompare(b.name, 'vi'));
  });
  readonly stock = computed(() => {
    const m = new Map<string, number>();
    for (const s of this.data.stockLevels()) m.set(s.productId, (m.get(s.productId) ?? 0) + s.quantity);
    return m;
  });
  readonly creatorName = computed(() => {
    const email = this.order()?.createdBy;
    if (!email) return 'Bạn (người đang đăng nhập)';
    return this.data.users().find((u) => u.email === email)?.name ?? email;
  });

  product(id: string): Product | undefined {
    return this.productById().get(id);
  }

  units(productId: string): UnitOption[] {
    const p = this.product(productId);
    if (!p) return [];
    return [
      { value: '', label: p.baseUnit, ratio: 1 },
      ...p.unitConversions.map((u) => ({ value: u.unitName, label: u.unitName, ratio: u.ratioToBaseUnit })),
    ];
  }

  private ratio(l: DraftLine): number {
    return this.units(l.productId).find((u) => u.value === l.unitName)?.ratio ?? 1;
  }

  // Rows shown in the grid: the draft while editing, the saved order while viewing.
  readonly rows = computed<DraftLine[]>(() => {
    const o = this.order();
    return this.editable() || !o ? this.lines() : o.lines.map((l) => this.toDraft(l));
  });

  private toDraft(l: PurchaseOrderLine): DraftLine {
    return {
      key: newKey(),
      productId: l.productId,
      unitName: l.unitName ?? '',
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      unitPriceFx: l.unitPriceFx ?? null,
      vatRate: l.vatRate ?? 0,
      warehouseId: l.warehouseId ?? '',
      receivedQuantity: l.receivedQuantity,
    };
  }

  private toLine(d: DraftLine): PurchaseOrderLine {
    const ratio = this.ratio(d);
    return {
      productId: d.productId,
      quantity: d.quantity ?? 0,
      unitPrice: d.unitPrice ?? 0,
      unitPriceFx: this.currency() && d.unitPriceFx != null ? d.unitPriceFx : undefined,
      receivedQuantity: d.receivedQuantity,
      unitName: d.unitName || undefined,
      ratioToBase: ratio !== 1 ? ratio : undefined,
      vatRate: d.vatRate,
      warehouseId: d.warehouseId || undefined,
    };
  }

  amount(d: DraftLine): number {
    return lineAmount(this.toLine(d));
  }

  vat(d: DraftLine): number {
    return lineVat(this.toLine(d));
  }

  remaining(d: DraftLine): number {
    return lineRemaining(this.toLine(d));
  }

  unitLabel(d: DraftLine): string {
    return d.unitName || this.product(d.productId)?.baseUnit || '—';
  }

  warehouseName(id: string): string {
    return this.data.warehouses().find((w) => w.id === id)?.name ?? '—';
  }

  // Grid pagination (MISA: "Số dòng/trang"); totals always cover every line.
  // ---------- bản in (xem đơn đã lưu) ----------
  printSupplier(o: PurchaseOrder) {
    return this.data.suppliers().find((s) => s.id === o.supplierId);
  }

  readonly printTotals = computed(() => {
    const o = this.order();
    return o ? orderTotals(o.lines) : null;
  });

  readonly printRows = computed(() => {
    const o = this.order();
    if (!o) return [];
    return o.lines.map((l, i) => {
      const p = this.product(l.productId);
      return {
        i, code: p?.code ?? '', name: p?.name ?? l.productId, unit: l.unitName ?? p?.baseUnit ?? '', qty: l.quantity, price: l.unitPrice,
        amount: lineAmount(l), vatRate: l.vatRate ?? 0, vat: lineVat(l),
      };
    });
  });

  readonly page = signal(1);
  readonly pageSize = signal(20);
  readonly pageStart = computed(() => (this.page() - 1) * this.pageSize());
  readonly pagedRows = computed(() => this.rows().slice(this.pageStart(), this.pageStart() + this.pageSize()));

  readonly validLines = computed(() => this.rows().filter((l) => l.productId && (l.quantity ?? 0) > 0));
  readonly totals = computed(() => orderTotals(this.validLines().map((l) => this.toLine(l))));
  readonly totalQuantity = computed(() => this.validLines().reduce((s, l) => s + (l.quantity ?? 0), 0));

  // What still blocks saving — shown in the action bar, first one only.
  readonly issues = computed(() => {
    const out: string[] = [];
    if (!this.supplierId()) out.push('Chọn nhà cung cấp');
    if (!this.date()) out.push('Chọn ngày đặt hàng');
    if (this.currency() && !((this.exchangeRate() ?? 0) > 0)) out.push(`Nhập tỷ giá ${this.currency()}`);
    this.lines().forEach((l, i) => {
      if (l.productId && !((l.quantity ?? 0) > 0)) out.push(`Dòng ${i + 1}: nhập số lượng đặt`);
      if (!l.productId && (l.quantity ?? 0) > 0) out.push(`Dòng ${i + 1}: chọn hàng hoá`);
    });
    if (!this.validLines().length) out.push('Thêm ít nhất một dòng hàng có số lượng');
    return out;
  });

  // ---------- grid editing ----------
  setCurrency(currency: string): void {
    this.currency.set(currency);
    if (!currency) this.exchangeRate.set(null);
    this.lines.update((ls) => ls.map((l) => ({ ...l, unitPriceFx: null })));
  }

  setExchangeRate(rate: number | null): void {
    this.exchangeRate.set(rate);
    if ((rate ?? 0) > 0) this.lines.update((ls) => ls.map((l) => (l.unitPriceFx == null ? l : { ...l, unitPrice: fromFx(l.unitPriceFx, rate!) })));
  }

  setPriceFx(i: number, fx: number | null): void {
    const rate = this.exchangeRate() ?? 0;
    this.patch(i, { unitPriceFx: fx, ...(fx != null && rate > 0 ? { unitPrice: fromFx(fx, rate) } : {}) });
  }

  /** Gợi ý giá ngoại tệ của dòng đang có giá VND (giá mua gần nhất). */
  fxOf(vnd: number | null): number | null {
    const rate = this.exchangeRate() ?? 0;
    return vnd && rate > 0 ? toFx(vnd, rate) : null;
  }

  patch(i: number, change: Partial<DraftLine>): void {
    this.lines.update((ls) => ls.map((l, j) => (j === i ? { ...l, ...change } : l)));
  }

  /** A line for a suggested vật tư: what picking it would fill in, plus the quantity (ĐVT chính). */
  private suggested(productId: string, quantity: number): DraftLine {
    const p = this.product(productId);
    return {
      ...emptyLine(), productId, quantity, unitPrice: this.lastPrice(productId), vatRate: p?.vatRate ?? 0,
      warehouseId: p?.defaultWarehouseId ?? this.data.warehouses()[0]?.id ?? '',
    };
  }

  setProduct(i: number, productId: string): void {
    const p = this.product(productId);
    this.patch(i, {
      productId,
      unitName: '',
      unitPrice: this.lastPrice(productId),
      vatRate: p?.vatRate ?? 0,
      warehouseId: p?.defaultWarehouseId ?? this.data.warehouses()[0]?.id ?? '',
    });
  }

  setUnit(i: number, unitName: string): void {
    const l = this.lines()[i];
    const before = this.ratio(l);
    const after = this.units(l.productId).find((u) => u.value === unitName)?.ratio ?? 1;
    // Keep the price consistent with the new unit (1 Bó = 10 Cây → price × 10).
    const price = l.unitPrice !== null ? Math.round((l.unitPrice / before) * after) : null;
    this.patch(i, { unitName, unitPrice: price, unitPriceFx: null });
  }

  addLine(): void {
    this.lines.update((ls) => [...ls, emptyLine()]);
    // Jump to the page holding the new line.
    this.page.set(Math.ceil(this.lines().length / this.pageSize()));
  }

  removeLine(i: number): void {
    this.lines.update((ls) => (ls.length > 1 ? ls.filter((_, j) => j !== i) : [emptyLine()]));
    const last = Math.max(1, Math.ceil(this.lines().length / this.pageSize()));
    if (this.page() > last) this.page.set(last);
  }

  clearLines(): void {
    this.lines.set([emptyLine()]);
    this.page.set(1);
  }

  // Price in base units: the supplier's catalog price, else the last purchase price (0 if never bought).
  private lastPrice(productId: string): number {
    const listed = this.catalog().get(productId);
    if (listed !== undefined) return listed;
    const orders = [...this.data.purchaseOrders()].sort((a, b) => b.date.localeCompare(a.date));
    for (const o of orders) {
      const l = o.lines.find((x) => x.productId === productId);
      if (l) return Math.round(l.unitPrice / (l.ratioToBase ?? 1));
    }
    return 0;
  }

  // ---------- save ----------
  async save(): Promise<void> {
    this.attempted.set(true);
    if (this.issues().length || this.busy()) return;
    const draft = {
      supplierId: this.supplierId(),
      date: this.date(),
      expectedDate: this.expectedDate() || undefined,
      note: this.note().trim(),
      contractId: this.effectiveContract(),
      currency: this.currency() || undefined,
      exchangeRate: this.currency() ? this.exchangeRate() ?? undefined : undefined,
      lines: this.validLines().map((l) => this.toLine(l)),
    };
    const id = this.id();
    const o = await this.attempt(() => (this.mode() === 'edit' && id ? this.orders.update(id, draft) : this.orders.create(draft)));
    if (!o) return;
    this.baseline = this.snapshot();
    this.router.navigate(['/mua-hang', o.id], { state: { notice: this.mode() === 'edit' ? 'Đã lưu thay đổi.' : `Đã tạo đơn ${o.code}. ${this.nextCode.noteIfChanged('DN', o.code)}`.trim() } });
  }

  /** Runs a save; on failure shows why and answers null. */
  private async attempt<T>(save: () => Promise<T>): Promise<T | null> {
    this.busy.set(true);
    try {
      return await save();
    } catch (e) {
      this.toast.error(errorText(e));
      return null;
    } finally {
      this.busy.set(false);
    }
  }

  cancelEditing(): void {
    this.baseline = this.snapshot();
    const id = this.id();
    if (id) this.router.navigate(['/mua-hang', id]);
    else this.router.navigateByUrl('/mua-hang');
  }

  // ---------- status actions (view) ----------
  readonly canEdit = computed(() => !!this.order() && canEdit(this.order()!.status));
  readonly canSend = computed(() => !!this.order() && canSend(this.order()!.status));
  readonly canReceive = computed(() => !!this.order() && canReceive(this.order()!.status));
  readonly canComplete = computed(() => !!this.order() && canComplete(this.order()!.status));
  readonly canCancel = computed(() => !!this.order() && canCancel(this.order()!));
  readonly percent = computed(() => (this.order() ? receivedPercent(this.order()!) : 0));

  /** Đơn chưa nhận đủ thì nhà cung cấp còn hẹn hoặc dời ngày giao được. */
  readonly canSetExpected = computed(() => this.auth.can('purchase.update') && (this.canEdit() || this.canReceive()));
  readonly expectedLate = computed(() => { const o = this.order(); return !!o?.expectedDate && canReceive(o.status) && o.expectedDate < isoDay(new Date()); });

  async saveExpected(): Promise<void> {
    if ((await this.attempt(() => this.orders.setExpectedDate(this.id()!, this.expectedDate()).then(() => true))) === null) return;
    this.toast.success(this.expectedDate() ? 'Đã lưu ngày hẹn giao.' : 'Đã bỏ ngày hẹn giao.');
  }

  async send(): Promise<void> {
    if ((await this.attempt(() => this.orders.send(this.id()!).then(() => true))) === null) return;
    this.toast.success('Đã chuyển đơn sang "Đã gửi NCC".');
  }

  async complete(): Promise<void> {
    if ((await this.attempt(() => this.orders.complete(this.id()!).then(() => true))) === null) return;
    this.toast.success('Đơn đã hoàn tất.');
  }

  async askCancel(): Promise<void> {
    const id = this.id();
    if (!id) return;
    const done = await this.dialogs.form({
      title: `Huỷ đơn ${this.order()?.code ?? ''}?`, message: 'Đơn huỷ không gửi NCC và không nhận hàng được nữa.',
      confirmLabel: 'Huỷ đơn', cancelLabel: 'Không huỷ', tone: 'danger', fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }],
      run: (v) => this.orders.cancel(id, v['reason']),
    });
    if (done) this.toast.success('Đã huỷ đơn.');
  }

  async askCancelReturn(r: PurchaseReturn): Promise<void> {
    const id = this.id();
    if (!id) return;
    const done = await this.dialogs.form({
      title: `Huỷ phiếu trả ${r.code}?`, message: `Phiếu xuất kho ${r.voucherCode || ''} bị huỷ (hàng nhập lại kho), công nợ phải trả tăng lại.`,
      confirmLabel: 'Huỷ phiếu trả', cancelLabel: 'Không huỷ', tone: 'danger', fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }],
      run: (v) => this.orders.cancelReturn(id, r.id, v['reason']),
    });
    if (done) this.toast.success(`Đã huỷ phiếu trả ${r.code} — hàng nhập lại kho, công nợ phải trả tính lại.`);
  }

  openReceive(): void {
    this.receiveDialog()?.open();
  }

  onReceived(message: string): void {
    this.toast.success(message);
    this.tab.set('phieu');
  }

  // ---------- hoá đơn GTGT của NCC cho từng lần nhận ----------
  readonly supplierInvoices = computed(() => this.order()?.receipts ?? []);
  readonly missingInvoices = computed(() => this.supplierInvoices().filter((r) => !r.invoiceNo).length);
  readonly canEditInvoice = computed(() => this.auth.can('purchase.receive') || this.auth.can('accounting.manual'));
  /** Lần nhận đang sửa hoá đơn, và các ô đang nhập. */
  readonly editingInvoice = signal<string | null>(null);
  readonly invSeries = signal('');
  readonly invNo = signal('');
  readonly invDate = signal('');
  readonly invError = signal('');

  editInvoice(r: PurchaseReceipt): void {
    this.invSeries.set(r.invoiceSeries ?? '');
    this.invNo.set(r.invoiceNo ?? '');
    this.invDate.set(r.invoiceDate ?? '');
    this.invError.set('');
    this.editingInvoice.set(r.id);
  }

  async saveInvoice(): Promise<void> {
    const id = this.editingInvoice();
    if (!id) return;
    if ((this.invSeries().trim() || this.invDate()) && !this.invNo().trim()) {
      this.invError.set('Nhập số hoá đơn (hoặc xoá ký hiệu và ngày hoá đơn).');
      return;
    }
    const o = await this.attempt(() => this.orders.setReceiptInvoice(this.id()!, id, {
      invoiceSeries: this.invSeries().trim() || undefined, invoiceNo: this.invNo().trim() || undefined, invoiceDate: this.invDate() || undefined,
    }));
    if (o) {
      this.editingInvoice.set(null);
      this.toast.success('Đã lưu hoá đơn nhà cung cấp.');
    }
  }

  // ---------- trả lại hàng mua (as MISA) ----------
  readonly returns =computed(() => this.order()?.returns ?? []);
  readonly activeReturns = computed(() => this.returns().filter((r) => !r.isCancelled).length);
  /** Hàng đã nhận của một đơn chưa huỷ có thể trả lại nhà cung cấp. */
  readonly canReturn = computed(() => {
    const o = this.order();
    return !!o && this.auth.can('purchase.return') && o.status !== 'HUY' && o.lines.some((l) => (l.receivedQuantity ?? 0) > 0);
  });

  openReturn(): void {
    this.returnDialog()?.open();
  }

  onReturned(message: string): void {
    this.toast.success(message);
    this.tab.set('tra-hang');
  }

  returnItems(r: PurchaseReturn): string {
    const o = this.order();
    return r.lines.map((x) => {
      const l = o?.lines.find((y) => y.id === x.orderLineId);
      const p = l ? this.data.products().find((q) => q.id === l.productId) : undefined;
      return `${p?.code ?? '?'} × ${x.quantity.toLocaleString('vi-VN')}`;
    }).join(', ');
  }

  // Phiếu nhập kho created from this order (new receipts carry purchaseOrderId; demo ones the code).
  readonly receipts = computed(() => {
    const o = this.order();
    if (!o) return [];
    return this.data.warehouseVouchers()
      .filter((v) => v.type === 'NHAP' && (v.purchaseOrderId === o.id || (v.reason ?? '').includes(o.code)))
      .sort((a, b) => b.date.localeCompare(a.date) || b.code.localeCompare(a.code));
  });

  receiptQty(v: { lines?: { delta: number }[] }): number {
    return (v.lines ?? []).reduce((s, l) => s + l.delta, 0);
  }

  // ---------- unsaved changes + Ctrl+S ----------
  private baseline = '';

  private snapshot(): string {
    return JSON.stringify([this.supplierId(), this.date(), this.expectedDate(), this.note(), this.contractId(), this.currency(), this.exchangeRate(), this.lines().map(({ key, ...line }) => line)]);
  }

  hasUnsavedChanges(): boolean {
    return this.editable() && this.snapshot() !== this.baseline;
  }

  @HostListener('window:beforeunload', ['$event'])
  onBeforeUnload(e: BeforeUnloadEvent): void {
    warnBeforeUnload(e, this.hasUnsavedChanges());
  }

  @HostListener('document:keydown', ['$event'])
  onKeydown(e: KeyboardEvent): void {
    if (!this.editable() || !isSaveShortcut(e)) return;
    e.preventDefault();
    this.save();
  }
}
