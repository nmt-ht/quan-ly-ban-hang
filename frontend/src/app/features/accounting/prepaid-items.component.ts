/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AccountingService, PrepaidItemInput } from '../../core/services/accounting.service';
import { AuthService } from '../../core/services/auth.service';
import { errorText } from '../../core/api/api.service';
import { PrepaidItemView } from '../../core/models/domain.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { MonthPickerComponent } from '../../shared/month-picker/month-picker.component';
import { formatDay, isoDay } from '../../shared/period';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { newestFirst } from '../../shared/column-sort';
import { ToastService } from '../../core/services/toast.service';

function blankForm(): PrepaidItemInput {
  return { name: '', cost: 0, startDate: isoDay(new Date()), allocationMonths: 12, expenseAccount: '642', fundingAccount: '153', department: '', quantity: 1 };
}

/** /ke-toan/cong-cu-dung-cu — công cụ dụng cụ & chi phí trả trước (TK 242), phân bổ theo tháng. */
@Component({
  selector: 'app-accounting-prepaid-items',
  standalone: true,
  imports: [DateInputDirective, FormsModule, NavIconComponent, DataTableComponent, MoneyInputDirective, MonthPickerComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Công cụ dụng cụ</h1>
        <p class="subtitle">Ghi nhận vào TK 242 rồi phân bổ đều theo tháng: Nợ chi phí / Có 242. Hỏng, mất thì ghi giảm một phần hoặc tất cả: phần chưa phân bổ vào chi phí một lần.</p>
      </div>
      @if (canManage && !showForm()) {
        <div class="toolbar">
          <button type="button" class="btn btn-primary" (click)="showForm.set(!showForm())"><app-nav-icon name="plus" />Thêm CCDC</button>
        </div>
      }
    </div>

    @if (showForm() && canManage) {
      <section class="card section-block" aria-labelledby="cc-form">
        <h2 id="cc-form" class="form-section-title">Thêm công cụ dụng cụ</h2>
        <div class="form-grid-3">
          <div class="field span-2">
            <label for="cc-name">Tên <span class="required-mark">*</span></label>
            <input id="cc-name" type="text" maxlength="200" [(ngModel)]="form.name" />
          </div>
          <div class="field">
            <label for="cc-cost">Giá trị <span class="required-mark">*</span></label>
            <input id="cc-cost" type="text" appMoney class="num money-field" placeholder="0" [(ngModel)]="form.cost" />
          </div>
          <div class="field">
            <label for="cc-qty">Số lượng</label>
            <input id="cc-qty" type="number" min="1" class="num" [(ngModel)]="form.quantity" />
          </div>
          <div class="field">
            <label for="cc-dep">Bộ phận sử dụng</label>
            <input id="cc-dep" type="text" maxlength="120" placeholder="VD: Kho, Cửa hàng" [(ngModel)]="form.department" />
          </div>
          <div class="field">
            <label for="cc-start">Bắt đầu phân bổ</label>
            <input id="cc-start" appDate [(ngModel)]="form.startDate" />
          </div>
          <div class="field">
            <label for="cc-months">Số tháng</label>
            <input id="cc-months" type="number" min="1" class="num" [(ngModel)]="form.allocationMonths" />
          </div>
          <div class="field">
            <label for="cc-exp">TK chi phí</label>
            <input id="cc-exp" type="text" class="num" maxlength="6" [(ngModel)]="form.expenseAccount" />
          </div>
          <div class="field">
            <label for="cc-fund">TK đối ứng</label>
            <select id="cc-fund" [(ngModel)]="form.fundingAccount">
              <option value="153">153 — Công cụ, dụng cụ</option>
              <option value="111">111 — Tiền mặt</option>
              <option value="112">112 — Tiền gửi NH</option>
              <option value="331">331 — Phải trả người bán</option>
            </select>
          </div>
        </div>
      </section>

      <div class="form-actions-bar">
        <span class="hint" role="status">Điền thông tin rồi bấm Lưu</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="showForm.set(false)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="saving()" (click)="save()"><app-nav-icon name="check" />Lưu công cụ dụng cụ</button>
        </div>
      </div>
    } @else {

    @if (canAllocate) {
      <div class="filters-bar">
        <label class="filter-label" for="cc-period">Phân bổ kỳ</label>
        <app-month-picker inputId="cc-period" ariaLabel="Kỳ phân bổ" [(value)]="period" />
        <button type="button" class="btn" [disabled]="allocating()" (click)="allocate()">Phân bổ</button>
        <button type="button" class="btn btn-danger-ghost" (click)="undoMonth()">Huỷ kỳ này</button>
      </div>
    }

    @if (items().length) {
      <dl class="list-totals">
        <div><dt>Khoản</dt><dd class="num">{{ items().length }}</dd></div>
        <div><dt>Tổng giá trị</dt><dd class="num">{{ money(totalCost()) }}</dd></div>
        <div><dt>Còn phải phân bổ</dt><dd class="num" [class.text-warning]="totalRemaining() > 0">{{ money(totalRemaining()) }}</dd></div>
      </dl>
    }

    <app-data-table [columns]="columns" [rows]="items()" [actions]="rowActions()" emptyTitle="Chưa có công cụ dụng cụ" emptyHint="Thêm công cụ dụng cụ để phân bổ chi phí hằng tháng." />
    }

    <ng-template #rowActionsTpl let-i>
      @if (canAllocate) {
        <span class="row-actions">
          @if (i.status === 'DANG_PHAN_BO') { <button type="button" class="btn row-act-btn" (click)="transfer(i)">Điều chuyển</button> }
          @if (i.status !== 'DA_GIAM') { <button type="button" class="btn row-act-btn" (click)="writeOff(i)">Ghi giảm</button> }
          @if (i.writeOffs.length) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="undo(i)">Huỷ ghi giảm</button> }
        </span>
      }
    </ng-template>
  `,
  styles: [`.money-field { text-align: right; } .filter-label { font-size: var(--text-sm); color: var(--color-muted); }`],
})
export class AccountingPrepaidItemsComponent {
  protected readonly toast = inject(ToastService);
  private readonly svc = inject(AccountingService);
  private readonly auth = inject(AuthService);
  readonly canManage = this.auth.can('accounting.manage_account');
  readonly canAllocate = this.auth.can('accounting.manual');
  readonly items = signal<PrepaidItemView[]>([]);
  readonly showForm = signal(false);
  readonly saving = signal(false);
  readonly allocating = signal(false);
  readonly money = formatVnd;
  private readonly dialogs = inject(ConfirmService);
  private readonly rowActionsRef = viewChild<TemplateRef<{ $implicit: PrepaidItemView }>>('rowActionsTpl');
  readonly rowActions = computed(() => this.rowActionsRef());
  period = isoDay(new Date()).slice(0, 7);
  form: PrepaidItemInput = blankForm();

  readonly columns: DataTableColumn<PrepaidItemView>[] = [
    { key: 'code', label: 'Mã', copy: true },
    { key: 'name', label: 'Tên' },
    { key: 'department', label: 'Bộ phận', format: (i) => i.department ?? '' },
    { key: 'quantity', label: 'SL', align: 'right', format: (i) => (i.status === 'DA_GIAM' ? '0' : String(i.quantity)) },
    { key: 'cost', label: 'Giá trị', align: 'right', format: (i) => formatVnd(i.cost) },
    { key: 'startDate', label: 'Bắt đầu', format: (i) => formatDay(i.startDate), mono: true },
    { key: 'allocationMonths', label: 'Số tháng', align: 'right', format: (i) => String(i.allocationMonths) },
    { key: 'monthly', label: 'PB / tháng', align: 'right', format: (i) => formatVnd(i.monthly) },
    { key: 'allocated', label: 'Đã phân bổ', align: 'right', format: (i) => formatVnd(i.allocated) },
    { key: 'remaining', label: 'Còn lại', align: 'right', format: (i) => formatVnd(i.remaining) },
    { key: 'status', label: 'Trạng thái', format: (i) => (i.status === 'DA_GIAM' ? `Ghi giảm ${formatDay(i.writeOffs[0].date)}` : `${i.status === 'HET_PHAN_BO' ? 'Đã phân bổ hết' : 'Đang phân bổ'}${i.writeOffs.length ? `, đã giảm ${i.writeOffs.reduce((s, w) => s + (w.quantity ?? 0), 0)}` : ''}`), badge: (i) => (i.status === 'DANG_PHAN_BO' ? 'badge-success' : 'badge-muted') },
  ];

  constructor() { this.load(); }

  totalCost(): number { return this.items().reduce((s, i) => s + i.cost, 0); }
  totalRemaining(): number { return this.items().reduce((s, i) => s + i.remaining, 0); }

  async load() {
    try { this.items.set((await this.svc.prepaidItems()).sort(newestFirst)); } catch (e) { this.toast.error(errorText(e)); }
  }

  async save() {
    this.toast.clear(); this.saving.set(true);
    try {
      await this.svc.createPrepaid({ ...this.form, cost: Number(this.form.cost), allocationMonths: Number(this.form.allocationMonths), quantity: Number(this.form.quantity) || 1, department: this.form.department?.trim() || undefined });
      this.toast.success('Đã thêm công cụ dụng cụ.'); this.showForm.set(false); this.form = blankForm();
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.saving.set(false); }
  }

  async transfer(i: PrepaidItemView) {
    const today = isoDay(new Date());
    const done = await this.dialogs.form({
      title: `Điều chuyển ${i.code} ${i.name}`,
      message: `Đang ở ${i.department ?? 'bộ phận chưa ghi'}, phân bổ vào TK ${i.expenseAccount}. Phân bổ từ tháng điều chuyển vào TK mới; không có bút toán.`,
      confirmLabel: 'Điều chuyển', tone: 'primary',
      fields: [
        { key: 'date', label: 'Ngày điều chuyển', type: 'date', required: true, value: today, max: today },
        { key: 'toDepartment', label: 'Bộ phận mới', required: true, maxLength: 120, placeholder: 'VD: Xưởng, Cửa hàng' },
        { key: 'toAccount', label: 'TK chi phí', value: i.expenseAccount, maxLength: 10, hint: '642 quản lý, 641 bán hàng, 154 sản xuất.' },
        { key: 'reason', label: 'Lý do', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 },
      ],
      run: (v) => this.svc.transferAsset({ assetId: i.id, date: v['date'], toDepartment: v['toDepartment'], toAccount: v['toAccount'] || undefined, reason: v['reason'] || undefined }, 'tool'),
    });
    if (!done) return;
    this.toast.success(`Đã điều chuyển ${i.code} sang ${done['toDepartment']}.`);
    await this.load();
  }

  async writeOff(i: PrepaidItemView) {
    const accounts = [...new Set([i.expenseAccount, '811'])];
    const left = i.remaining > 0 ? `${formatVnd(i.remaining)} chưa phân bổ${i.quantity > 1 ? `, chia đều cho ${i.quantity}` : ''}. Phần của số ghi giảm vào chi phí một lần và thôi phân bổ` : 'đã phân bổ hết nên chỉ giảm số lượng, không có bút toán';
    const done = await this.dialogs.form({
      title: `Ghi giảm ${i.code}?`,
      message: `${i.name}: ${left}. Huỷ ghi giảm được.`,
      confirmLabel: 'Ghi giảm', tone: 'primary',
      fields: [
        { key: 'date', label: 'Ngày ghi giảm', type: 'date', required: true, value: isoDay(new Date()), max: isoDay(new Date()) },
        ...(i.quantity > 1 ? [{ key: 'quantity', label: 'Số lượng ghi giảm', type: 'number' as const, required: true, value: String(i.quantity), hint: `Đang có ${i.quantity}.` }] : []),
        { key: 'reason', label: 'Lý do', required: true, maxLength: 300, placeholder: 'VD: Hỏng, mất' },
        { key: 'accountCode', label: 'Tài khoản nhận chi phí', type: 'select', value: i.expenseAccount, options: accounts.map((a) => ({ value: a, label: a === '811' ? '811 — Chi phí khác' : `${a} — theo tài khoản phân bổ` })) },
      ],
      run: (v) => this.svc.writeOffPrepaid(i.id, { date: v['date'], reason: v['reason'], accountCode: v['accountCode'] || undefined, quantity: v['quantity'] ? Number(v['quantity']) : undefined }),
    });
    if (!done) return;
    await this.load();
    const w = this.items().find((x) => x.id === i.id)?.writeOffs[0];
    this.toast.success(`Đã ghi giảm ${i.code}${w?.amount ? `: ${formatVnd(w.amount)} vào chi phí` : ''}.`);
  }

  async undo(i: PrepaidItemView) {
    const w = i.writeOffs[0];
    const ok = await this.dialogs.form({
      title: `Huỷ ghi giảm ${i.code}?`, message: `Lần ghi giảm ${w.quantity ? `${w.quantity} cái ` : ''}ngày ${formatDay(w.date)}: bút toán được đảo, số lượng và giá trị trở lại như trước.`,
      confirmLabel: 'Huỷ ghi giảm', cancelLabel: 'Không huỷ', tone: 'danger', fields: [], run: () => this.svc.undoWriteOff(i.id),
    });
    if (!ok) return;
    this.toast.success(`Đã huỷ ghi giảm ${i.code}.`);
    await this.load();
  }

  async undoMonth() {
    const month = this.period.split('-').reverse().join('/');
    const done = await this.dialogs.form({
      title: `Huỷ phân bổ tháng ${month}?`, message: 'Số đã phân bổ giảm lại, bút toán phân bổ tháng đó được đảo. Sau đó phân bổ lại được.',
      confirmLabel: 'Huỷ phân bổ', cancelLabel: 'Không huỷ', tone: 'danger', fields: [], run: () => this.svc.undoAllocation(this.period),
    });
    if (!done) return;
    this.toast.success(`Đã huỷ phân bổ tháng ${month}.`);
    await this.load();
  }

  async allocate() {
    this.toast.clear(); this.allocating.set(true);
    try {
      const r = await this.svc.allocatePrepaid(this.period);
      this.toast.success(r.total > 0 ? `Đã phân bổ ${r.count} khoản: ${formatVnd(r.total)}.` : 'Không có khoản nào để phân bổ (đã phân bổ kỳ này, chưa tới ngày bắt đầu, hoặc đã hết).');
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.allocating.set(false); }
  }
}
