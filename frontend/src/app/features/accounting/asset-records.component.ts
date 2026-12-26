/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { errorText } from '../../core/api/api.service';
import { AccountingService, AssetKind } from '../../core/services/accounting.service';
import { AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../core/services/toast.service';
import { AssetAdjustmentView, AssetBookRow, AssetCondition, AssetCountLineView, AssetCountView, AssetTransferView } from '../../core/models/asset.models';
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
interface Row extends AssetBookRow { condition: AssetCondition; actual: number | null; note: string }
interface Extra { name: string; department: string; quantity: number | null; note: string }

/** Lời trên trang theo loại: tài sản cố định hay công cụ dụng cụ (route data `kind`). */
const TEXT: Record<AssetKind, { thing: string; Thing: string; title: string; lead: string; cost: string; used: string; expense: string; gone: string; moveHint: string; printTitle: string; formNo: string }> = {
  asset: {
    thing: 'tài sản', Thing: 'Tài sản', title: 'Kiểm kê, biến động tài sản', cost: 'Nguyên giá', used: 'Hao mòn', expense: 'khấu hao', gone: 'Đã thanh lý',
    lead: 'So tài sản trên sổ với thực tế, xem tài sản đã chuyển qua bộ phận nào, đã nâng cấp hay đánh giá lại lần nào. Tài sản mất hoặc hỏng thì thanh lý ở Tài sản cố định.',
    moveHint: 'Bấm Điều chuyển ở dòng tài sản trong trang Tài sản cố định.', printTitle: 'BIÊN BẢN KIỂM KÊ TÀI SẢN CỐ ĐỊNH', formNo: '05-TSCĐ',
  },
  tool: {
    thing: 'công cụ', Thing: 'Công cụ', title: 'Kiểm kê, điều chuyển công cụ', cost: 'Giá trị', used: 'Đã phân bổ', expense: 'phân bổ', gone: 'Đã ghi giảm',
    lead: 'So số lượng công cụ dụng cụ trên sổ với số đếm được, và xem công cụ đã chuyển qua bộ phận nào. Công cụ mất hoặc hỏng thì ghi giảm ở Công cụ dụng cụ.',
    moveHint: 'Bấm Điều chuyển ở dòng công cụ trong trang Công cụ dụng cụ.', printTitle: 'BIÊN BẢN KIỂM KÊ CÔNG CỤ, DỤNG CỤ', formNo: '05-VT',
  },
};

/** /ke-toan/kiem-ke-tai-san và /ke-toan/kiem-ke-cong-cu — biên bản kiểm kê và lịch sử điều chuyển của tài sản cố định, công cụ dụng cụ. Không sinh bút toán. */
@Component({
  selector: 'app-accounting-asset-records',
  standalone: true,
  imports: [DataTableComponent, DateInputDirective, FormsModule, NavIconComponent, PrintDocumentComponent],
  template: `
    <div class="screen-only">
      <div class="page-header">
        <div>
          <h1>{{ current() ? 'Biên bản kiểm kê ' + current()!.code : t.title }}</h1>
          <p class="subtitle">{{ current() ? 'Ngày ' + day(current()!.date) + (current()!.members ? ' · ' + current()!.members : '') : t.lead }}</p>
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
              <thead><tr><th scope="col">{{ t.Thing }}</th><th scope="col">Bộ phận</th>@if (tool) { <th scope="col" class="r">SL sổ sách</th><th scope="col" class="r">SL đếm được</th> }<th scope="col" class="r">{{ t.cost }}</th><th scope="col" class="r">Còn lại</th><th scope="col">Thực tế</th><th scope="col">Ghi chú</th></tr></thead>
              <tbody>
                @for (r of rows(); track r.assetId; let i = $index) {
                  <tr>
                    <td><span class="code">{{ r.code }}</span><br />{{ r.name }}</td><td>{{ r.department ?? '' }}</td>
                    @if (tool) { <td class="r num">{{ r.quantity }}</td><td class="r"><input type="number" min="0" class="num qty-input" [ngModel]="r.actual" (ngModelChange)="patch(i, { actual: $event })" [attr.aria-label]="'Số đếm được ' + r.name" /></td> }
                    <td class="r num">{{ money(r.cost) }}</td><td class="r num">{{ money(r.remaining) }}</td>
                    <td><select [ngModel]="r.condition" (ngModelChange)="setCondition(i, $event)" [attr.aria-label]="'Tình trạng ' + r.name">
                      @for (c of conditions; track c.value) { <option [value]="c.value">{{ c.label }}</option> }
                    </select></td>
                    <td><input type="text" maxlength="300" [ngModel]="r.note" (ngModelChange)="patch(i, { note: $event })" [attr.aria-label]="'Ghi chú ' + r.name" /></td>
                  </tr>
                } @empty { <tr><td [attr.colspan]="tool ? 8 : 6" class="book-none">{{ loading() ? 'Đang tải…' : 'Không có ' + t.thing + ' nào trên sổ vào ngày này.' }}</td></tr> }
              </tbody>
            </table>
          </div>

          <h3 class="form-section-title">{{ t.Thing }} thừa, chưa có trên sổ</h3>
          @for (x of extras(); track $index; let i = $index) {
            <div class="form-grid-3">
              <div class="field"><label [for]="'kts-xn' + i">Tên {{ t.thing }}</label><input [id]="'kts-xn' + i" type="text" maxlength="200" [ngModel]="x.name" (ngModelChange)="patchExtra(i, { name: $event })" /></div>
              <div class="field"><label [for]="'kts-xd' + i">Bộ phận</label><input [id]="'kts-xd' + i" type="text" maxlength="120" [ngModel]="x.department" (ngModelChange)="patchExtra(i, { department: $event })" /></div>
              @if (tool) { <div class="field"><label [for]="'kts-xq' + i">Số lượng</label><input [id]="'kts-xq' + i" type="number" min="1" class="num" [ngModel]="x.quantity" (ngModelChange)="patchExtra(i, { quantity: $event })" /></div> }
              <div class="field"><label [for]="'kts-xo' + i">Ghi chú</label><input [id]="'kts-xo' + i" type="text" maxlength="300" [ngModel]="x.note" (ngModelChange)="patchExtra(i, { note: $event })" /></div>
            </div>
          }
          <button type="button" class="btn" (click)="addExtra()"><app-nav-icon name="plus" />Thêm {{ t.thing }} thừa</button>
          <div class="field kts-note">
            <label for="kts-note">Kết luận, kiến nghị</label>
            <textarea id="kts-note" rows="2" maxlength="500" [ngModel]="note()" (ngModelChange)="note.set($event)"></textarea>
          </div>
        </section>
        <div class="form-actions-bar">
          <span class="hint" role="status">{{ issue() || rows().length + ' ' + t.thing + ', ' + found('MAT') + ' không thấy, ' + found('HONG') + ' hỏng' + (tool ? ', ' + short() + ' thiếu số lượng' : '') }}</span>
          <div class="form-actions">
            <button type="button" class="btn" (click)="creating.set(false)">Huỷ</button>
            <button type="button" class="btn btn-primary" [disabled]="busy() || loading() || !date() || !!issue() || (!rows().length && !namedExtras().length)" (click)="save()"><app-nav-icon name="check" />Lưu biên bản</button>
          </div>
        </div>
      } @else if (current(); as c) {
        <dl class="list-totals">
          <div><dt>{{ t.Thing }} trên sổ</dt><dd class="num">{{ onBook(c).length }}</dd></div>
          <div><dt>Không thấy</dt><dd class="num" [class.text-danger]="count(c, 'MAT') > 0">{{ count(c, 'MAT') }}</dd></div>
          @if (tool) { <div><dt>Thiếu số lượng</dt><dd class="num" [class.text-danger]="shortOf(c) > 0">{{ shortOf(c) }}</dd></div> }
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
            @if (!tool) { <button type="button" [attr.aria-pressed]="tab() === 'adjust'" (click)="tab.set('adjust')">Nâng cấp, đánh giá lại</button> }
          </div>
          <button type="button" class="filter-toggle" [attr.aria-pressed]="showCancelled()" (click)="showCancelled.set(!showCancelled())">Hiện phiếu đã huỷ</button>
        </div>
        @if (tab() === 'count') {
          <app-data-table [columns]="countColumns" [rows]="visibleCounts()" [actions]="countActions()" emptyTitle="Chưa có biên bản kiểm kê" [emptyHint]="'Lập biên bản để so ' + t.thing + ' trên sổ với thực tế.'" />
        } @else if (tab() === 'adjust') {
          <app-data-table [columns]="adjustColumns" [rows]="visibleAdjusts()" [actions]="canEdit ? adjustActions() : undefined" emptyTitle="Chưa nâng cấp, đánh giá lại tài sản nào" emptyHint="Bấm Nâng cấp, đánh giá ở dòng tài sản trong trang Tài sản cố định." />
        } @else {
          <app-data-table [columns]="moveColumns" [rows]="visibleMoves()" [actions]="canEdit ? moveActions() : undefined" [emptyTitle]="'Chưa điều chuyển ' + t.thing + ' nào'" [emptyHint]="t.moveHint" />
        }
      }
    </div>

    @if (printing(); as p) {
      <app-print-document [title]="t.printTitle" [formNo]="t.formNo" [no]="p.code" [date]="p.date" [signers]="signers(p)">
        <dl pdMeta class="pd-meta"><div><dt>Ban kiểm kê</dt><dd>{{ p.members ?? '' }}</dd></div></dl>
        <table class="pd-table">
          <thead><tr><th>STT</th><th>Mã</th><th>Tên {{ t.thing }}</th><th>Bộ phận</th>@if (tool) { <th class="r">SL sổ</th><th class="r">SL đếm</th> }<th class="r">{{ t.cost }}</th><th class="r">{{ t.used }}</th><th class="r">Còn lại</th><th>Thực tế</th><th>Ghi chú</th></tr></thead>
          <tbody>
            @for (l of p.lines; track $index) {
              <tr><td>{{ $index + 1 }}</td><td>{{ l.code ?? '' }}</td><td>{{ l.name }}</td><td>{{ l.department ?? '' }}</td>@if (tool) { <td class="r">{{ l.assetId ? l.quantity : '' }}</td><td class="r">{{ l.actualQuantity }}</td> }<td class="r">{{ l.assetId ? money(l.cost) : '' }}</td><td class="r">{{ l.assetId ? money(l.accumulated) : '' }}</td><td class="r">{{ l.assetId ? money(l.remaining) : '' }}</td><td>{{ conditionText(l) }}</td><td>{{ l.note ?? '' }}</td></tr>
            }
          </tbody>
          <tfoot><tr><td [attr.colspan]="tool ? 6 : 4">Cộng</td><td class="r">{{ money(sum(p, 'cost')) }}</td><td class="r">{{ money(sum(p, 'accumulated')) }}</td><td class="r">{{ money(sum(p, 'remaining')) }}</td><td colspan="2"></td></tr></tfoot>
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
    <ng-template #adjustActionsTpl let-a>
      @if (!a.isCancelled) { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="cancelAdjust(a)">Huỷ</button> }
    </ng-template>
  `,
  styles: [`.kts-note { margin-top: var(--space-md); } .qty-input { width: 5.5rem; text-align: right; }`],
})
export class AccountingAssetRecordsComponent {
  private readonly svc = inject(AccountingService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  private readonly printer = inject(PrintService);
  readonly kind: AssetKind = inject(ActivatedRoute).snapshot.data['kind'] === 'tool' ? 'tool' : 'asset';
  readonly tool = this.kind === 'tool';
  readonly t = TEXT[this.kind];
  readonly canEdit = inject(AuthService).can('accounting.manual');
  readonly money = formatVnd;
  readonly day = formatDay;
  readonly today = isoDay(new Date());
  readonly conditions = CONDITIONS;
  private readonly countRef = viewChild<TemplateRef<{ $implicit: AssetCountView }>>('countActionsTpl');
  private readonly moveRef = viewChild<TemplateRef<{ $implicit: AssetTransferView }>>('moveActionsTpl');
  private readonly adjustRef = viewChild<TemplateRef<{ $implicit: AssetAdjustmentView }>>('adjustActionsTpl');
  readonly adjustActions = computed(() => this.adjustRef());
  readonly countActions = computed(() => this.countRef());
  readonly moveActions = computed(() => this.moveRef());

  readonly conditionText = (l: AssetCountLineView) => (l.assetId ? CONDITIONS.find((c) => c.value === l.condition)!.label : 'Thừa so với sổ');
  readonly onBook = (c: AssetCountView) => c.lines.filter((l) => l.assetId);
  readonly count = (c: AssetCountView, condition: AssetCondition) => this.onBook(c).filter((l) => l.condition === condition).length;
  readonly shortOf = (c: AssetCountView) => this.onBook(c).filter((l) => (l.actualQuantity ?? 0) < (l.quantity ?? 0)).length;
  readonly sum = (c: AssetCountView, key: 'cost' | 'accumulated' | 'remaining') => c.lines.reduce((s, l) => s + l[key], 0);

  readonly countColumns: DataTableColumn<AssetCountView>[] = [
    { key: 'code', label: 'Số biên bản', copy: true },
    { key: 'date', label: 'Ngày', format: (c) => formatDay(c.date), mono: true },
    { key: 'assets', label: this.t.Thing, align: 'right', format: (c) => String(this.onBook(c).length) },
    { key: 'lost', label: 'Không thấy', align: 'right', format: (c) => String(this.count(c, 'MAT')) },
    ...(this.tool ? [{ key: 'short', label: 'Thiếu số lượng', align: 'right' as const, format: (c: AssetCountView) => String(this.shortOf(c)) }] : []),
    { key: 'broken', label: 'Hỏng', align: 'right', format: (c) => String(this.count(c, 'HONG')) },
    { key: 'extra', label: 'Thừa', align: 'right', format: (c) => String(c.lines.length - this.onBook(c).length) },
    { key: 'members', label: 'Ban kiểm kê', format: (c) => c.members ?? '' },
    { key: 'status', label: 'Trạng thái', format: (c) => (c.isCancelled ? 'Đã huỷ' : 'Đã lập'), badge: (c) => (c.isCancelled ? 'badge-muted' : 'badge-success') },
  ];
  readonly lineColumns: DataTableColumn<AssetCountLineView>[] = [
    { key: 'code', label: 'Mã', format: (l) => l.code ?? '', mono: true },
    { key: 'name', label: `Tên ${this.t.thing}` },
    { key: 'department', label: 'Bộ phận', format: (l) => l.department ?? '' },
    ...(this.tool ? [
      { key: 'quantity', label: 'SL sổ sách', align: 'right' as const, format: (l: AssetCountLineView) => (l.assetId ? String(l.quantity) : '') },
      { key: 'actualQuantity', label: 'SL đếm được', align: 'right' as const, format: (l: AssetCountLineView) => String(l.actualQuantity) },
    ] : []),
    { key: 'cost', label: this.t.cost, align: 'right', format: (l) => (l.assetId ? formatVnd(l.cost) : '') },
    { key: 'accumulated', label: this.t.used, align: 'right', format: (l) => (l.assetId ? formatVnd(l.accumulated) : '') },
    { key: 'remaining', label: 'Còn lại', align: 'right', format: (l) => (l.assetId ? formatVnd(l.remaining) : '') },
    { key: 'condition', label: 'Thực tế', format: (l) => this.conditionText(l), badge: (l) => (l.assetId ? CONDITIONS.find((c) => c.value === l.condition)!.badge : 'badge-warning') },
    { key: 'disposed', label: 'Xử lý', format: (l) => (l.disposed ? this.t.gone : '') },
    { key: 'note', label: 'Ghi chú', format: (l) => l.note ?? '' },
  ];
  readonly moveColumns: DataTableColumn<AssetTransferView>[] = [
    { key: 'code', label: 'Số phiếu', copy: true },
    { key: 'date', label: 'Ngày', format: (t) => formatDay(t.date), mono: true },
    { key: 'asset', label: this.t.Thing, format: (m) => `${m.assetCode} ${m.assetName}` },
    { key: 'fromDepartment', label: 'Từ bộ phận', format: (t) => t.fromDepartment ?? 'Chưa ghi' },
    { key: 'toDepartment', label: 'Đến bộ phận' },
    { key: 'account', label: 'TK chi phí', format: (t) => (t.fromAccount === t.toAccount ? t.toAccount : `${t.fromAccount} → ${t.toAccount}`), mono: true },
    { key: 'reason', label: 'Lý do', format: (t) => t.reason ?? '' },
    { key: 'status', label: 'Trạng thái', format: (t) => (t.isCancelled ? 'Đã huỷ' : 'Đã chuyển'), badge: (t) => (t.isCancelled ? 'badge-muted' : 'badge-success') },
  ];
  readonly adjustColumns: DataTableColumn<AssetAdjustmentView>[] = [
    { key: 'code', label: 'Số phiếu', copy: true },
    { key: 'date', label: 'Ngày', format: (a) => formatDay(a.date), mono: true },
    { key: 'asset', label: 'Tài sản', format: (a) => `${a.assetCode} ${a.assetName}` },
    { key: 'kind', label: 'Loại', format: (a) => (a.kind === 'NANG_CAP' ? 'Nâng cấp' : 'Đánh giá lại'), filter: 'select' },
    { key: 'fromCost', label: 'Nguyên giá cũ', align: 'right', format: (a) => formatVnd(a.fromCost) },
    { key: 'toCost', label: 'Nguyên giá mới', align: 'right', format: (a) => formatVnd(a.toCost) },
    { key: 'toAccumulated', label: 'Hao mòn', align: 'right', format: (a) => (a.fromAccumulated === a.toAccumulated ? formatVnd(a.toAccumulated) : `${formatVnd(a.fromAccumulated)} → ${formatVnd(a.toAccumulated)}`), filterValue: (a) => a.toAccumulated },
    { key: 'months', label: 'Số tháng còn trích', align: 'right', format: (a) => (a.fromMonths === a.toMonths ? String(a.toMonths) : `${a.fromMonths} → ${a.toMonths}`), filterValue: (a) => a.toMonths },
    { key: 'counterAccount', label: 'TK đối ứng', format: (a) => a.counterAccount ?? '', mono: true },
    { key: 'reason', label: 'Lý do' },
    { key: 'status', label: 'Trạng thái', format: (a) => (a.isCancelled ? 'Đã huỷ' : 'Đã ghi'), badge: (a) => (a.isCancelled ? 'badge-muted' : 'badge-success') },
  ];

  readonly tab = signal<'count' | 'move' | 'adjust'>('count');
  readonly showCancelled = signal(false);
  readonly counts = signal<AssetCountView[]>([]);
  readonly moves = signal<AssetTransferView[]>([]);
  readonly visibleCounts = computed(() => this.counts().filter((c) => this.showCancelled() || !c.isCancelled));
  readonly visibleMoves = computed(() => this.moves().filter((t) => this.showCancelled() || !t.isCancelled));
  readonly adjusts = signal<AssetAdjustmentView[]>([]);
  readonly visibleAdjusts = computed(() => this.adjusts().filter((a) => this.showCancelled() || !a.isCancelled));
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
  readonly short = computed(() => this.rows().filter((r) => (r.actual ?? 0) < (r.quantity ?? 0)).length);
  readonly issue = computed(() => {
    if (!this.tool) return '';
    const bad = this.rows().find((r) => r.actual === null || !Number.isInteger(r.actual) || r.actual < 0 || (r.condition === 'MAT' && r.actual > 0));
    if (bad) return bad.condition === 'MAT' && (bad.actual ?? 0) > 0 ? `${bad.code} ghi "Không thấy" thì số đếm được phải là 0.` : `Nhập số đếm được của ${bad.code} (số nguyên, từ 0).`;
    const extra = this.namedExtras().find((x) => !x.quantity || !Number.isInteger(x.quantity) || x.quantity < 1);
    return extra ? `Nhập số lượng của ${extra.name.trim()}.` : '';
  });
  readonly found = (condition: AssetCondition) => this.rows().filter((r) => r.condition === condition).length;
  private seq = 0;

  constructor() { void this.load(); }

  async load() {
    try {
      const [counts, moves, adjusts] = await Promise.all([this.svc.assetCounts(this.kind), this.svc.assetTransfers(this.kind), this.tool ? [] : this.svc.assetAdjustments()]);
      this.counts.set(counts);
      this.moves.set(moves);
      this.adjusts.set(adjusts);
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
      const book = await this.svc.assetBook(date, this.kind);
      if (seq !== this.seq) return;
      const old = new Map(this.rows().map((r) => [r.assetId, r]));
      this.rows.set(book.map((b) => ({ ...b, condition: old.get(b.assetId)?.condition ?? 'TOT', actual: old.get(b.assetId)?.actual ?? b.quantity ?? null, note: old.get(b.assetId)?.note ?? '' })));
    } catch (e) { this.toast.error(errorText(e)); } finally { if (seq === this.seq) this.loading.set(false); }
  }

  patch(i: number, p: Partial<Row>) { this.rows.update((l) => l.map((r, x) => (x === i ? { ...r, ...p } : r))); }
  /** Không thấy thì số đếm được về 0; đổi lại thì lấy số trên sổ. */
  setCondition(i: number, condition: AssetCondition) {
    const r = this.rows()[i];
    this.patch(i, { condition, actual: condition === 'MAT' ? 0 : r.condition === 'MAT' ? (r.quantity ?? null) : r.actual });
  }
  addExtra() { this.extras.update((l) => [...l, { name: '', department: '', quantity: 1, note: '' }]); }
  patchExtra(i: number, p: Partial<Extra>) { this.extras.update((l) => l.map((r, x) => (x === i ? { ...r, ...p } : r))); }

  async save() {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const c = await this.svc.createAssetCount({
        date: this.date(), members: this.members().trim() || undefined, note: this.note().trim() || undefined,
        lines: this.rows().map((r) => ({ assetId: r.assetId, condition: r.condition, ...(this.tool ? { actualQuantity: r.actual! } : {}), note: r.note.trim() || undefined })),
        extras: this.namedExtras().map((x) => ({ name: x.name.trim(), department: x.department.trim() || undefined, ...(this.tool ? { actualQuantity: x.quantity! } : {}), note: x.note.trim() || undefined })),
      }, this.kind);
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
    return this.cancel(`Huỷ biên bản ${c.code}?`, `Biên bản vẫn xem lại được. ${this.t.Thing} và sổ sách không đổi.`, (r) => this.svc.cancelAssetCount(c.id, r, this.kind), `Đã huỷ ${c.code}.`);
  }

  cancelMove(m: AssetTransferView) {
    return this.cancel(`Huỷ điều chuyển ${m.code}?`, `${m.assetCode} trở lại ${m.fromDepartment ?? 'bộ phận chưa ghi'}, ${this.t.expense} vào TK ${m.fromAccount}.`, (r) => this.svc.cancelAssetTransfer(m.id, r, this.kind), `Đã huỷ ${m.code}.`);
  }

  cancelAdjust(a: AssetAdjustmentView) {
    return this.cancel(`Huỷ điều chỉnh ${a.code}?`, `${a.assetCode} trở lại nguyên giá ${formatVnd(a.fromCost)}, còn trích ${a.fromMonths} tháng${a.counterAccount ? ', bút toán được đảo' : ''}.`, (r) => this.svc.cancelAssetAdjustment(a.id, r), `Đã huỷ ${a.code}.`);
  }

  signers(c: AssetCountView): PrintSigner[] {
    return [{ role: 'Giám đốc' }, { role: 'Kế toán trưởng' }, { role: 'Trưởng ban kiểm kê' }, { role: 'Người lập', name: c.createdBy }];
  }

  async print(c: AssetCountView) {
    await this.printer.print('tt133-05tscd', 'A4', () => this.printing.set(c), () => this.printing.set(null));
  }
}
