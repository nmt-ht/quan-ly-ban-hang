import { Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { DataStore } from '../../../core/services/data-store.service';
import { CashAccount, CashAccountType } from '../../../core/models/domain.models';
import { NavIconComponent } from '../../../layout/nav-icon/nav-icon.component';
import { MoneyInputDirective } from '../../../shared/money-input.directive';
import { formatVnd } from '../../../shared/format.util';
import { CashVoucherService } from '../cash-voucher.service';
import { AllowedLinkDirective } from '../../../shared/allowed-link.directive';
import { errorText } from '../../../core/api/api.service';
import { VN_BANKS, bankNameOf } from '../../../shared/vietqr/vietqr';
import { VietQrComponent, qrReady } from '../../../shared/vietqr/vietqr.component';
import { SearchOption, SearchSelectComponent } from '../../../shared/search-select/search-select.component';
import { CURRENCIES } from '../../sales-orders/sales-order.rules';
import { ToastService } from '../../../core/services/toast.service';

interface Draft {
  id?: string;
  code: string;
  type: CashAccountType;
  name: string;
  bankName: string;
  bankBin: string;
  accountNumber: string;
  accountHolder: string;
  branch: string;
  openingBalance: number | null;
  currency: string; // '' = VND
  fxOpening: number | null;
  sortOrder: number | null;
  note: string;
  isDefault: boolean;
  isActive: boolean;
}

const EMPTY: Draft = {
  code: '', type: 'TIEN_MAT', name: '', bankName: '', bankBin: '', accountNumber: '', accountHolder: '', branch: '',
  openingBalance: null, currency: '', fxOpening: null, sortOrder: 0, note: '', isDefault: false, isActive: true,
};

// /thu-chi/tai-khoan — quỹ tiền mặt và các tài khoản ngân hàng; số dư tính riêng từng cái.
@Component({
  selector: 'app-cash-accounts',
  standalone: true,
  imports: [SearchSelectComponent, FormsModule, RouterLink, AllowedLinkDirective, NavIconComponent, MoneyInputDirective, VietQrComponent],
  templateUrl: './cash-accounts.component.html',
  styleUrls: [
    '../../purchase-orders/receive-goods-dialog/receive-goods-dialog.component.scss',
    '../../delivery-trips/trip-header-dialog/trip-header-dialog.component.scss',
    './cash-accounts.component.scss',
  ],
})
export class CashAccountsComponent {
  protected readonly toast = inject(ToastService);
  readonly data = inject(DataStore);
  private readonly svc = inject(CashVoucherService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  readonly money = formatVnd;
  readonly currencies = CURRENCIES.filter((c) => c !== 'VND');
  readonly dialogError = signal('');
  readonly saving = signal(false);
  /** A save the server refused (or that could not reach it). */
  readonly draft = signal<Draft>({ ...EMPTY });
  readonly attempted = signal(false);

  /** Phiếu chưa huỷ per tài khoản over the whole history, from the server (Pha 1.1). */
  private readonly voucherCount = signal<Record<string, number>>({});

  constructor() {
    void this.svc.refreshBalances();
    effect(() => {
      this.data.cashVouchers();
      untracked(() => this.svc.usage().then((u) => this.voucherCount.set(u.accounts), () => undefined));
    });
  }

  count(id: string): number {
    return this.voucherCount()[id] ?? 0;
  }

  readonly groups = computed(() => {
    const sorted = [...this.data.cashAccounts()].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name, 'vi'));
    return [
      { type: 'TIEN_MAT' as const, label: 'Tiền mặt', items: sorted.filter((a) => a.type === 'TIEN_MAT') },
      { type: 'NGAN_HANG' as const, label: 'Ngân hàng', items: sorted.filter((a) => a.type === 'NGAN_HANG') },
    ];
  });

  readonly total = computed(() => this.data.cashAccounts().filter((a) => a.isActive !== false).reduce((s, a) => s + a.balance, 0));

  open(a?: CashAccount): void {
    this.draft.set(a ? {
      id: a.id, code: a.code ?? '', type: a.type, name: a.name, bankName: a.bankName ?? '', bankBin: a.bankBin ?? '', accountNumber: a.accountNumber ?? '',
      accountHolder: a.accountHolder ?? '', branch: a.branch ?? '', openingBalance: a.openingBalance || null, currency: a.currency ?? '', fxOpening: a.fxOpening || null, sortOrder: a.sortOrder ?? 0,
      note: a.note ?? '', isDefault: !!a.isDefault, isActive: a.isActive !== false,
    } : { ...EMPTY, sortOrder: this.data.cashAccounts().length });
    this.attempted.set(false);
    this.dialog().nativeElement.showModal();
    setTimeout(() => document.getElementById('ca-name')?.focus());
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  // ---------- VietQR (Pha 2) ----------
  readonly banks = VN_BANKS;
  /** Ngân hàng A → Z, then "Ngân hàng khác" to type a BIN — searchable by tên, tên viết tắt, BIN. */
  readonly bankOptions: SearchOption[] = [
    ...[...VN_BANKS].sort((a, b) => a.name.localeCompare(b.name, 'vi')).map((b) => ({ value: b.bin, label: b.name, hint: b.bin })),
    { value: 'khac', label: 'Ngân hàng khác — nhập mã BIN' },
  ];
  readonly qrReady = qrReady;
  /** "" = chưa chọn, a BIN from the list, or "khac" to type one. */
  readonly bankChoice = computed(() => {
    const bin = this.draft().bankBin;
    return !bin ? '' : VN_BANKS.some((b) => b.bin === bin) ? bin : 'khac';
  });
  readonly otherBin = signal(false);

  pickBank(choice: string): void {
    this.otherBin.set(choice === 'khac');
    if (choice === 'khac' || !choice) return this.patch({ bankBin: choice === 'khac' ? this.draft().bankBin : '' });
    const name = bankNameOf(choice) ?? '';
    const d = this.draft();
    // Fill Ngân hàng when empty or when it still holds the previously picked bank's name.
    const autoName = !d.bankName.trim() || d.bankName === (bankNameOf(d.bankBin) ?? '');
    this.patch({ bankBin: choice, bankName: autoName ? name : d.bankName });
  }

  /** The draft as an account, for the QR preview. */
  readonly previewAccount = computed<CashAccount | null>(() => {
    const d = this.draft();
    return d.type === 'NGAN_HANG' && /^\d{6}$/.test(d.bankBin) && d.accountNumber.trim()
      ? { id: d.id ?? '', name: d.name, type: d.type, balance: 0, bankBin: d.bankBin, bankName: d.bankName, accountNumber: d.accountNumber.trim(), accountHolder: d.accountHolder }
      : null;
  });

  patch(change: Partial<Draft>): void {
    this.draft.update((d) => ({ ...d, ...change }));
  }

  readonly issues = computed(() => {
    const d = this.draft();
    const out: string[] = [];
    if (!d.name.trim()) out.push('Nhập tên tài khoản');
    if (d.type === 'NGAN_HANG' && !d.accountNumber.trim()) out.push('Nhập số tài khoản ngân hàng');
    if (d.type === 'NGAN_HANG' && d.bankBin.trim() && !/^\d{6}$/.test(d.bankBin.trim())) out.push('Mã ngân hàng (BIN) gồm 6 chữ số');
    if (d.currency && (d.fxOpening ?? 0) > 0 !== (d.openingBalance ?? 0) > 0) out.push('Số dư đầu của quỹ ngoại tệ cần cả số ngoại tệ và giá trị VND');
    const dupCode = d.code.trim() && this.data.cashAccounts().find((a) => a.id !== d.id && (a.code ?? '').toUpperCase() === d.code.trim().toUpperCase());
    if (dupCode) out.push(`Mã ${d.code.trim()} đã dùng cho ${dupCode.name}`);
    return out;
  });

  async save(): Promise<void> {
    this.attempted.set(true);
    if (this.issues().length || this.saving()) return;
    const d = this.draft();
    const bank = d.type === 'NGAN_HANG';
    this.saving.set(true);
    this.dialogError.set('');
    try {
    const a = await this.svc.saveAccount({
      id: d.id,
      code: d.code.trim() || undefined,
      type: d.type,
      name: d.name.trim(),
      bankName: bank ? d.bankName.trim() || undefined : undefined,
      bankBin: bank ? d.bankBin.trim() || undefined : undefined,
      accountNumber: bank ? d.accountNumber.trim() : undefined,
      accountHolder: bank ? d.accountHolder.trim() || undefined : undefined,
      branch: bank ? d.branch.trim() || undefined : undefined,
      openingBalance: d.openingBalance ?? 0,
      currency: d.currency || undefined,
      fxOpening: d.currency ? (d.fxOpening ?? 0) : undefined,
      sortOrder: d.sortOrder ?? 0,
      note: d.note.trim() || undefined,
      isDefault: d.isDefault && d.isActive,
      isActive: d.isActive,
    });
    this.close();
    this.toast.success(d.id ? `Đã lưu ${a.name}.` : `Đã thêm ${a.name}.`);
    } catch (e) {
      this.dialogError.set(errorText(e));
    } finally {
      this.saving.set(false);
    }
  }

  async toggleActive(a: CashAccount): Promise<void> {
    const on = a.isActive === false;
    try {
      await this.svc.setAccountActive(a.id, on);
    } catch (e) {
      this.toast.error(errorText(e));
      return;
    }
    this.toast.success(on ? `${a.name} dùng lại.` : `${a.name} ngừng dùng — phiếu cũ giữ nguyên, không chọn được khi lập phiếu mới.`);
  }
}
