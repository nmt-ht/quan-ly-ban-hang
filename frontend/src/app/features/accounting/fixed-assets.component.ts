/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AccountingService, FixedAssetInput } from '../../core/services/accounting.service';
import { AuthService } from '../../core/services/auth.service';
import { errorText } from '../../core/api/api.service';
import { DataStore } from '../../core/services/data-store.service';
import { CashOpsService } from '../cash-ops/cash-ops.service';
import { FixedAssetView } from '../../core/models/domain.models';
import { AssetAdjustmentKind } from '../../core/models/asset.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { MonthPickerComponent } from '../../shared/month-picker/month-picker.component';
import { formatDay, isoDay } from '../../shared/period';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { newestFirst } from '../../shared/column-sort';
import { ToastService } from '../../core/services/toast.service';

const newForm = (): FixedAssetInput => ({ name: '', cost: 0, usageStartDate: isoDay(new Date()), usefulLifeMonths: 12, expenseAccount: '642' });

interface DisposalForm {
  asset: FixedAssetView; date: string; reason: string; proceeds: number | null; vatRate: number; accountId: string; buyerName: string; buyerTaxCode: string; invoiceSeries: string; invoiceNo: string;
}

interface AdjustForm { asset: FixedAssetView; kind: AssetAdjustmentKind; date: string; reason: string; amount: number | null; cost: number | null; accumulated: number | null; remainingMonths: number | null; counterAccount: string }

/** /ke-toan/tai-san — tài sản cố định: trích khấu hao, nâng cấp, đánh giá lại, thanh lý hoặc nhượng bán. */
@Component({
  selector: 'app-accounting-fixed-assets',
  standalone: true,
  imports: [DateInputDirective, FormsModule, NavIconComponent, DataTableComponent, MoneyInputDirective, MonthPickerComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Tài sản cố định</h1>
        <p class="subtitle">Khấu hao đường thẳng (nguyên giá ÷ số tháng). Trích khấu hao: Nợ chi phí / Có 214. Thanh lý: Nợ 214, 811 / Có 211.</p>
      </div>
      @if (canManage && !showForm() && !disposing() && !adjusting()) {
        <div class="toolbar">
          <button type="button" class="btn btn-primary" (click)="showForm.set(!showForm())"><app-nav-icon name="plus" />Thêm tài sản</button>
        </div>
      }
    </div>

    @if (showForm() && canManage) {
      <section class="card section-block" aria-labelledby="ts-form">
        <h2 id="ts-form" class="form-section-title">Thêm tài sản cố định</h2>
        <div class="form-grid-3">
          <div class="field span-2">
            <label for="ts-name">Tên tài sản <span class="required-mark">*</span></label>
            <input id="ts-name" type="text" maxlength="200" [(ngModel)]="form.name" />
          </div>
          <div class="field">
            <label for="ts-cost">Nguyên giá <span class="required-mark">*</span></label>
            <input id="ts-cost" type="text" appMoney class="num money-field" placeholder="0" [(ngModel)]="form.cost" />
          </div>
          <div class="field">
            <label for="ts-start">Ngày đưa vào dùng</label>
            <input id="ts-start" appDate [(ngModel)]="form.usageStartDate" />
          </div>
          <div class="field">
            <label for="ts-months">Số tháng khấu hao</label>
            <input id="ts-months" type="number" min="1" class="num" [(ngModel)]="form.usefulLifeMonths" />
          </div>
          <div class="field">
            <label for="ts-acc">TK chi phí khấu hao</label>
            <input id="ts-acc" type="text" class="num" maxlength="6" placeholder="642" [(ngModel)]="form.expenseAccount" />
          </div>
          <div class="field">
            <label for="ts-dept">Bộ phận sử dụng</label>
            <input id="ts-dept" type="text" maxlength="120" list="ts-depts" placeholder="VD: Xưởng, Cửa hàng" [(ngModel)]="form.department" />
            <datalist id="ts-depts">@for (d of departments(); track d) { <option [value]="d"></option> }</datalist>
          </div>
          <div class="field span-2">
            <label for="ts-opening">Đã khấu hao trước khi dùng phần mềm</label>
            <input id="ts-opening" type="text" appMoney class="num money-field" placeholder="0" [(ngModel)]="form.openingAccumulated" />
            <span class="hint">Tài sản mua từ trước: nhập số hao mòn đã trích, phần mềm chỉ trích tiếp phần còn lại. Tài sản mới để trống.</span>
          </div>
        </div>
      </section>

      <div class="form-actions-bar">
        <span class="hint" role="status">Điền thông tin rồi bấm Lưu</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="showForm.set(false)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="saving()" (click)="save()"><app-nav-icon name="check" />Lưu tài sản</button>
        </div>
      </div>
    } @else if (disposing(); as d) {
      <section class="card section-block" aria-labelledby="tl-form">
        <h2 id="tl-form" class="form-section-title">Thanh lý {{ d.asset.code }} — {{ d.asset.name }}</h2>
        <dl class="list-totals">
          <div><dt>Nguyên giá</dt><dd class="num">{{ money(d.asset.cost) }}</dd></div>
          <div><dt>Đã hao mòn</dt><dd class="num">{{ money(d.asset.accumulated) }}</dd></div>
          <div><dt>Giá trị còn lại (vào TK 811)</dt><dd class="num">{{ money(d.asset.remaining) }}</dd></div>
          <div><dt>Khấu hao đã trích đến</dt><dd class="num">{{ d.asset.lastPeriod ? month(d.asset.lastPeriod) : 'Chưa trích' }}</dd></div>
        </dl>
        <div class="form-grid-3">
          <div class="field">
            <label for="tl-date">Ngày thanh lý <span class="required-mark">*</span></label>
            <input id="tl-date" appDate [max]="today" [ngModel]="d.date" (ngModelChange)="patch({ date: $event })" />
            <span class="hint">Trích khấu hao cho tháng này trước khi thanh lý, nếu cần tính tháng đó.</span>
          </div>
          <div class="field span-2">
            <label for="tl-reason">Lý do <span class="required-mark">*</span></label>
            <input id="tl-reason" type="text" maxlength="300" placeholder="VD: Máy hỏng, bán lại" [ngModel]="d.reason" (ngModelChange)="patch({ reason: $event })" />
          </div>
          <div class="field">
            <label for="tl-proceeds">Tiền thu được (chưa thuế)</label>
            <input id="tl-proceeds" type="text" appMoney class="num money-field" placeholder="0" [ngModel]="d.proceeds" (ngModelChange)="patch({ proceeds: $event })" />
            <span class="hint">Để trống nếu bỏ đi, mất, hỏng.</span>
          </div>
          @if (d.proceeds) {
            <div class="field">
              <label for="tl-vat">Thuế suất GTGT</label>
              <select id="tl-vat" [ngModel]="d.vatRate" (ngModelChange)="patch({ vatRate: +$event })">
                @for (v of vatRates; track v) { <option [ngValue]="v">{{ v }}%</option> }
              </select>
            </div>
            <div class="field">
              <label for="tl-account">Nhận tiền vào <span class="required-mark">*</span></label>
              <select id="tl-account" [ngModel]="d.accountId" (ngModelChange)="patch({ accountId: $event })">
                <option value="">— Chọn —</option>
                @for (a of accounts(); track a.id) { <option [value]="a.id">{{ a.name }}</option> }
              </select>
              <span class="hint">Lập phiếu thu {{ money(gross(d)) }}.</span>
            </div>
            <div class="field span-2">
              <label for="tl-buyer">Người mua</label>
              <input id="tl-buyer" type="text" maxlength="200" [ngModel]="d.buyerName" (ngModelChange)="patch({ buyerName: $event })" />
            </div>
            <div class="field">
              <label for="tl-tax">Mã số thuế người mua</label>
              <input id="tl-tax" type="text" class="num" maxlength="20" [ngModel]="d.buyerTaxCode" (ngModelChange)="patch({ buyerTaxCode: $event })" />
            </div>
            <div class="field">
              <label for="tl-series">Ký hiệu hoá đơn</label>
              <input id="tl-series" type="text" class="num" maxlength="20" [ngModel]="d.invoiceSeries" (ngModelChange)="patch({ invoiceSeries: $event })" />
            </div>
            <div class="field">
              <label for="tl-no">Số hoá đơn</label>
              <input id="tl-no" type="text" class="num" maxlength="30" [ngModel]="d.invoiceNo" (ngModelChange)="patch({ invoiceNo: $event })" />
              <span class="hint">Có số hoá đơn thì vào bảng kê bán ra.</span>
            </div>
          }
        </div>
      </section>

      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && disposalIssue()" role="status">{{ attempted() && disposalIssue() ? disposalIssue() : 'Điền thông tin rồi bấm Thanh lý' }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="disposing.set(null)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="saving()" (click)="dispose()"><app-nav-icon name="check" />Thanh lý tài sản</button>
        </div>
      </div>
    } @else if (adjusting(); as d) {
      <section class="card section-block" aria-labelledby="dg-form">
        <h2 id="dg-form" class="form-section-title">Điều chỉnh {{ d.asset.code }} — {{ d.asset.name }}</h2>
        <dl class="list-totals">
          <div><dt>Nguyên giá</dt><dd class="num">{{ money(d.asset.cost) }}</dd></div>
          <div><dt>Đã hao mòn</dt><dd class="num">{{ money(d.asset.accumulated) }}</dd></div>
          <div><dt>Giá trị còn lại</dt><dd class="num">{{ money(d.asset.remaining) }}</dd></div>
          <div><dt>Còn khấu hao</dt><dd class="num">{{ d.asset.monthsLeft ? d.asset.monthsLeft + ' tháng, ' + money(d.asset.monthly) + '/tháng' : 'Đã hết' }}</dd></div>
          <div><dt>Khấu hao đã trích đến</dt><dd class="num">{{ d.asset.lastPeriod ? month(d.asset.lastPeriod) : 'Chưa trích' }}</dd></div>
        </dl>
        <div class="filters-bar">
          <div class="segmented" role="group" aria-label="Loại điều chỉnh">
            <button type="button" [attr.aria-pressed]="d.kind === 'NANG_CAP'" (click)="patchAdjust({ kind: 'NANG_CAP' })">Nâng cấp</button>
            <button type="button" [attr.aria-pressed]="d.kind === 'DANH_GIA_LAI'" (click)="patchAdjust({ kind: 'DANH_GIA_LAI' })">Đánh giá lại</button>
          </div>
        </div>
        <div class="form-grid-3">
          <div class="field">
            <label for="dg-date">Ngày <span class="required-mark">*</span></label>
            <input id="dg-date" appDate [max]="today" [ngModel]="d.date" (ngModelChange)="patchAdjust({ date: $event })" />
            <span class="hint">Tháng này trích theo mức mới, các tháng trước phải trích xong.</span>
          </div>
          <div class="field span-2">
            <label for="dg-reason">Lý do <span class="required-mark">*</span></label>
            <input id="dg-reason" type="text" maxlength="300" [placeholder]="d.kind === 'NANG_CAP' ? 'VD: Lắp thêm bộ cấp phôi tự động' : 'VD: Theo biên bản đánh giá lại số 01'" [ngModel]="d.reason" (ngModelChange)="patchAdjust({ reason: $event })" />
          </div>
          @if (d.kind === 'NANG_CAP') {
            <div class="field">
              <label for="dg-amount">Chi phí nâng cấp (chưa thuế) <span class="required-mark">*</span></label>
              <input id="dg-amount" type="text" appMoney class="num money-field" placeholder="0" [ngModel]="d.amount" (ngModelChange)="patchAdjust({ amount: $event })" />
            </div>
            <div class="field span-2">
              <label for="dg-src">Chi phí đang ở đâu</label>
              <select id="dg-src" [ngModel]="d.counterAccount" (ngModelChange)="patchAdjust({ counterAccount: $event })">
                <option value="">Hoá đơn mua đã ghi vào 211</option>
                <option value="2412">Đang tập hợp ở 2412, xây dựng cơ bản</option>
                <option value="2413">Đang tập hợp ở 2413, sửa chữa lớn</option>
                <option value="2411">Đang tập hợp ở 2411, mua sắm</option>
              </select>
              <span class="hint">{{ d.counterAccount ? 'Kết chuyển Nợ 211 / Có ' + d.counterAccount + '.' : 'Không ghi thêm bút toán, chỉ tăng nguyên giá để tính khấu hao.' }}</span>
            </div>
          } @else {
            <div class="field">
              <label for="dg-cost">Nguyên giá mới</label>
              <input id="dg-cost" type="text" appMoney class="num money-field" [ngModel]="d.cost" (ngModelChange)="patchAdjust({ cost: $event })" />
            </div>
            <div class="field">
              <label for="dg-acc">Hao mòn mới</label>
              <input id="dg-acc" type="text" appMoney class="num money-field" [ngModel]="d.accumulated" (ngModelChange)="patchAdjust({ accumulated: $event })" />
            </div>
            <div class="field">
              <label for="dg-counter">TK chênh lệch</label>
              <input id="dg-counter" type="text" class="num" maxlength="10" placeholder="Tăng 711, giảm 811" [ngModel]="d.counterAccount" (ngModelChange)="patchAdjust({ counterAccount: $event })" />
              <span class="hint">Để trống: phần tăng vào 711, phần giảm vào 811.</span>
            </div>
          }
          <div class="field">
            <label for="dg-months">Số tháng khấu hao tiếp</label>
            <input id="dg-months" type="number" min="1" max="1200" class="num" [ngModel]="d.remainingMonths" (ngModelChange)="patchAdjust({ remainingMonths: $event })" />
          </div>
        </div>
        @if (adjusted(); as x) {
          <dl class="list-totals">
            <div><dt>Nguyên giá sau điều chỉnh</dt><dd class="num">{{ money(x.cost) }}</dd></div>
            <div><dt>Giá trị còn lại sau điều chỉnh</dt><dd class="num">{{ money(x.remaining) }}</dd></div>
            <div><dt>Khấu hao mỗi tháng</dt><dd class="num">{{ x.monthly ? money(x.monthly) : '—' }}</dd></div>
          </dl>
        }
      </section>

      <div class="form-actions-bar">
        <span class="hint" [class.text-danger]="attempted() && adjustIssue()" role="status">{{ attempted() && adjustIssue() ? adjustIssue() : 'Điền thông tin rồi bấm Lưu' }}</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="adjusting.set(null)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="saving()" (click)="adjust()"><app-nav-icon name="check" />Lưu điều chỉnh</button>
        </div>
      </div>
    } @else {

    @if (canDepreciate) {
      <div class="filters-bar">
        <label class="filter-label" for="ts-period">Trích khấu hao kỳ</label>
        <app-month-picker inputId="ts-period" ariaLabel="Kỳ khấu hao" [(value)]="period" />
        <button type="button" class="btn" [disabled]="depreciating()" (click)="depreciate()">Trích khấu hao</button>
        <button type="button" class="btn btn-danger-ghost" (click)="undoMonth()">Huỷ kỳ này</button>
      </div>
    }

    @if (assets().length) {
      <dl class="list-totals">
        <div><dt>Tài sản đang dùng</dt><dd class="num">{{ inUse().length }}</dd></div>
        <div><dt>Tổng nguyên giá</dt><dd class="num">{{ money(totalCost()) }}</dd></div>
        <div><dt>Đã hao mòn</dt><dd class="num">{{ money(totalAccumulated()) }}</dd></div>
        <div><dt>Giá trị còn lại</dt><dd class="num">{{ money(totalRemaining()) }}</dd></div>
      </dl>
    }

    <app-data-table [columns]="columns" [rows]="assets()" [actions]="rowActions()" emptyTitle="Chưa có tài sản cố định" emptyHint="Thêm tài sản để trích khấu hao hằng tháng." />
    }

    <ng-template #rowActionsTpl let-a>
      @if (canDepreciate) {
        @if (a.status === 'DANG_DUNG') {
          <span class="row-actions">
            <button type="button" class="btn row-act-btn" (click)="transfer(a)">Điều chuyển</button>
            <button type="button" class="btn row-act-btn" (click)="startAdjust(a)">Nâng cấp, đánh giá</button>
            <button type="button" class="btn row-act-btn" (click)="startDisposal(a)">Thanh lý</button>
          </span>
        } @else {
          <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="undo(a)">Huỷ thanh lý</button>
        }
      }
    </ng-template>
  `,
  styles: [`.money-field { text-align: right; } .filter-label { font-size: var(--text-sm); color: var(--color-muted); }`],
})
export class AccountingFixedAssetsComponent {
  protected readonly toast = inject(ToastService);
  private readonly svc = inject(AccountingService);
  private readonly auth = inject(AuthService);
  readonly canManage = this.auth.can('accounting.manage_account');
  readonly canDepreciate = this.auth.can('accounting.manual');
  readonly assets = signal<FixedAssetView[]>([]);
  readonly showForm = signal(false);
  readonly saving = signal(false);
  readonly depreciating = signal(false);
  readonly money = formatVnd;
  private readonly dialogs = inject(ConfirmService);
  private readonly store = inject(DataStore);
  private readonly cashOps = inject(CashOpsService);
  readonly today = isoDay(new Date());
  readonly vatRates = [0, 5, 8, 10];
  readonly accounts = computed(() => this.store.cashAccounts().filter((a) => a.isActive !== false && !a.currency));
  private readonly rowActionsRef = viewChild<TemplateRef<{ $implicit: FixedAssetView }>>('rowActionsTpl');
  readonly rowActions = computed(() => this.rowActionsRef());
  /** Tài sản đã thanh lý vẫn hiện trong danh sách nhưng không cộng vào các số tổng. */
  readonly inUse = computed(() => this.assets().filter((a) => a.status === 'DANG_DUNG'));
  readonly departments = computed(() => [...new Set(this.assets().flatMap((a) => a.department ?? []))].sort());
  readonly disposing = signal<DisposalForm | null>(null);
  readonly attempted = signal(false);
  readonly adjusting = signal<AdjustForm | null>(null);
  /** Giá trị và mức khấu hao tháng sau khi điều chỉnh, tính như máy chủ. */
  readonly adjusted = computed(() => {
    const d = this.adjusting();
    if (!d) return null;
    const cost = d.kind === 'NANG_CAP' ? d.asset.cost + Math.round(d.amount ?? 0) : Math.round(d.cost ?? 0);
    const remaining = cost - (d.kind === 'NANG_CAP' ? d.asset.accumulated : Math.round(d.accumulated ?? 0));
    return { cost, remaining, monthly: remaining > 0 && d.remainingMonths ? Math.round(remaining / d.remainingMonths) : 0 };
  });
  readonly adjustIssue = computed(() => {
    const d = this.adjusting();
    if (!d) return '';
    if (!d.date) return 'Chọn ngày điều chỉnh.';
    if (!d.reason.trim()) return 'Nhập lý do điều chỉnh.';
    if (d.kind === 'NANG_CAP' && !d.amount) return 'Nhập chi phí nâng cấp.';
    if (!d.remainingMonths || !Number.isInteger(d.remainingMonths) || d.remainingMonths < 1) return 'Nhập số tháng khấu hao tiếp, từ 1 tháng.';
    if (this.adjusted()!.remaining <= 0) return 'Giá trị còn lại sau điều chỉnh phải lớn hơn 0. Tài sản không còn giá trị thì dùng Thanh lý.';
    if (d.kind === 'DANH_GIA_LAI' && Math.round(d.cost ?? 0) === d.asset.cost && Math.round(d.accumulated ?? 0) === d.asset.accumulated && d.remainingMonths === d.asset.monthsLeft) return 'Chưa có gì thay đổi so với hiện tại.';
    return '';
  });
  readonly month = (p: string) => p.split('-').reverse().join('/');
  readonly gross = (d: DisposalForm) => Math.round(d.proceeds ?? 0) + Math.round((Math.round(d.proceeds ?? 0) * d.vatRate) / 100);
  readonly disposalIssue = computed(() => {
    const d = this.disposing();
    if (!d) return '';
    if (!d.date) return 'Chọn ngày thanh lý.';
    if (!d.reason.trim()) return 'Nhập lý do thanh lý.';
    if (d.proceeds && !d.accountId) return 'Chọn quỹ hoặc tài khoản nhận tiền.';
    return '';
  });
  period = isoDay(new Date()).slice(0, 7);
  form: FixedAssetInput = newForm();

  readonly columns: DataTableColumn<FixedAssetView>[] = [
    { key: 'code', label: 'Mã', copy: true },
    { key: 'name', label: 'Tên tài sản' },
    { key: 'department', label: 'Bộ phận', format: (a) => a.department ?? '' },
    { key: 'expenseAccount', label: 'TK chi phí', format: (a) => a.expenseAccount, mono: true },
    { key: 'cost', label: 'Nguyên giá', align: 'right', format: (a) => formatVnd(a.cost) },
    { key: 'usageStartDate', label: 'Bắt đầu', format: (a) => formatDay(a.usageStartDate), mono: true },
    { key: 'usefulLifeMonths', label: 'Số tháng', align: 'right', format: (a) => String(a.usefulLifeMonths) },
    { key: 'monthsLeft', label: 'Còn trích', align: 'right', format: (a) => (a.disposal ? '' : `${a.monthsLeft} tháng`), filterValue: (a) => a.monthsLeft },
    { key: 'monthly', label: 'KH / tháng', align: 'right', format: (a) => formatVnd(a.monthly) },
    { key: 'accumulated', label: 'Đã hao mòn', align: 'right', format: (a) => formatVnd(a.accumulated) },
    { key: 'remaining', label: 'Còn lại', align: 'right', format: (a) => formatVnd(a.remaining) },
    { key: 'status', label: 'Trạng thái', format: (a) => (a.disposal ? `Đã thanh lý ${formatDay(a.disposal.date)}` : 'Đang dùng'), badge: (a) => (a.disposal ? 'badge-muted' : 'badge-success') },
  ];

  constructor() { this.load(); }

  totalCost(): number { return this.inUse().reduce((s, a) => s + a.cost, 0); }
  totalAccumulated(): number { return this.inUse().reduce((s, a) => s + a.accumulated, 0); }
  totalRemaining(): number { return this.inUse().reduce((s, a) => s + a.remaining, 0); }

  async load() {
    try { this.assets.set((await this.svc.fixedAssets()).sort(newestFirst)); } catch (e) { this.toast.error(errorText(e)); }
  }

  async save() {
    this.toast.clear(); this.saving.set(true);
    try {
      await this.svc.createAsset({ ...this.form, cost: Number(this.form.cost), usefulLifeMonths: Number(this.form.usefulLifeMonths), openingAccumulated: Number(this.form.openingAccumulated) || undefined });
      this.toast.success('Đã thêm tài sản.'); this.showForm.set(false);
      this.form = newForm();
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.saving.set(false); }
  }

  async transfer(a: FixedAssetView) {
    const done = await this.dialogs.form({
      title: `Điều chuyển ${a.code} ${a.name}`,
      message: `Đang ở ${a.department ?? 'bộ phận chưa ghi'}, khấu hao vào TK ${a.expenseAccount}. Khấu hao từ tháng điều chuyển vào TK mới; không có bút toán.`,
      confirmLabel: 'Điều chuyển', tone: 'primary',
      fields: [
        { key: 'date', label: 'Ngày điều chuyển', type: 'date', required: true, value: this.today, max: this.today },
        { key: 'toDepartment', label: 'Bộ phận mới', required: true, maxLength: 120, placeholder: 'VD: Xưởng, Cửa hàng' },
        { key: 'toAccount', label: 'TK chi phí khấu hao', value: a.expenseAccount, maxLength: 10, hint: '642 quản lý, 641 bán hàng, 154 sản xuất.' },
        { key: 'reason', label: 'Lý do', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 },
      ],
      run: (v) => this.svc.transferAsset({ assetId: a.id, date: v['date'], toDepartment: v['toDepartment'], toAccount: v['toAccount'] || undefined, reason: v['reason'] || undefined }),
    });
    if (!done) return;
    this.toast.success(`Đã điều chuyển ${a.code} sang ${done['toDepartment']}.`);
    await this.load();
  }

  startAdjust(asset: FixedAssetView) {
    this.attempted.set(false);
    this.adjusting.set({ asset, kind: 'NANG_CAP', date: this.today, reason: '', amount: null, cost: asset.cost, accumulated: asset.accumulated, remainingMonths: asset.monthsLeft || null, counterAccount: '' });
  }

  /** Đổi loại thì bỏ TK đối ứng đã chọn: hai loại dùng nhóm tài khoản khác nhau. */
  patchAdjust(p: Partial<AdjustForm>) {
    this.adjusting.update((d) => d && { ...d, ...(p.kind && p.kind !== d.kind ? { counterAccount: '' } : {}), ...p });
  }

  async adjust() {
    const d = this.adjusting();
    this.attempted.set(true);
    if (!d || this.adjustIssue() || this.saving()) return;
    this.saving.set(true);
    try {
      const r = await this.svc.adjustAsset({
        assetId: d.asset.id, kind: d.kind, date: d.date, reason: d.reason.trim(), remainingMonths: d.remainingMonths!, counterAccount: d.counterAccount.trim() || undefined,
        ...(d.kind === 'NANG_CAP' ? { amount: d.amount! } : { cost: d.cost ?? undefined, accumulated: d.accumulated ?? 0 }),
      });
      this.adjusting.set(null);
      this.toast.success(`Đã ${d.kind === 'NANG_CAP' ? 'nâng cấp' : 'đánh giá lại'} ${d.asset.code}, phiếu ${r.code}: nguyên giá ${formatVnd(r.toCost)}.`);
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.saving.set(false); }
  }

  startDisposal(asset: FixedAssetView) {
    this.attempted.set(false);
    this.disposing.set({ asset, date: isoDay(new Date()), reason: '', proceeds: null, vatRate: 10, accountId: '', buyerName: '', buyerTaxCode: '', invoiceSeries: '', invoiceNo: '' });
  }

  patch(p: Partial<DisposalForm>) {
    this.disposing.update((d) => d && { ...d, ...p });
  }

  async dispose() {
    const d = this.disposing();
    this.attempted.set(true);
    if (!d || this.disposalIssue() || this.saving()) return;
    this.saving.set(true);
    try {
      const proceeds = Math.round(d.proceeds ?? 0);
      const r = await this.svc.disposeAsset(d.asset.id, {
        date: d.date, reason: d.reason.trim(),
        ...(proceeds ? {
          proceeds, vatRate: d.vatRate, accountId: d.accountId, buyerName: d.buyerName.trim() || undefined, buyerTaxCode: d.buyerTaxCode.trim() || undefined,
          invoiceSeries: d.invoiceSeries.trim() || undefined, invoiceNo: d.invoiceNo.trim() || undefined,
        } : {}),
      });
      this.disposing.set(null);
      this.toast.success(`Đã thanh lý ${d.asset.code}: giá trị còn lại ${formatVnd(r.remaining)}${r.voucherCode ? `, phiếu thu ${r.voucherCode}` : ''}.`);
      if (r.voucherCode) await this.cashOps.refreshCount(r.voucherCode);
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.saving.set(false); }
  }

  async undo(a: FixedAssetView) {
    const done = await this.dialogs.form({
      title: `Huỷ thanh lý ${a.code}?`,
      message: `Tài sản trở lại đang dùng, bút toán ghi giảm được đảo${a.disposal?.voucherCode ? ` và phiếu thu ${a.disposal.voucherCode} huỷ theo` : ''}.`,
      confirmLabel: 'Huỷ thanh lý', cancelLabel: 'Không huỷ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }],
      run: (v) => this.svc.undoDisposal(a.id, v['reason'] || undefined),
    });
    if (!done) return;
    this.toast.success(`Đã huỷ thanh lý ${a.code}.`);
    if (a.disposal?.voucherCode) await this.cashOps.refreshCount(a.disposal.voucherCode);
    await this.load();
  }

  async undoMonth() {
    const month = this.month(this.period);
    const done = await this.dialogs.form({
      title: `Huỷ khấu hao tháng ${month}?`, message: 'Số đã hao mòn của các tài sản giảm lại, bút toán khấu hao tháng đó được đảo. Sau đó trích lại được.',
      confirmLabel: 'Huỷ khấu hao', cancelLabel: 'Không huỷ', tone: 'danger', fields: [], run: () => this.svc.undoDepreciation(this.period),
    });
    if (!done) return;
    this.toast.success(`Đã huỷ khấu hao tháng ${month}.`);
    await this.load();
  }

  async depreciate() {
    this.toast.clear(); this.depreciating.set(true);
    try {
      const r = await this.svc.depreciate(this.period);
      this.toast.success(r.total > 0 ? `Đã trích khấu hao ${r.count} tài sản: ${formatVnd(r.total)}.` : 'Không có tài sản nào để trích (đã trích kỳ này hoặc hết khấu hao).');
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.depreciating.set(false); }
  }
}
