/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { PartnerOpeningRow } from '../../core/models/stock-book.models';
import { AccountingService } from '../../core/services/accounting.service';
import { DataStore } from '../../core/services/data-store.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { SearchOption, SearchSelectComponent } from '../../shared/search-select/search-select.component';

/** Số dư đầu kỳ của 131 / 331 theo từng khách hàng, nhà cung cấp; nằm trong trang Số dư đầu kỳ. */
@Component({
  selector: 'app-opening-partners',
  standalone: true,
  imports: [FormsModule, NavIconComponent, MoneyInputDirective, SearchSelectComponent],
  template: `
    @if (locked()) { <div class="notice" role="status">Số dư đầu năm {{ period() }} do đóng sổ năm {{ period() - 1 }} chuyển sang. Mở lại năm {{ period() - 1 }} nếu cần sửa.</div> }
    @if (unassigned(); as u) { <div class="notice" role="status">Số dư đầu kỳ của TK {{ code() }} còn {{ money(u) }} chưa gắn {{ who() }} nào. Khi lưu ở đây, số dư của TK {{ code() }} sẽ bằng tổng các dòng bên dưới.</div> }

    <dl class="list-totals">
      <div><dt>Tổng dư Nợ</dt><dd class="num">{{ money(sum('debit')) }}</dd></div>
      <div><dt>Tổng dư Có</dt><dd class="num">{{ money(sum('credit')) }}</dd></div>
    </dl>

    @if (editable()) {
      <div class="toolbar">
        <app-search-select #picker [ariaLabel]="'Thêm ' + who()" [options]="options()" value="" [placeholder]="'Thêm ' + who() + '…'" (valueChange)="add($event); picker.value.set('')" />
        <button type="button" class="btn btn-primary" [disabled]="saving()" (click)="save()"><app-nav-icon name="check" />Lưu số dư {{ who() }}</button>
      </div>
    }

    <div class="rp-surface rp-grid">
      <table class="line-table book-table">
        <thead><tr>
          <th scope="col">Mã</th><th scope="col">{{ code() === '131' ? 'Khách hàng' : 'Nhà cung cấp' }}</th><th scope="col" class="r">Dư Nợ</th><th scope="col" class="r">Dư Có</th>
          @if (editable()) { <th scope="col"><span class="visually-hidden">Bỏ dòng</span></th> }
        </tr></thead>
        <tbody>
          @for (r of rows(); track r.partnerId) {
            <tr>
              <td class="code">{{ r.code }}</td><td>{{ r.name }}</td>
              <td class="r"><input type="text" appMoney class="num money-cell" placeholder="0" [attr.aria-label]="'Dư Nợ ' + r.name" [(ngModel)]="r.debit" [disabled]="!editable()" /></td>
              <td class="r"><input type="text" appMoney class="num money-cell" placeholder="0" [attr.aria-label]="'Dư Có ' + r.name" [(ngModel)]="r.credit" [disabled]="!editable()" /></td>
              @if (editable()) { <td class="r"><button type="button" class="icon-action" [attr.aria-label]="'Bỏ ' + r.name" title="Bỏ dòng" (click)="remove(r.partnerId)"><app-nav-icon name="x" /></button></td> }
            </tr>
          } @empty { <tr><td class="book-none" [attr.colspan]="editable() ? 5 : 4">Chưa có số dư đầu kỳ của {{ who() }} nào.</td></tr> }
        </tbody>
      </table>
    </div>
  `,
  styles: ['.money-cell { width: 11rem; text-align: right; }'],
})
export class OpeningPartnersComponent {
  private readonly svc = inject(AccountingService);
  private readonly store = inject(DataStore);
  private readonly toast = inject(ToastService);
  readonly code = input.required<'131' | '331'>();
  readonly period = input.required<number>();
  readonly canEdit = input(false);
  /** Số dư mới của TK sau khi lưu. */
  readonly saved = output<{ code: string; debit: number; credit: number }>();

  readonly rows = signal<PartnerOpeningRow[]>([]);
  readonly locked = signal(false);
  readonly saving = signal(false);
  readonly unassigned = signal(0);
  readonly loaded = signal(false);
  readonly editable = computed(() => this.canEdit() && this.loaded() && !this.locked());
  readonly who = computed(() => (this.code() === '131' ? 'khách hàng' : 'nhà cung cấp'));
  readonly money = formatVnd;
  readonly options = computed<SearchOption[]>(() => {
    const used = new Set(this.rows().map((r) => r.partnerId));
    const all: { id: string; code: string; name: string }[] = this.code() === '131' ? this.store.customers() : this.store.suppliers();
    return all.filter((p) => !used.has(p.id)).map((p) => ({ value: p.id, label: p.name, code: p.code }));
  });
  private run = 0;
  /** Các dòng như máy chủ đang giữ, để biết có gì chưa lưu. */
  private baseline = '';

  constructor() {
    effect(() => {
      const code = this.code(), period = this.period();
      untracked(() => void this.load(code, period));
    });
  }

  // Ô nhập sửa thẳng trên dòng (ngModel), nên tổng tính lại mỗi lần vẽ.
  sum(side: 'debit' | 'credit'): number { return this.rows().reduce((s, r) => s + (Number(r[side]) || 0), 0); }

  private snapshot(): string {
    return JSON.stringify(this.rows().map((r) => [r.partnerId, Number(r.debit) || 0, Number(r.credit) || 0]).filter(([, d, c]) => d || c));
  }

  /** Có số nhập chưa lưu (dòng để trống không tính). */
  hasUnsavedChanges(): boolean { return this.editable() && this.snapshot() !== this.baseline; }

  private async load(code: string, period: number) {
    const run = ++this.run;
    this.loaded.set(false);
    try {
      const v = await this.svc.partnerOpenings(code, String(period));
      if (run !== this.run) return;
      this.rows.set(v.rows);
      this.baseline = this.snapshot();
      this.locked.set(v.locked);
      this.unassigned.set(v.account.debit - v.account.credit - v.rows.reduce((s, r) => s + r.debit - r.credit, 0));
      this.loaded.set(true);
    } catch (e) {
      if (run !== this.run) return;
      this.rows.set([]);
      this.toast.error(errorText(e));
    }
  }

  add(id: string) {
    const list: { id: string; code: string; name: string }[] = this.code() === '131' ? this.store.customers() : this.store.suppliers();
    const p = list.find((x) => x.id === id);
    if (p) this.rows.update((rs) => [...rs, { partnerId: p.id, code: p.code, name: p.name, debit: 0, credit: 0 }]);
  }

  remove(id: string) { this.rows.update((rs) => rs.filter((r) => r.partnerId !== id)); }

  async save() {
    this.saving.set(true);
    try {
      const v = await this.svc.savePartnerOpenings(this.code(), String(this.period()), this.rows().map((r) => ({ partnerId: r.partnerId, debit: Number(r.debit) || 0, credit: Number(r.credit) || 0 })));
      this.rows.set(v.rows);
      this.baseline = this.snapshot();
      this.unassigned.set(0);
      this.saved.emit({ code: v.code, ...v.account });
      this.toast.success(`Đã lưu số dư đầu kỳ của ${v.rows.length} ${this.who()}.`);
    } catch (e) {
      this.toast.error(errorText(e));
    } finally {
      this.saving.set(false);
    }
  }
}
