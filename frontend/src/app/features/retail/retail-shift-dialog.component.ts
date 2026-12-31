import { Component, ElementRef, computed, inject, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { CASH_NOTES } from '../../shared/cash-notes';
import { formatDateTime, formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { RetailService } from './retail.service';
import { RetailShiftDetail, differenceText } from './retail-shift';

/** Hộp "Mở ca" (nhập tiền đầu ca) và "Kết ca" (đếm tiền theo mệnh giá, so với số phải có). */
@Component({
  selector: 'app-retail-shift-dialog',
  standalone: true,
  imports: [FormsModule, MoneyInputDirective, NavIconComponent],
  styleUrl: '../../shared/quick-create/quick-create-dialog.scss',
  styles: [`.shift-count { width: 6rem; text-align: right; } .qc-body { grid-auto-rows: max-content; }`],
  template: `
    <dialog #dialog class="qc-dialog" aria-labelledby="shift-title">
      <header class="qc-head">
        <div>
          <h2 id="shift-title">{{ closing() ? 'Kết ca ' + closing()!.code : 'Mở ca bán' }}</h2>
          <p class="subtitle">
            @if (closing(); as s) { {{ s.accountName }} · {{ s.openedByName }} mở lúc {{ time(s.openedAt) }} } @else { {{ account()?.name }} }
          </p>
        </div>
        <button type="button" class="icon-action" aria-label="Đóng" (click)="close()"><app-nav-icon name="x" /></button>
      </header>

      <div class="qc-body">
        @if (closing(); as s) {
          <dl class="list-totals span-2">
            <div><dt>Số đơn</dt><dd class="num">{{ s.orders }}</dd></div>
            <div><dt>Tiền đầu ca</dt><dd class="num">{{ vnd(s.openingAmount) }}</dd></div>
            <div><dt>Bán thu tiền mặt</dt><dd class="num">{{ vnd(s.cash.sales) }}</dd></div>
            <div><dt>Thu khác</dt><dd class="num">{{ vnd(s.cash.otherIn) }}</dd></div>
            <div><dt>Chi khác</dt><dd class="num">{{ vnd(s.cash.otherOut) }}</dd></div>
            <div><dt>Phải có trong quầy</dt><dd class="num">{{ vnd(s.cash.expected) }}</dd></div>
          </dl>
          <div class="span-2">
            <table class="line-table book-table">
              <thead><tr><th scope="col">Mệnh giá</th><th scope="col" class="r">Số tờ</th><th scope="col" class="r">Thành tiền</th></tr></thead>
              <tbody>
                @for (n of notes; track n) {
                  <tr>
                    <td class="num">{{ vnd(n) }}</td>
                    <td class="r"><input type="number" min="0" step="1" class="num shift-count" [ngModel]="counts()[n] ?? null" (ngModelChange)="setCount(n, $event)" [attr.aria-label]="'Số tờ ' + vnd(n)" /></td>
                    <td class="r num">{{ counts()[n] ? vnd(n * counts()[n]) : '—' }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <dl class="list-totals span-2" role="status">
            <div><dt>Đếm được</dt><dd class="num">{{ vnd(counted()) }}</dd></div>
            <div><dt>Chênh lệch</dt><dd class="num" [class.text-danger]="diff() !== 0">{{ diffText(diff(), vnd) }}</dd></div>
          </dl>
          <div class="field span-2">
            <label for="shift-note">Ghi chú @if (diff() !== 0) { <span class="required-mark">*</span> }</label>
            <input id="shift-note" type="text" maxlength="500" [ngModel]="note()" (ngModelChange)="note.set($event)" />
            @if (diff() !== 0) { <span class="hint">Tiền lệch thì ghi lý do. Muốn đưa phần lệch vào sổ, lập biên bản ở Kiểm kê quỹ.</span> }
          </div>
        } @else {
          <div class="field span-2">
            <label for="shift-opening">Tiền có sẵn trong quầy</label>
            <input id="shift-opening" type="text" appMoney [ngModel]="opening()" (ngModelChange)="opening.set($event)" (keydown.enter)="save()" />
            <span class="hint">Tiền lẻ để thối cho khách. Không có thì để trống.</span>
          </div>
        }
      </div>

      <footer class="qc-foot">
        @if (error()) { <p class="notice is-error" role="alert">{{ error() }}</p> }
        <div class="toolbar">
          <button type="button" class="btn" (click)="close()">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="busy() || !!issue()" (click)="save()">
            <app-nav-icon name="check" />{{ closing() ? 'Kết ca' : 'Mở ca' }}
          </button>
        </div>
      </footer>
    </dialog>
  `,
})
export class RetailShiftDialogComponent {
  private readonly retail = inject(RetailService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  /** Ca vừa mở hoặc vừa kết. */
  readonly saved = output<void>();

  readonly notes = CASH_NOTES;
  readonly vnd = formatVnd;
  readonly time = formatDateTime;
  readonly diffText = differenceText;
  readonly account = signal<{ id: string; name: string } | null>(null);
  readonly closing = signal<RetailShiftDetail | null>(null);
  readonly opening = signal<number | null>(null);
  readonly counts = signal<Record<number, number>>({});
  readonly note = signal('');
  readonly busy = signal(false);
  readonly error = signal('');

  readonly counted = computed(() => CASH_NOTES.reduce((s, n) => s + n * (this.counts()[n] ?? 0), 0));
  readonly diff = computed(() => this.counted() - (this.closing()?.cash.expected ?? 0));
  readonly issue = computed(() => (this.closing() && this.diff() !== 0 && !this.note().trim() ? 'Ghi lý do chênh lệch' : ''));

  openFor(account: { id: string; name: string }): void {
    this.reset();
    this.account.set(account);
    this.dialog().nativeElement.showModal();
  }

  /** `shift` đọc lại từ máy chủ ngay trước khi mở, để số phải có gồm cả đơn vừa bán ở máy khác. */
  closeFor(shift: RetailShiftDetail): void {
    this.reset();
    this.closing.set(shift);
    this.dialog().nativeElement.showModal();
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  setCount(note: number, v: number | null): void {
    this.counts.update((c) => ({ ...c, [note]: Math.max(0, Math.floor(Number(v) || 0)) }));
  }

  async save(): Promise<void> {
    if (this.busy() || this.issue()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const s = this.closing();
      if (s) {
        await this.retail.closeShift(s.id, CASH_NOTES.map((value) => ({ value, count: this.counts()[value] ?? 0 })), this.note().trim());
      } else {
        await this.retail.openShift(this.account()!.id, this.opening() ?? 0);
      }
      this.close();
      this.saved.emit();
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }

  private reset(): void {
    this.closing.set(null);
    this.account.set(null);
    this.opening.set(null);
    this.counts.set({});
    this.note.set('');
    this.error.set('');
  }
}
