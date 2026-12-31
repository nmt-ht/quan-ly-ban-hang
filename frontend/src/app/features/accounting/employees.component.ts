/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AccountingService, EmployeeInput } from '../../core/services/accounting.service';
import { errorText } from '../../core/api/api.service';
import { DependentView, EmployeeView, PayrollCenterKey } from '../../core/models/domain.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { formatVnd } from '../../shared/format.util';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { MonthPickerComponent } from '../../shared/month-picker/month-picker.component';
import { isoDay } from '../../shared/period';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { newestFirst } from '../../shared/column-sort';
import { ToastService } from '../../core/services/toast.service';

export const CENTER_LABEL: Record<PayrollCenterKey, string> = {
  QUAN_LY: 'Quản lý (642)', BAN_HANG: 'Bán hàng (641)', SAN_XUAT: 'Sản xuất trực tiếp (154)',
};

function blank(): EmployeeInput & { insuranceSalary: number | null } {
  return { name: '', center: 'QUAN_LY', baseSalary: 0, allowance: 0, insuranceSalary: null, dependents: 0, payType: 'THANG', taxMode: 'LUY_TIEN', taxCode: '', bankName: '', bankAccount: '', socialNo: '', birthDate: '', jobTitle: '', workplace: '', laborContract: null, contractDate: '', clinic: '' };
}

/** /ke-toan/nhan-vien — danh sách nhân viên hưởng lương. */
@Component({
  selector: 'app-accounting-employees',
  standalone: true,
  imports: [FormsModule, NavIconComponent, DataTableComponent, MoneyInputDirective, DateInputDirective, MonthPickerComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Nhân viên</h1>
        <p class="subtitle">Lương cơ bản, phụ cấp, lương đóng bảo hiểm và người phụ thuộc. Bộ phận quyết định tài khoản chi phí lương.</p>
      </div>
      @if (!showForm()) {
      <div class="toolbar">
        <button type="button" class="btn btn-primary" (click)="openForm()"><app-nav-icon name="plus" />Thêm nhân viên</button>
      </div>
      }
    </div>

    @if (showForm()) {
      <section class="card section-block" aria-labelledby="nv-form">
        <h2 id="nv-form" class="form-section-title">{{ editingId() ? 'Sửa nhân viên' : 'Thêm nhân viên' }}</h2>
        <div class="form-grid-3">
          <div class="field span-2">
            <label for="nv-name">Họ tên <span class="required-mark">*</span></label>
            <input id="nv-name" type="text" maxlength="120" [(ngModel)]="form.name" />
          </div>
          <div class="field">
            <label for="nv-center">Bộ phận</label>
            <select id="nv-center" [(ngModel)]="form.center">
              @for (c of centers; track c.key) { <option [value]="c.key">{{ c.label }}</option> }
            </select>
          </div>
          <div class="field">
            <label for="nv-pay">Cách tính lương</label>
            <select id="nv-pay" [(ngModel)]="form.payType">
              <option value="THANG">Lương tháng theo ngày công</option>
              <option value="KHOAN">Lương khoán theo sản lượng</option>
            </select>
          </div>
          <div class="field span-2">
            <label for="nv-taxmode">Bảo hiểm và thuế TNCN</label>
            <select id="nv-taxmode" [(ngModel)]="form.taxMode">
              <option value="LUY_TIEN">Có hợp đồng lao động: đóng bảo hiểm, thuế luỹ tiến</option>
              <option value="KHAU_TRU">Thời vụ, vãng lai: khấu trừ thuế cố định, không bảo hiểm</option>
            </select>
          </div>
          <div class="field">
            <label for="nv-base">Lương cơ bản</label>
            <input id="nv-base" type="text" appMoney class="num money-field" placeholder="0" [(ngModel)]="form.baseSalary" />
          </div>
          <div class="field">
            <label for="nv-allow">Phụ cấp</label>
            <input id="nv-allow" type="text" appMoney class="num money-field" placeholder="0" [(ngModel)]="form.allowance" />
          </div>
          <div class="field">
            <label for="nv-ins">Lương đóng bảo hiểm</label>
            <input id="nv-ins" type="text" appMoney class="num money-field" placeholder="Bằng lương cơ bản" [(ngModel)]="form.insuranceSalary" />
            <span class="hint">Để trống thì tính theo lương cơ bản. Nhập 0 nếu không đóng.</span>
          </div>
          <div class="field">
            <label for="nv-dep">Người phụ thuộc</label>
            <input id="nv-dep" type="number" min="0" class="num" [disabled]="dependents().length > 0" [(ngModel)]="form.dependents" />
            @if (dependents().length) { <span class="hint">Đếm theo danh sách bên dưới.</span> }
          </div>
          <div class="field">
            <label for="nv-tax">Mã số thuế cá nhân</label>
            <input id="nv-tax" type="text" maxlength="20" class="num" [(ngModel)]="form.taxCode" />
          </div>
          <div class="field">
            <label for="nv-bank">Ngân hàng nhận lương</label>
            <input id="nv-bank" type="text" maxlength="120" [(ngModel)]="form.bankName" />
          </div>
          <div class="field">
            <label for="nv-acc">Số tài khoản</label>
            <input id="nv-acc" type="text" maxlength="40" class="num" [(ngModel)]="form.bankAccount" />
          </div>
        </div>

        <h3 class="form-section-title">Hồ sơ tham gia bảo hiểm</h3>
        <p class="hint">Dùng cho danh sách D02-LT ở màn Kê khai bảo hiểm. Lao động thời vụ không cần điền.</p>
        <div class="form-grid-3">
          <div class="field"><label for="nv-bhxh">Mã số BHXH hoặc số định danh</label><input id="nv-bhxh" type="text" maxlength="20" inputmode="numeric" class="num" [(ngModel)]="form.socialNo" /></div>
          <div class="field"><label for="nv-birth">Ngày sinh</label><input id="nv-birth" appDate [max]="today" [(ngModel)]="form.birthDate" /></div>
          <div class="field"><label for="nv-job">Chức vụ, chức danh nghề</label><input id="nv-job" type="text" maxlength="160" placeholder="VD: Công nhân may" [(ngModel)]="form.jobTitle" /></div>
          <div class="field"><label for="nv-place">Nơi làm việc</label><input id="nv-place" type="text" maxlength="200" placeholder="Xã, phường; tỉnh, thành phố" [(ngModel)]="form.workplace" /></div>
          <div class="field"><label for="nv-contract">Loại hợp đồng</label>
            <select id="nv-contract" [(ngModel)]="form.laborContract"><option [ngValue]="null">Chưa ghi</option><option value="KHONG_THOI_HAN">Không xác định thời hạn</option><option value="CO_THOI_HAN">Xác định thời hạn</option><option value="KHAC">Thoả thuận khác</option></select></div>
          <div class="field"><label for="nv-cdate">Hợp đồng có hiệu lực từ</label><input id="nv-cdate" appDate [(ngModel)]="form.contractDate" /></div>
          <div class="field"><label for="nv-clinic">Nơi khám chữa bệnh ban đầu</label><input id="nv-clinic" type="text" maxlength="200" [(ngModel)]="form.clinic" /></div>
        </div>

        <h3 class="form-section-title">Người phụ thuộc giảm trừ thuế</h3>
        <p class="hint">Tờ khai quyết toán năm cần tên từng người. Có danh sách thì bảng lương mỗi tháng tự đếm theo thời gian giảm trừ.</p>
        @for (d of dependents(); track d; let i = $index) {
          <fieldset class="form-grid-3 dep-row">
            <legend class="visually-hidden">Người phụ thuộc {{ i + 1 }}</legend>
            <div class="field"><label [for]="'dep-name-' + i">Họ tên <span class="required-mark">*</span></label><input [id]="'dep-name-' + i" type="text" maxlength="120" [(ngModel)]="d.name" /></div>
            <div class="field"><label [for]="'dep-birth-' + i">Ngày sinh <span class="required-mark">*</span></label><input [id]="'dep-birth-' + i" appDate [(ngModel)]="d.birthDate" [max]="today" /></div>
            <div class="field"><label [for]="'dep-tax-' + i">Mã số thuế hoặc số định danh <span class="required-mark">*</span></label><input [id]="'dep-tax-' + i" type="text" inputmode="numeric" maxlength="12" class="num" [(ngModel)]="d.taxCode" /></div>
            <div class="field"><label [for]="'dep-rel-' + i">Quan hệ</label>
              <select [id]="'dep-rel-' + i" [(ngModel)]="d.relation"><option value="CON">Con</option><option value="VO_CHONG">Vợ/chồng</option><option value="CHA_ME">Cha/mẹ</option><option value="KHAC">Khác</option></select>
            </div>
            <div class="field"><label [for]="'dep-from-' + i">Giảm trừ từ tháng</label><app-month-picker [inputId]="'dep-from-' + i" ariaLabel="Từ tháng" [value]="d.fromMonth" (valueChange)="d.fromMonth = $event" /></div>
            <div class="field">
              <label [for]="'dep-to-' + i">Đến hết tháng</label>
              @if (d.toMonth) {
                <span class="dep-to"><app-month-picker [inputId]="'dep-to-' + i" ariaLabel="Đến tháng" [value]="d.toMonth" (valueChange)="d.toMonth = $event" />
                  <button type="button" class="btn" (click)="d.toMonth = null">Bỏ</button></span>
              } @else { <button type="button" class="btn" [id]="'dep-to-' + i" (click)="d.toMonth = month">Còn giảm trừ. Đặt tháng cuối</button> }
            </div>
            <div class="toolbar span-2"><button type="button" class="btn" (click)="removeDependent(i)"><app-nav-icon name="trash" />Bỏ người này</button></div>
          </fieldset>
        }
        <button type="button" class="btn" (click)="addDependent()"><app-nav-icon name="plus" />Thêm người phụ thuộc</button>
      </section>

      <div class="form-actions-bar">
        <span class="hint" role="status">Điền thông tin rồi bấm Lưu</span>
        <div class="form-actions">
          <button type="button" class="btn" (click)="showForm.set(false)">Huỷ</button>
          <button type="button" class="btn btn-primary" [disabled]="saving()" (click)="save()"><app-nav-icon name="check" />Lưu nhân viên</button>
        </div>
      </div>
    } @else {

    <app-data-table [columns]="columns" [rows]="items()" [actions]="rowActions()" emptyTitle="Chưa có nhân viên" emptyHint="Thêm nhân viên để tính lương." />
    }

    <ng-template #rowActionsTpl let-e>
      <span class="row-actions">
        <button type="button" class="icon-action" [attr.aria-label]="'Sửa ' + e.name" title="Sửa" (click)="edit(e)"><app-nav-icon name="pencil" /></button>
        <button type="button" class="btn row-act-btn" (click)="toggle(e)">{{ e.isActive ? 'Cho nghỉ' : 'Kích hoạt' }}</button>
      </span>
    </ng-template>
  `,
  styles: [`.money-field { text-align: right; } .dep-row { border: 0; border-bottom: var(--rule-hair) solid var(--color-rule); margin: 0 0 var(--space-sm); padding: 0 0 var(--space-sm); min-width: 0; } .dep-to { display: flex; flex-wrap: wrap; gap: var(--space-2xs); }`],
})
export class AccountingEmployeesComponent {
  protected readonly toast = inject(ToastService);
  private readonly svc = inject(AccountingService);
  readonly items = signal<EmployeeView[]>([]);
  readonly showForm = signal(false);
  readonly editingId = signal<string | null>(null);
  readonly saving = signal(false);
  readonly money = formatVnd;
  readonly centers = (Object.keys(CENTER_LABEL) as PayrollCenterKey[]).map((key) => ({ key, label: CENTER_LABEL[key] }));
  form = blank();
  readonly dependents = signal<DependentView[]>([]);
  readonly today = isoDay(new Date());
  readonly month = this.today.slice(0, 7);
  private readonly rowActionsRef = viewChild<TemplateRef<{ $implicit: EmployeeView }>>('rowActionsTpl');
  readonly rowActions = computed(() => this.rowActionsRef());

  readonly columns: DataTableColumn<EmployeeView>[] = [
    { key: 'code', label: 'Mã', copy: true },
    { key: 'name', label: 'Họ tên' },
    { key: 'center', label: 'Bộ phận', format: (e) => CENTER_LABEL[e.center] },
    { key: 'payType', label: 'Cách tính', format: (e) => (e.payType === 'KHOAN' ? 'Khoán' : 'Tháng') + (e.taxMode === 'KHAU_TRU' ? ', thời vụ' : '') },
    { key: 'baseSalary', label: 'Lương cơ bản', align: 'right', format: (e) => formatVnd(e.baseSalary) },
    { key: 'allowance', label: 'Phụ cấp', align: 'right', format: (e) => formatVnd(e.allowance) },
    { key: 'insuranceSalary', label: 'Lương đóng BH', align: 'right', format: (e) => (e.taxMode === 'KHAU_TRU' ? 'Không đóng' : formatVnd(e.insuranceSalary ?? e.baseSalary)) },
    { key: 'dependents', label: 'Phụ thuộc', align: 'right', format: (e) => String(e.dependents) },
    { key: 'status', label: 'Trạng thái', format: (e) => (e.isActive ? 'Đang làm việc' : 'Đã nghỉ'), badge: (e) => (e.isActive ? 'badge-success' : 'badge-muted') },
  ];

  constructor() { this.load(); }

  async load() {
    try { this.items.set((await this.svc.employees()).sort(newestFirst)); } catch (e) { this.toast.error(errorText(e)); }
  }

  openForm() {
    if (this.showForm()) { this.showForm.set(false); return; }
    this.editingId.set(null); this.form = blank(); this.dependents.set([]); this.showForm.set(true);
  }

  addDependent() {
    this.dependents.update((l) => [...l, { name: '', birthDate: '', taxCode: '', relation: 'CON', fromMonth: `${this.today.slice(0, 4)}-01`, toMonth: null }]);
  }

  removeDependent(i: number) {
    this.dependents.update((l) => l.filter((_, k) => k !== i));
  }

  edit(e: EmployeeView) {
    this.editingId.set(e.id);
    this.form = { name: e.name, center: e.center, baseSalary: e.baseSalary, allowance: e.allowance, insuranceSalary: e.insuranceSalary ?? null, dependents: e.dependents, payType: e.payType, taxMode: e.taxMode, taxCode: e.taxCode ?? '', bankName: e.bankName ?? '', bankAccount: e.bankAccount ?? '',
      socialNo: e.socialNo ?? '', birthDate: e.birthDate ?? '', jobTitle: e.jobTitle ?? '', workplace: e.workplace ?? '', laborContract: e.laborContract ?? null, contractDate: e.contractDate ?? '', clinic: e.clinic ?? '' };
    this.dependents.set(e.dependentList.map((d) => ({ ...d, toMonth: d.toMonth ?? null })));
    this.showForm.set(true);
  }

  async save() {
    this.toast.clear(); this.saving.set(true);
    const dto: EmployeeInput = {
      name: this.form.name, center: this.form.center, baseSalary: Number(this.form.baseSalary) || 0,
      allowance: Number(this.form.allowance) || 0, dependents: Number(this.form.dependents) || 0,
      insuranceSalary: String(this.form.insuranceSalary ?? '') === '' ? null : Number(this.form.insuranceSalary),
      payType: this.form.payType, taxMode: this.form.taxMode, taxCode: this.form.taxCode, bankName: this.form.bankName, bankAccount: this.form.bankAccount,
      socialNo: this.form.socialNo, birthDate: this.form.birthDate, jobTitle: this.form.jobTitle, workplace: this.form.workplace, laborContract: this.form.laborContract, contractDate: this.form.contractDate, clinic: this.form.clinic,
      dependentList: this.dependents().map((d) => ({ ...d, taxCode: d.taxCode.trim() })),
    };
    try {
      const id = this.editingId();
      if (id) await this.svc.updateEmployee(id, dto); else await this.svc.createEmployee(dto);
      this.toast.success(id ? 'Đã cập nhật nhân viên.' : 'Đã thêm nhân viên.');
      this.showForm.set(false);
      await this.load();
    } catch (e) { this.toast.error(errorText(e)); }
    finally { this.saving.set(false); }
  }

  async toggle(e: EmployeeView) {
    try { await this.svc.updateEmployee(e.id, { isActive: !e.isActive }); await this.load(); }
    catch (err) { this.toast.error(errorText(err)); }
  }
}
