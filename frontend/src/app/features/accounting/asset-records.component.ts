/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { AccountingService } from '../../core/services/accounting.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { AssetBookRow, AssetCondition, AssetCountLineView, AssetCountView, AssetTransferView } from '../../core/models/asset.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { formatVnd } from '../../shared/format.util';
import { formatDay, isoDay } from '../../shared/period';
import { PrintDocumentComponent, PrintSigner } from '../../shared/print/print-document.component';
import { PrintService } from '../../shared/print/print.service';

const CONDITIONS: { value: AssetCondition; label: string; badge: string }[] = [
  { value: 'TOT', label: 'Đang dùng tốt', badge: 'badge-success' },
  { value: 'HONG', label: 'Hỏng', badge: 'badge-warning' },
  { value: 'KHONG_CAN', label: 'Không cần dùng', badge: 'badge-muted' },
  { value: 'MAT', label: 'Không thấy', badge: 'badge-danger' },
];
interface Row extends AssetBookRow { condition: AssetCondition; note: string }
interface Extra { name: string; department: string; note: string }

/** /ke-toan/kiem-ke-tai-san — biên bản kiểm kê tài sản cố định và lịch sử điều chuyển. Cả hai không sinh bút toán. */
@Component({
  selector: 'app-accounting-asset-records',
  standalone: true,
  imports: [DataTableComponent, DateInputDirective, FormsModule, NavIconComponent, PrintDocumentComponent],
  template: `
    <div class="screen-only">
      <div class="page-header">
        <div>
          <h1>{{ current() ? 'Biên bản kiểm kê ' + current()!.code : 'Kiểm kê, điều chuyển tài sản' }}</h1>
          <p class="subtitle">{{ current() ? 'Ngày ' + day(current()!.date) + (current()!.members ? ' · ' + current()!.members : '') : 'So tài sản trên sổ với thực tế, và xem tài sản đã chuyển qua bộ phận nào. Tài sản mất hoặc hỏng thì thanh lý ở Tài sản cố định.' }}</p>
        </div>
        @if (!creating()) {
          <div class="toolbar">
            @if (current(); as c) {
              <button type="button" class="btn" (click)="openId.set('')"><app-nav-icon name="arrow-left" />Về danh sách</button>
              <button type="button" class="btn" (click)="print(c)"><app-nav-icon name="printer" />In biên bản</button>
            } @else if (canEdit && tab() === 'count') {
              <button type="button" class="btn btn-primary" (click)="start()"><app-nav-icon name="plus" />Lập biên bản kiểm kê</button>
            }
          </div>
        }
      </div>

      @if (creating()) {
        <section class="card section-block" aria-labelledby="kts-form">
          <h2 id="kts-form" class="form-section-title">Biên bản kiểm kê mới</h2>
          <div class="form-grid-3">
            <div class="field">
              <label for="kts-date">Ngày kiểm kê <span class="required-mark">*</span></label>
              <input id="kts-date" appDate [max]="today" [ngModel]="date()" (ngModelChange)="setDate($event)" />
            </div>
            <div class="field span-2">
              <label for="kts-members">Ban kiểm kê</label>
              <input id="kts-members" type="text" maxlength="300" placeholder="Họ tên những người kiểm kê" [ngModel]="members()" (ngModelChange)="members.set($event)" />
            </div>
          </div>
          <div class="rp-surface book-wrap">
            <table class="line-table book-table">
              <thead><tr><th scope="col">Tài sản</th><th scope="col">Bộ phận</th><th scope="col" class="r">Nguyên giá</th><th scope="col" class="r">Còn lại</th><th scope="col">Thực tế</th><th scope="col">Ghi chú</th></tr></thead>
              <tbody>
                @for (r of rows(); track r.assetId; let i = $index) {
                  <tr>
                    <td><span class="code">{{ r.code }}</span><br />{{ r.name }}</td><td>{{ r.department ?? '' }}</td><td class="r num">{{ money(r.cost) }}</td><td class="r num">{{ money(r.remaining) }}</td>
                    <td><select [ngModel]="r.condition" (ngModelChange)="patch(i, { condition: $event })" [attr.aria-label]="'Tình trạng ' + r.name">
                      @for (c of conditions; track c.value) { <option [value]="c.value">{{ c.label }}</option> }
                    </select></td>
                    <td><input type="text" maxlength="300" [ngModel]="r.note" (ngModelChange)="patch(i, { note: $event })" [attr.aria-label]="'Ghi chú ' + r.name" /></td>
                  </tr>
                } @empty { <tr><td colspan="6" class="book-none">{{ loading() ? 'Đang tải…' : 'Không có tài sản nào trên sổ vào ngày này.' }}</td></tr> }
              </tbody>
            </table>
          </div>

          <h3 class="form-section-title">Tài sản thừa, chưa có trên sổ</h3>
          @for (x of extras(); track $index; let i = $index) {
            <div class="form-grid-3">
              <div class="field"><label [for]="'kts-xn' + i">Tên tài sản</label><input [id]="'kts-xn' + i" type="text" maxlength="200" [ngModel]="x.name" (ngModelChange)="patchExtra(i, { name: $event })" /></div>
              <div class="field"><label [for]="'kts-xd' + i">Bộ phận</label><input [id]="'kts-xd' + i" type="text" maxlength="120" [ngModel]="x.department" (ngModelChange)="patchExtra(i, { department: $event })" /></div>
              <div class="field"><label [for]="'kts-xo' + i">Ghi chú</label><input [id]="'kts-xo' + i" type="text" maxlength="300" [ngModel]="x.note" (ngModelChange)="patchExtra(i, { note: $event })" /></div>
            </div>
          }
          <button type="button" class="btn" (click)="addExtra()"><app-nav-icon name="plus" />Thêm tài sản thừa</button>
          <div class="field kts-note">
            <label for="kts-note">Kết luận, kiến nghị</label>
            <textarea id="kts-note" rows="2" maxlength="500" [ngModel]="note()" (ngModelChange)="note.set($event)"></textarea>
          </div>
        </section>
        <div class="form-actions-bar">
          <span class="hint" role="status">{{ rows().length }} tài sản, {{ found('MAT') }} không thấy, {{ found('HONG') }} hỏng</span>
          <div class="form-actions">
            <button type="button" class="btn" (click)="creating.set(false)">Huỷ</button>
            <button type="button" class="btn btn-primary" [disabled]="busy() || loading() || !date() || (!rows().length && !namedExtras().length)" (click)="save()"><app-nav-icon name="check" />Lưu biên bản</button>
          </div>
        </div>
      } @else if (current(); as c) {
        <dl class="list-totals">
          <div><dt>Tài sản trên sổ</dt><dd class="num">{{ onBook(c).length }}</dd></div>
          <div><dt>Không thấy</dt><dd class="num" [class.text-danger]="count(c, 'MAT') > 0">{{ count(c, 'MAT') }}</dd></div>
          <div><dt>Hỏng</dt><dd class="num" [class.text-warning]="count(c, 'HONG') > 0">{{ count(c, 'HONG') }}</dd></div>
          <div><dt>Thừa</dt><dd class="num">{{ c.lines.length - onBook(c).length }}</dd></div>
          <div><dt>Giá trị còn lại</dt><dd class="num">{{ money(sum(c, 'remaining')) }}</dd></div>
        </dl>
        @if (c.note) { <p class="form-note">{{ c.note }}</p> }
        <app-data-table [columns]="lineColumns" [rows]="c.lines" />
      } @else {
        <div class="filters-bar">
          <div class="segmented" role="group" aria-label="Xem">
            <button type="button" [attr.aria-pressed]="tab() === 'count'" (click)="tab.set('count')">Kiểm kê</button>
            <button type="button" [attr.aria-pressed]="tab() === 'move'" (click)="tab.set('move')">Điều chuyển</button>
          </div>
          <button type="button" class="filter-toggle" [attr.aria-pressed]="showCancelled()" (click)="showCancelled.set(!showCancelled())">Hiện phiếu đã huỷ</button>
        </div>
        @if (tab() === 'count') {
          <app-data-table [columns]="countColumns" [rows]="visibleCounts()" [actions]="countActions()" emptyTitle="Chưa có biên bản kiểm kê" emptyHint="Lập biên bản để so tài sản trên sổ với thực tế." />
        } @else {
          <app-data-table [columns]="moveColumns" [rows]="visibleMoves()" [actions]="canEdit ? moveActions() : undefined" emptyTitle="Chưa điều chuyển tài sản nào" emptyHint="Bấm Điều chuyển ở dòng tài sản trong trang Tài sản cố định." />
        }
      }
    </div>

    @if (printing(); as p) {
      <app-print-document title="BIÊN BẢN KIỂM KÊ TÀI SẢN CỐ ĐỊNH" formNo="05-TSCĐ" [no]="p.code" [date]="p.date" [signers]="signers(p)">
        <dl pdMeta class="pd-meta"><div><dt>Ban kiểm kê</dt><dd>{{ p.members ?? '' }}</dd></div></dl>
        <table class="pd-table">
          <thead><tr><th>STT</th><th>Mã</th><th>Tên tài sản</th><th>Bộ phận</th><th class="r">Nguyên giá</th><th class="r">Hao mòn</th><th class="r">Còn lại</th><th>Thực tế</th><th>Ghi chú</th></tr></thead>
          <tbody>
            @for (l of p.lines; track $index) {
              <tr><td>{{ $index + 1 }}</td><td>{{ l.code ?? '' }}</td><td>{{ l.name }}</td><td>{{ l.department ?? '' }}</td><td class="r">{{ l.assetId ? money(l.cost) : '' }}</td><td class="r">{{ l.assetId ? money(l.accumulated) : '' }}</td><td class="r">{{ l.assetId ? money(l.remaining) : '' }}</td><td>{{ conditionText(l) }}</td><td>{{ l.note ?? '' }}</td></tr>
            }
          </tbody>
          <tfoot><tr><td colspan="4">Cộng</td><td class="r">{{ money(sum(p, 'cost')) }}</td><td class="r">{{ money(sum(p, 'accumulated')) }}</td><td class="r">{{ money(sum(p, 'remaining')) }}</td><td colspan="2"></td></tr></tfoot>
        </table>
        @if (p.note) { <p>Kết luận, kiến nghị: {{ p.note }}</p> }
      </app-print-document>
    }

    <ng-template #countActionsTpl let-c>
      <span class="row-actions">
        <button type="button" class="btn row-act-btn" (click)="openId.set(c.id)">Xem</button>
        @if (canEdit && !c.isCancelled) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="cancelCount(c)">Huỷ</button> }
      </span>
    </ng-template>
    <ng-template #moveActionsTpl let-t>
      @if (!t.isCancelled) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="cancelMove(t)">Huỷ</button> }
    </ng-template>
  `,
  styles: [`.kts-note { margin-top: var(--space-md); }`],
})
export class AccountingAssetRecordsComponent {
  private readonly svc = inject(AccountingService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  private readonly printer = inject(PrintService);
  readonly canEdit = inject(AuthService).can('accounting.manual');
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly today = isoDay(new Date());
  readonly conditions = CONDITIONS;
  private readonly countRef = viewChild<TemplateRef<{ $implicit: AssetCountView }>>('countActionsTpl');
  private readonly moveRef = viewChild<TemplateRef<{ $implicit: AssetTransferView }>>('moveActionsTpl');
  readonly countActions = computed(() => this.countRef());
  readonly moveActions = computed(() => this.moveRef());

  readonly conditionText = (l: AssetCountLineView) => (l.assetId ? CONDITIONS.find((c) => c.value === l.condition)!.label : 'Thừa so với sổ');
  readonly onBook = (c: AssetCountView) => c.lines.filter((l) => l.assetId);
  readonly count = (c: AssetCountView, condition: AssetCondition) => this.onBook(c).filter((l) => l.condition === condition).length;
  readonly sum = (c: AssetCountView, key: 'cost' | 'accumulated' | 'remaining') => c.lines.reduce((s, l) => s + l[key], 0);

  readonly countColumns: DataTableColumn<AssetCountView>[] = [
    { key: 'code', label: 'Số biên bản', copy: true },
    { key: 'date', label: 'Ngày', format: (c) => formatDay(c.date), mono: true },
    { key: 'assets', label: 'Tài sản', align: 'right', format: (c) => String(this.onBook(c).length) },
    { key: 'lost', label: 'Không thấy', align: 'right', format: (c) => String(this.count(c, 'MAT')) },
    { key: 'broken', label: 'Hỏng', align: 'right', format: (c) => String(this.count(c, 'HONG')) },
    { key: 'extra', label: 'Thừa', align: 'right', format: (c) => String(c.lines.length - this.onBook(c).length) },
    { key: 'members', label: 'Ban kiểm kê', format: (c) => c.members ?? '' },
    { key: 'status', label: 'Trạng thái', format: (c) => (c.isCancelled ? 'Đã huỷ' : 'Đã lập'), badge: (c) => (c.isCancelled ? 'badge-muted' : 'badge-success') },
  ];
  readonly lineColumns: DataTableColumn<AssetCountLineView>[] = [
    { key: 'code', label: 'Mã', format: (l) => l.code ?? '', mono: true },
    { key: 'name', label: 'Tên tài sản' },
    { key: 'department', label: 'Bộ phận', format: (l) => l.department ?? '' },
    { key: 'cost', label: 'Nguyên giá', align: 'right', format: (l) => (l.assetId ? formatVnd(l.cost) : '') },
    { key: 'accumulated', label: 'Hao mòn', align: 'right', format: (l) => (l.assetId ? formatVnd(l.accumulated) : '') },
    { key: 'remaining', label: 'Còn lại', align: 'right', format: (l) => (l.assetId ? formatVnd(l.remaining) : '') },
    { key: 'condition', label: 'Thực tế', format: (l) => this.conditionText(l), badge: (l) => (l.assetId ? CONDITIONS.find((c) => c.value === l.condition)!.badge : 'badge-warning') },
    { key: 'disposed', label: 'Xử lý', format: (l) => (l.disposed ? 'Đã thanh lý' : '') },
    { key: 'note', label: 'Ghi chú', format: (l) => l.note ?? '' },
  ];
  readonly moveColumns: DataTableColumn<AssetTransferView>[] = [
    { key: 'code', label: 'Số phiếu', copy: true },
    { key: 'date', label: 'Ngày', format: (t) => formatDay(t.date), mono: true },
    { key: 'asset', label: 'Tài sản', format: (t) => `${t.assetCode} ${t.assetName}` },
    { key: 'fromDepartment', label: 'Từ bộ phận', format: (t) => t.fromDepartment ?? 'Chưa ghi' },
    { key: 'toDepartment', label: 'Đến bộ phận' },
    { key: 'account', label: 'TK chi phí', format: (t) => (t.fromAccount === t.toAccount ? t.toAccount : `${t.fromAccount} → ${t.toAccount}`), mono: true },
    { key: 'reason', label: 'Lý do', format: (t) => t.reason ?? '' },
    { key: 'status', label: 'Trạng thái', format: (t) => (t.isCancelled ? 'Đã huỷ' : 'Đã chuyển'), badge: (t) => (t.isCancelled ? 'badge-muted' : 'badge-success') },
  ];

  readonly tab = signal<'count' | 'move'>('count');
  readonly showCancelled = signal(false);
  readonly counts = signal<AssetCountView[]>([]);
  readonly moves = signal<AssetTransferView[]>([]);
  readonly visibleCounts = computed(() => this.counts().filter((c) => this.showCancelled() || !c.isCancelled));
  readonly visibleMoves = computed(() => this.moves().filter((t) => this.showCancelled() || !t.isCancelled));
  readonly openId = signal('');
  readonly current = computed(() => this.counts().find((c) => c.id === this.openId()));
  readonly printing = signal<AssetCountView | null>(null);

  readonly creating = signal(false);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly date = signal(this.today);
  readonly members = signal('');
  readonly note = signal('');
  readonly rows = signal<Row[]>([]);
  readonly extras = signal<Extra[]>([]);
  readonly namedExtras = computed(() => this.extras().filter((x) => x.name.trim()));
  readonly found = (condition: AssetCondition) => this.rows().filter((r) => r.condition === condition).length;
  private seq = 0;

  constructor() { void this.load(); }

  async load() {
    try {
      const [counts, moves] = await Promise.all([this.svc.assetCounts(), this.svc.assetTransfers()]);
      this.counts.set(counts);
      this.moves.set(moves);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  start() {
    this.members.set(''); this.note.set(''); this.extras.set([]); this.rows.set([]);
    this.creating.set(true);
    void this.setDate(this.today);
  }

  /** Danh sách theo sổ của ngày chọn; tình trạng đã ghi được giữ lại khi đổi ngày. */
  async setDate(date: string) {
    this.date.set(date);
    if (!date) return;
    const seq = ++this.seq;
    this.loading.set(true);
    try {
      const book = await this.svc.assetBook(date);
      if (seq !== this.seq) return;
      const old = new Map(this.rows().map((r) => [r.assetId, r]));
      this.rows.set(book.map((b) => ({ ...b, condition: old.get(b.assetId)?.condition ?? 'TOT', note: old.get(b.assetId)?.note ?? '' })));
    } catch (e) { this.toast.error(errorText(e)); } finally { if (seq === this.seq) this.loading.set(false); }
  }

  patch(i: number, p: Partial<Row>) { this.rows.update((l) => l.map((r, x) => (x === i ? { ...r, ...p } : r))); }
  addExtra() { this.extras.update((l) => [...l, { name: '', department: '', note: '' }]); }
  patchExtra(i: number, p: Partial<Extra>) { this.extras.update((l) => l.map((r, x) => (x === i ? { ...r, ...p } : r))); }

  async save() {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const c = await this.svc.createAssetCount({
        date: this.date(), members: this.members().trim() || undefined, note: this.note().trim() || undefined,
        lines: this.rows().map((r) => ({ assetId: r.assetId, condition: r.condition, note: r.note.trim() || undefined })),
        extras: this.namedExtras().map((x) => ({ name: x.name.trim(), department: x.department.trim() || undefined, note: x.note.trim() || undefined })),
      });
      this.creating.set(false);
      this.toast.success(`Đã lập biên bản ${c.code}.`);
      await this.load();
      this.openId.set(c.id);
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  private async cancel(title: string, message: string, run: (reason?: string) => Promise<unknown>, done: string) {
    const ok = await this.dialogs.form({
      title, message, confirmLabel: 'Huỷ phiếu', cancelLabel: 'Không huỷ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do huỷ', type: 'textarea', placeholder: 'Không bắt buộc', maxLength: 300 }], run: (v) => run(v['reason'] || undefined),
    });
    if (!ok) return;
    this.toast.success(done);
    await this.load();
  }

  cancelCount(c: AssetCountView) {
    return this.cancel(`Huỷ biên bản ${c.code}?`, 'Biên bản vẫn xem lại được. Tài sản và sổ sách không đổi.', (r) => this.svc.cancelAssetCount(c.id, r), `Đã huỷ ${c.code}.`);
  }

  cancelMove(t: AssetTransferView) {
    return this.cancel(`Huỷ điều chuyển ${t.code}?`, `${t.assetCode} trở lại ${t.fromDepartment ?? 'bộ phận chưa ghi'}, khấu hao vào TK ${t.fromAccount}.`, (r) => this.svc.cancelAssetTransfer(t.id, r), `Đã huỷ ${t.code}.`);
  }

  signers(c: AssetCountView): PrintSigner[] {
    return [{ role: 'Giám đốc' }, { role: 'Kế toán trưởng' }, { role: 'Trưởng ban kiểm kê' }, { role: 'Người lập', name: c.createdBy }];
  }

  async print(c: AssetCountView) {
    await this.printer.print('tt133-05tscd', 'A4', () => this.printing.set(c), () => this.printing.set(null));
  }
}
