/* Hallmark · component: dialog · genre: modern-minimal · design-system: design.md */
import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { ExpenseKey, HouseholdSettingsView, HouseholdSetup, RevenueBand, TAX_GROUP_LABEL, TaxGroupKey, TaxGroupRate } from '../../core/models/household.models';
import { AccountingService } from '../../core/services/accounting.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { formatVnd } from '../../shared/format.util';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { BAND_LABEL, EXPENSE_CHOICES } from './household-text';

/** Thiết lập thuế hộ kinh doanh của một năm. Mở bằng `open(view)`, trả true khi đã lưu. */
@Component({
  selector: 'app-household-setup-dialog',
  standalone: true,
  imports: [FormsModule, MoneyInputDirective, NavIconComponent],
  styleUrls: ['../purchase-orders/receive-goods-dialog/receive-goods-dialog.component.scss'],
  styles: [`
    .hs-table { min-width: 28rem; }
    .hs-title { margin: var(--space-md) 0 var(--space-2xs); }
  `],
  template: `
    <dialog #dialog class="rg-dialog" aria-labelledby="hs-title" (close)="finish(false)">
      @if (view(); as v) {
        <header class="rg-head">
          <div>
            <h2 id="hs-title">Thiết lập thuế hộ kinh doanh năm {{ v.year }}</h2>
            <p class="subtitle">Doanh thu năm {{ v.year }} đến nay {{ money(v.revenue) }}, năm {{ v.year - 1 }} là {{ money(v.lastYearRevenue) }}.</p>
          </div>
          <button type="button" class="icon-action" aria-label="Đóng" (click)="close()"><app-nav-icon name="x" /></button>
        </header>
        <div class="rg-body">
          <div class="notice is-warning" role="note"><span>Tỷ lệ, thuế suất và ngưỡng dưới đây là số điền sẵn để tham khảo. Kế toán đối chiếu với quy định đang áp dụng rồi mới lưu.</span></div>
          <div class="form-grid-3">
            <div class="field">
              <label for="hs-band">Doanh thu cả năm</label>
              <select id="hs-band" [ngModel]="draft().band" (ngModelChange)="setBand($event)">
                @for (b of bands; track b) { <option [value]="b">{{ bandLabel[b] }}</option> }
              </select>
              <span class="hint">Gợi ý theo số đang có: {{ bandLabel[v.suggestedBand] }}.</span>
            </div>
            <div class="field">
              <label for="hs-method">Cách tính thuế TNCN</label>
              <select id="hs-method" [disabled]="draft().band !== 'DEN_3_TY'" [ngModel]="method()" (ngModelChange)="patch({ method: $event })">
                @if (draft().band === 'MIEN') { <option value="">Không phải nộp</option> }
                <option value="DOANH_THU">Theo doanh thu (sổ S2a)</option><option value="THU_NHAP">Theo thu nhập (sổ S2b, S2c)</option>
              </select>
              <span class="hint">Chỉ chọn được ở mức đến 3 tỷ đồng.</span>
            </div>
            <div class="field">
              <label for="hs-exempt">Mức doanh thu không phải nộp thuế</label>
              <input id="hs-exempt" type="text" appMoney class="num" [ngModel]="draft().exemptRevenue" (ngModelChange)="patch({ exemptRevenue: $event ?? 0 })" />
            </div>
            @if (method() === 'THU_NHAP') {
              <div class="field">
                <label for="hs-rate">Thuế suất TNCN trên thu nhập (%)</label>
                <input id="hs-rate" type="number" min="0" max="100" step="any" class="num" [ngModel]="draft().incomeRate" (ngModelChange)="patch({ incomeRate: $event })" />
              </div>
            }
            @if (method() === 'DOANH_THU') {
              <div class="field">
                <label for="hs-first">Trừ mức không phải nộp vào ngành</label>
                <select id="hs-first" [ngModel]="draft().exemptGroup ?? ''" (ngModelChange)="patch({ exemptGroup: $event || null })">
                  <option value="">Ngành có tỷ lệ TNCN cao nhất trước</option>
                  @for (g of draft().groups; track g.key) { <option [value]="g.key">{{ groupLabel[g.key] }}</option> }
                </select>
              </div>
            }
            @if (draft().band !== 'MIEN') {
              <div class="field">
                <label for="hs-cut">Thuế TNCN được giảm (%)</label>
                <input id="hs-cut" type="number" min="0" max="100" step="any" class="num" [ngModel]="draft().pitReduction" (ngModelChange)="patch({ pitReduction: $event })" />
                <span class="hint">Để 0 nếu hộ không thuộc diện được giảm.</span>
              </div>
            }
            <div class="field">
              <label for="hs-main">Ngành nghề chính</label>
              <select id="hs-main" [ngModel]="draft().mainGroup" (ngModelChange)="patch({ mainGroup: $event })">
                @for (g of draft().groups; track g.key) { <option [value]="g.key">{{ groupLabel[g.key] }}</option> }
              </select>
              <span class="hint">Dùng cho doanh thu không gắn với mặt hàng nào.</span>
            </div>
            <div class="field">
              <label for="hs-owner">Người đại diện hộ kinh doanh</label>
              <input id="hs-owner" type="text" maxlength="100" [ngModel]="draft().ownerName ?? ''" (ngModelChange)="patch({ ownerName: $event })" />
            </div>
            <div class="field">
              <label for="hs-place">Địa điểm kinh doanh</label>
              <input id="hs-place" type="text" maxlength="300" [ngModel]="draft().place ?? ''" (ngModelChange)="patch({ place: $event })" />
            </div>
          </div>

          @if (draft().band !== 'MIEN') {
            <h3 class="form-section-title hs-title">Tỷ lệ theo ngành nghề</h3>
            <div class="rg-scroll">
              <table class="rg-table hs-table">
                <thead><tr><th scope="col">Ngành nghề</th><th scope="col" class="c-num">GTGT (%)</th>@if (method() === 'DOANH_THU') { <th scope="col" class="c-num">TNCN (%)</th> }</tr></thead>
                <tbody>
                  @for (g of draft().groups; track g.key) {
                    <tr>
                      <td>{{ groupLabel[g.key] }}</td>
                      <td class="c-num"><input type="number" min="0" max="100" step="any" [ngModel]="g.vat" (ngModelChange)="setRate(g.key, { vat: $event })" [attr.aria-label]="'Tỷ lệ GTGT, ' + groupLabel[g.key]" /></td>
                      @if (method() === 'DOANH_THU') { <td class="c-num"><input type="number" min="0" max="100" step="any" [ngModel]="g.pit" (ngModelChange)="setRate(g.key, { pit: $event })" [attr.aria-label]="'Tỷ lệ TNCN, ' + groupLabel[g.key]" /></td> }
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            <p class="hint">Vật tư hàng hoá tính là phân phối, thành phẩm là sản xuất, dịch vụ là dịch vụ. Mặt hàng nào khác thì chọn riêng ở trang sửa hàng hoá.</p>
          }

          @if (method() === 'THU_NHAP') {
            <h3 class="form-section-title hs-title">Tài khoản chi phí thuộc khoản nào của sổ S2c</h3>
            <div class="rg-scroll">
              <table class="rg-table hs-table">
                <thead><tr><th scope="col">Tài khoản</th><th scope="col">Khoản chi phí</th></tr></thead>
                <tbody>
                  @for (a of v.expenseAccounts; track a.code) {
                    <tr>
                      <td><span class="num">{{ a.code }}</span> {{ a.name }}</td>
                      <td>
                        <select [ngModel]="draft().expenseMap[a.code] ?? ''" (ngModelChange)="setExpense(a.code, $event)" [attr.aria-label]="'Khoản chi phí của tài khoản ' + a.code">
                          <option value="">Tự xếp theo chứng từ</option>
                          @for (e of expenses; track e.key) { <option [value]="e.key">{{ e.label }}</option> }
                        </select>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            <p class="hint">Tự xếp: giá vốn vào a, lương vào b, khấu hao vào c, hoá đơn mua và phiếu chi vào d, lãi vay vào đ, còn lại vào e. Chi phí khác (811) không tính vào chi phí hợp lý.</p>
          }
        </div>
        <footer class="rg-foot">
          <p class="rg-summary" [class.text-danger]="!!failure()" role="status">{{ failure() || (v.saved ? 'Lưu lần cuối bởi ' + v.updatedByName + '.' : 'Năm này chưa lưu thiết lập.') }}</p>
          <div class="toolbar">
            <button type="button" class="btn" (click)="close()">Huỷ</button>
            <button type="button" class="btn btn-primary" [disabled]="saving() || !valid()" (click)="save()">{{ saving() ? 'Đang lưu…' : 'Lưu thiết lập' }}</button>
          </div>
        </footer>
      }
    </dialog>
  `,
})
export class HouseholdSetupDialogComponent {
  private readonly svc = inject(AccountingService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private resolve: ((saved: boolean) => void) | null = null;
  readonly view = signal<HouseholdSettingsView | null>(null);
  readonly draft = signal<HouseholdSetup>({} as HouseholdSetup);
  readonly saving = signal(false);
  readonly failure = signal('');
  readonly money = formatVnd;
  readonly bands = Object.keys(BAND_LABEL) as RevenueBand[];
  readonly bandLabel = BAND_LABEL;
  readonly groupLabel = TAX_GROUP_LABEL;
  readonly expenses = EXPENSE_CHOICES;
  /** Như máy chủ: trên 3 tỷ chỉ còn cách theo thu nhập, mức không phải nộp thì không có cách tính. */
  readonly method = computed(() => { const d = this.draft(); return d.band === 'MIEN' ? '' : d.band === 'DEN_3_TY' ? (d.method ?? 'DOANH_THU') : 'THU_NHAP'; });
  readonly valid = computed(() => {
    const d = this.draft(), ok = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 100;
    return ok(d.incomeRate) && ok(d.pitReduction) && d.groups.every((g) => ok(g.vat) && ok(g.pit));
  });

  open(view: HouseholdSettingsView): Promise<boolean> {
    this.draft.set(structuredClone(view.setup));
    this.view.set(view);
    this.failure.set('');
    this.dialog().nativeElement.showModal();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  close(): void { this.dialog().nativeElement.close(); }

  finish(saved: boolean): void {
    this.resolve?.(saved);
    this.resolve = null;
  }

  patch(p: Partial<HouseholdSetup>): void { this.failure.set(''); this.draft.update((d) => ({ ...d, ...p })); }
  setBand(band: RevenueBand): void { this.patch({ band, incomeRate: this.view()!.defaults.incomeRate[band] }); }
  setRate(key: TaxGroupKey, p: Partial<TaxGroupRate>): void { this.patch({ groups: this.draft().groups.map((g) => (g.key === key ? { ...g, ...p } : g)) }); }
  setExpense(code: string, key: ExpenseKey | ''): void {
    const { [code]: _old, ...rest } = this.draft().expenseMap;
    this.patch({ expenseMap: key ? { ...rest, [code]: key } : rest });
  }

  async save(): Promise<void> {
    if (!this.valid() || this.saving()) return;
    this.saving.set(true);
    this.failure.set('');
    try {
      await this.svc.saveHouseholdSettings(this.view()!.year, { ...this.draft(), method: this.method() || null });
      this.finish(true);
      this.close();
    } catch (e) {
      this.failure.set(errorText(e));
    } finally {
      this.saving.set(false);
    }
  }
}
