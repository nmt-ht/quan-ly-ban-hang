/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { CostingMethod, CostingMonth, CostingOverview, CostingRow, CostingSheet, CostingStatus } from '../../core/models/costing.models';
import { AccountingService } from '../../core/services/accounting.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { downloadWorkbook, exportFileName } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { formatDay } from '../../shared/period';

const STATUS: Record<CostingStatus, { label: string; badge: string }> = {
  TRONG: { label: 'Không có phiếu kho', badge: 'badge-muted' },
  CHUA_TINH: { label: 'Chưa tính', badge: 'badge-warning' },
  DA_TINH: { label: 'Đã tính', badge: 'badge-success' },
  CAN_TINH_LAI: { label: 'Cần tính lại', badge: 'badge-danger' },
};
const METHOD: Record<CostingMethod, string> = { TUC_THOI: 'Bình quân tức thời', CUOI_KY: 'Bình quân cuối kỳ', NHAP_TRUOC: 'Nhập trước xuất trước' };
const METHOD_NOTE: Record<CostingMethod, string> = {
  TUC_THOI: 'Mỗi phiếu xuất lấy giá bình quân tại lúc lưu, không phải tính lại cuối tháng.',
  CUOI_KY: 'Trong tháng, phiếu kho lấy giá tạm tính; tính giá cuối tháng rồi mới kết chuyển lãi lỗ.',
  NHAP_TRUOC: 'Hàng nhập trước xuất trước, theo giá của từng lần nhập, tính chung các kho. Trong tháng, phiếu kho lấy giá tạm tính; tính giá cuối tháng rồi mới kết chuyển lãi lỗ.',
};

/** /ke-toan/tinh-gia-xuat-kho — chọn cách tính giá xuất kho; với bình quân cuối kỳ và nhập trước xuất trước thì tính, tính lại, huỷ theo từng tháng. */
@Component({
  selector: 'app-accounting-costing',
  standalone: true,
  imports: [FormsModule, RouterLink, NavIconComponent],
  template: `
    <div class="page-header">
      <div>
        <h1>Tính giá xuất kho</h1>
        <p class="subtitle">Với bình quân cuối kỳ hoặc nhập trước xuất trước, cuối mỗi tháng tính lại giá các phiếu xuất của tháng; phần chênh lệch ghi một bút toán điều chỉnh.</p>
      </div>
      @if (sheet()?.rows?.length) {
        <div class="toolbar"><button type="button" class="btn" (click)="exportExcel()"><app-nav-icon name="download" />Xuất Excel</button></div>
      }
    </div>

    @if (ov(); as o) {
      <section class="card section-block" aria-labelledby="tg-method">
        <h2 id="tg-method" class="form-section-title">Cách tính giá</h2>
        <p>Đang dùng <b>{{ methods[o.method].toLowerCase() }}</b>.
          {{ notes[o.method] }}
        </p>
        @if (canManage) {
          <div class="form-grid">
            <div class="field">
              <label for="tg-select">Đổi cách tính</label>
              <select id="tg-select" [ngModel]="draft()" (ngModelChange)="draft.set($event)">
                @for (m of methodKeys; track m) { <option [value]="m">{{ methods[m] }}</option> }
              </select>
            </div>
          </div>
          @if (draft() !== o.method) {
            <p class="subtitle">{{ notes[draft()] }} {{ draft() === 'TUC_THOI' ? 'Các tháng đã tính giữ nguyên kết quả.' : 'Số liệu đã ghi giữ nguyên cho đến khi tính giá từng tháng.' }}</p>
            <div class="toolbar"><button type="button" class="btn btn-primary" [disabled]="busy()" (click)="saveMethod()"><app-nav-icon name="check" />Lưu cách tính</button></div>
          }
        }
      </section>

      @if (o.method !== 'TUC_THOI' || hasRuns()) {
        <div class="filters-bar">
          <input type="number" class="year-input" aria-label="Năm" min="2000" max="2100" [value]="year()" (change)="setYear(+$any($event.target).value)" />
        </div>
        <section class="card section-block" aria-labelledby="tg-months">
          <h2 id="tg-months" class="form-section-title">Các tháng năm {{ o.year }}</h2>
          <div class="rp-surface book-wrap">
            <table class="book-table">
              <thead><tr>
                <th scope="col">Tháng</th><th scope="col">Trạng thái</th><th scope="col" class="r">Giá vốn điều chỉnh</th><th scope="col">Người tính</th><th scope="col" aria-label="Thao tác"></th>
              </tr></thead>
              <tbody>
                @for (m of o.months; track m.month) {
                  <tr [class.is-zero]="m.status === 'TRONG'">
                    <td class="num">{{ label(m.month) }}</td>
                    <td>
                      <span class="badge" [class]="status[m.status].badge">{{ status[m.status].label }}</span>
                      @if (m.blocker && m.status !== 'TRONG') { <span class="subtitle"> {{ m.blocker }}</span> }
                    </td>
                    <td class="r num" [class.amt-neg]="(m.run?.cogsDelta ?? 0) < 0">{{ m.run ? money(m.run.cogsDelta) : '—' }}</td>
                    <td>{{ m.run ? m.run.createdByName + ' · ' + day(m.run.createdAt) : '—' }}</td>
                    <td class="r">
                      @if (m.status !== 'TRONG') {
                        <span class="row-actions">
                        @if (m.run) { <button type="button" class="btn row-act-btn" [disabled]="busy()" (click)="show(m, 'result')">Xem kết quả</button> }
                        @if (o.method !== 'TUC_THOI' && !m.blocker && m.status !== 'DA_TINH') { <button type="button" class="btn row-act-btn" [disabled]="busy()" (click)="show(m, 'preview')">Xem trước</button> }
                        @if (o.method !== 'TUC_THOI' && canRun && !m.blocker) { <button type="button" class="btn row-act-btn" [disabled]="busy()" (click)="run(m)">{{ m.run ? 'Tính lại' : 'Tính giá' }}</button> }
                        @if (canRun && m.run?.canUndo && !m.blocker) { <button type="button" class="btn row-act-btn btn-danger-ghost" [disabled]="busy()" (click)="undo(m)">Huỷ tính giá</button> }
                        </span>
                      }
                    </td>
                  </tr>
                } @empty { <tr><td class="book-none" colspan="5">Năm này chưa tới.</td></tr> }
              </tbody>
            </table>
          </div>
          <p class="subtitle">Tính lần lượt từ tháng đầu. "Cần tính lại" nghĩa là sau lần tính đã có chứng từ kho được lập hoặc huỷ, hoặc tháng trước đó vừa tính lại.</p>
        </section>
      }

      @if (sheet(); as s) {
        <section class="section-block" aria-labelledby="tg-sheet">
          <h2 id="tg-sheet" class="form-section-title">{{ mode() === 'preview' ? 'Xem trước' : 'Kết quả' }} tháng {{ label(s.month) }}</h2>
          <dl class="list-totals">
            <div><dt>Mặt hàng</dt><dd class="num">{{ s.rows.length }}</dd></div>
            <div><dt>Không tính được</dt><dd class="num" [class.text-warning]="missed() > 0">{{ missed() }}</dd></div>
            <div><dt>Giá vốn {{ s.cogsDelta < 0 ? 'giảm' : 'tăng' }}</dt><dd class="num">{{ money(Math.abs(s.cogsDelta)) }}</dd></div>
          </dl>
          @if (s.entry.length) {
            <p>Bút toán điều chỉnh: @for (l of s.entry; track l.accountCode) { {{ l.debit ? 'Nợ' : 'Có' }} {{ l.accountCode }} <b class="num">{{ money(l.debit || l.credit) }}</b>{{ $last ? '.' : ', ' }} }</p>
          } @else {
            <p class="subtitle">Không có chênh lệch nào phải ghi sổ.</p>
          }
          <div class="rp-surface rp-grid">
            <table class="book-table">
              <thead>
                <tr>
                  <th rowspan="2" scope="col">Mã hàng</th><th rowspan="2" scope="col">Mặt hàng</th><th rowspan="2" scope="col">ĐVT</th><th rowspan="2" scope="col">TK</th>
                  <th colspan="2" scope="colgroup" class="c">Tồn đầu tháng</th><th colspan="2" scope="colgroup" class="c">Nhập</th><th rowspan="2" scope="col" class="r">{{ s.method === 'NHAP_TRUOC' ? 'Giá xuất trung bình' : 'Giá bình quân' }}</th>
                  <th colspan="4" scope="colgroup" class="c">Xuất</th><th colspan="2" scope="colgroup" class="c">Tồn cuối tháng</th>
                </tr>
                <tr>
                  <th scope="col" class="r">Số lượng</th><th scope="col" class="r">Giá trị</th><th scope="col" class="r">Số lượng</th><th scope="col" class="r">Giá trị</th>
                  <th scope="col" class="r">Số lượng</th><th scope="col" class="r">Tạm tính</th><th scope="col" class="r">Theo giá tính lại</th><th scope="col" class="r">Chênh lệch</th>
                  <th scope="col" class="r">Số lượng</th><th scope="col" class="r">Giá trị</th>
                </tr>
              </thead>
              <tbody>
                @for (r of s.rows; track r.productId) {
                  <tr>
                    <td class="code"><a class="code-link" routerLink="/ke-toan/so-vat-tu">{{ r.code }}</a></td><td>{{ r.name }}@if (r.reason) { <span class="subtitle"> · {{ r.reason }}, giữ giá tạm tính</span> }</td><td>{{ r.unit }}</td><td class="code">{{ r.account }}</td>
                    <td class="r num">{{ qty(r.openingQuantity) }}</td><td class="r num">{{ money(r.openingValue) }}</td><td class="r num">{{ qty(r.inQuantity) }}</td><td class="r num">{{ money(r.inValue) }}</td>
                    <td class="r num" [class.is-zero]="price(s, r) == null">{{ price(s, r) == null ? '—' : money(price(s, r)!) }}</td>
                    <td class="r num">{{ qty(r.outQuantity) }}</td><td class="r num">{{ money(r.outBefore) }}</td><td class="r num">{{ money(r.outValue) }}</td>
                    <td class="r num" [class.amt-neg]="r.outValue < r.outBefore" [class.is-zero]="r.outValue === r.outBefore">{{ r.outValue === r.outBefore ? '—' : money(r.outValue - r.outBefore) }}</td>
                    <td class="r num" [class.amt-neg]="r.closingQuantity < 0">{{ qty(r.closingQuantity) }}</td><td class="r num" [class.amt-neg]="r.closingValue < 0">{{ money(r.closingValue) }}</td>
                  </tr>
                } @empty { <tr><td class="book-none" colspan="15">Tháng này không có phiếu kho nào.</td></tr> }
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="5">TỔNG CỘNG</td><td class="r num">{{ money(sum('openingValue')) }}</td><td></td><td class="r num">{{ money(sum('inValue')) }}</td><td></td><td></td>
                  <td class="r num">{{ money(sum('outBefore')) }}</td><td class="r num">{{ money(sum('outValue')) }}</td><td class="r num">{{ money(sum('outValue') - sum('outBefore')) }}</td><td></td><td class="r num">{{ money(sum('closingValue')) }}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      }
    } @else if (loading()) {
      <p class="subtitle" role="status">Đang tải…</p>
    }
  `,
})
export class AccountingCostingComponent {
  protected readonly toast = inject(ToastService);
  private readonly svc = inject(AccountingService);
  private readonly confirmer = inject(ConfirmService);
  private readonly auth = inject(AuthService);
  readonly canManage = this.auth.can('accounting.manage_account');
  readonly canRun = this.auth.can('accounting.manual');
  readonly status = STATUS;
  readonly methods = METHOD;
  readonly notes = METHOD_NOTE;
  readonly methodKeys = Object.keys(METHOD) as CostingMethod[];
  readonly Math = Math;
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly qty = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 4 });
  readonly label = (month: string) => month.split('-').reverse().join('/');

  readonly year = signal(new Date().getFullYear());
  readonly ov = signal<CostingOverview | null>(null);
  readonly draft = signal<CostingMethod>('TUC_THOI');
  readonly sheet = signal<CostingSheet | null>(null);
  readonly mode = signal<'preview' | 'result'>('result');
  readonly busy = signal(false);
  readonly loading = signal(true);
  readonly hasRuns = computed(() => (this.ov()?.months ?? []).some((m) => m.run));
  readonly missed = computed(() => (this.sheet()?.rows ?? []).filter((r) => r.reason).length);

  constructor() { void this.load(); }

  /** Nhập trước xuất trước: tháng không xuất thì không có giá xuất trung bình. */
  price(s: CostingSheet, r: CostingRow): number | null { return s.method === 'NHAP_TRUOC' && !r.outQuantity ? null : (r.average ?? null); }

  sum(key: 'openingValue' | 'inValue' | 'outBefore' | 'outValue' | 'closingValue'): number {
    return (this.sheet()?.rows ?? []).reduce((s, r) => s + r[key], 0);
  }

  setYear(y: number): void {
    if (!y) return;
    this.year.set(y);
    this.sheet.set(null);
    void this.load();
  }

  async load(): Promise<void> {
    try {
      const o = await this.svc.costingOverview(this.year());
      this.ov.set(o);
      this.draft.set(o.method);
    } catch (e) {
      this.toast.error(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }

  private async work(job: () => Promise<string | void>): Promise<void> {
    this.busy.set(true);
    try {
      const done = await job();
      if (done) this.toast.success(done);
    } catch (e) {
      this.toast.error(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }

  saveMethod(): Promise<void> {
    const method = this.draft();
    return this.work(async () => {
      await this.svc.setCostingMethod(method);
      this.sheet.set(null);
      await this.load();
      return `Đã chuyển sang ${METHOD[method].toLowerCase()}.`;
    });
  }

  show(m: CostingMonth, mode: 'preview' | 'result'): Promise<void> {
    return this.work(async () => {
      this.sheet.set(mode === 'preview' ? await this.svc.costingPreview(m.month) : await this.svc.costingResult(m.month));
      this.mode.set(mode);
    });
  }

  async run(m: CostingMonth): Promise<void> {
    const ok = await this.confirmer.ask({
      title: `${m.run ? 'Tính lại' : 'Tính'} giá xuất kho tháng ${this.label(m.month)}?`,
      message: `Mọi phiếu xuất của tháng đổi sang ${this.ov()?.method === 'NHAP_TRUOC' ? 'giá nhập trước xuất trước' : 'giá bình quân cả tháng'} và sổ cái ghi một bút toán điều chỉnh${m.run ? ', thay cho lần tính trước' : ''}. Huỷ lại được khi chưa kết chuyển hay khoá sổ.`,
      confirmLabel: m.run ? 'Tính lại' : 'Tính giá', tone: 'primary',
    });
    if (!ok) return;
    return this.work(async () => {
      const r = await this.svc.costingRun(m.month);
      this.sheet.set(await this.svc.costingResult(m.month));
      this.mode.set('result');
      await this.load();
      return `Đã tính giá tháng ${this.label(m.month)} cho ${r.products} mặt hàng, giá vốn ${r.cogsDelta < 0 ? 'giảm' : 'tăng'} ${formatVnd(Math.abs(r.cogsDelta))}.${r.skipped ? ` ${r.skipped} mặt hàng không tính được, xem lý do trong bảng.` : ''}`;
    });
  }

  async undo(m: CostingMonth): Promise<void> {
    const ok = await this.confirmer.ask({
      title: `Huỷ tính giá tháng ${this.label(m.month)}?`, message: 'Phiếu kho của tháng trở về giá tạm tính, bút toán điều chỉnh được đảo lại.',
      confirmLabel: 'Huỷ tính giá', cancelLabel: 'Không huỷ', tone: 'danger',
    });
    if (!ok || !m.run) return;
    const id = m.run.id;
    return this.work(async () => {
      await this.svc.costingUndo(id);
      this.sheet.set(null);
      await this.load();
      return `Đã huỷ tính giá tháng ${this.label(m.month)}.`;
    });
  }

  async exportExcel(): Promise<void> {
    const s = this.sheet();
    if (!s) return;
    const q = { width: 12, numFmt: '#,##0.####' }, m = { width: 16, numFmt: '#,##0' };
    await this.work(() => downloadWorkbook(exportFileName('Tính giá xuất kho ' + this.label(s.month)), [{
      name: 'Tính giá xuất kho',
      columns: [
        { header: 'Mã hàng', width: 14 }, { header: 'Mặt hàng', width: 40 }, { header: 'ĐVT', width: 8 }, { header: 'TK', width: 8 },
        { ...q, header: 'SL đầu tháng' }, { ...m, header: 'Giá trị đầu tháng' }, { ...q, header: 'SL nhập' }, { ...m, header: 'Giá trị nhập' }, { ...m, header: s.method === 'NHAP_TRUOC' ? 'Giá xuất trung bình' : 'Giá bình quân' },
        { ...q, header: 'SL xuất' }, { ...m, header: 'Xuất tạm tính' }, { ...m, header: 'Xuất theo giá tính lại' }, { ...m, header: 'Chênh lệch' },
        { ...q, header: 'SL cuối tháng' }, { ...m, header: 'Giá trị cuối tháng' }, { header: 'Ghi chú', width: 40 },
      ],
      rows: s.rows.map((r) => [
        r.code, r.name, r.unit, r.account, r.openingQuantity, r.openingValue, r.inQuantity, r.inValue, this.price(s, r) ?? '',
        r.outQuantity, r.outBefore, r.outValue, r.outValue - r.outBefore, r.closingQuantity, r.closingValue, r.reason ?? '',
      ]),
    }]));
  }
}
