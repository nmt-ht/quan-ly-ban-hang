/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { ConfirmService, DialogField } from '../../shared/confirm/confirm.service';
import { ActivatedRoute } from '@angular/router';
import { Component, TemplateRef, computed, inject, signal, viewChild, effect } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { AuthService } from '../../core/services/auth.service';
import { AdjustItem, DailyBatch, DailyView, OutstandingItem, OutstandingView, RecordImportResult, RecordImportRow, RecordedInvoice } from '../../core/models/einvoice.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { DataTableColumn, DataTableComponent } from '../../shared/data-table/data-table.component';
import { SheetRow, downloadWorkbook, exportFileName, readSheet } from '../../shared/excel.util';
import { formatVnd } from '../../shared/format.util';
import { PeriodFilterComponent, PeriodValue } from '../../shared/period-filter/period-filter.component';
import { formatDay, isoDay, presetRange } from '../../shared/period';
import { ADJUST_COLUMNS, ADJUST_NOTES, EXPORT_COLUMNS, EXPORT_NOTES, ImportColumnMap, adjustRows, detectColumns, exportRows, importRows } from './einvoice-file';
import { EInvoiceService } from './einvoice.service';
import { blankBuyer, buyerFormIssue, cleanBuyer, emptyBuyer } from './invoice-buyer';
import { DateInputDirective } from '../../shared/date-input/date-input.directive';
import { ToastService } from '../../core/services/toast.service';

const SERIES_KEY = 'einvoice.series';
const STATUS_LABEL: Record<string, string> = { PENDING: 'Đang chờ', ISSUED: 'Đã ghi nhận', FAILED: 'Lỗi', REPLACED: 'Đã thay thế', VOID: 'Đã gỡ' };
const KIND_LABEL: Record<string, string> = { ORIGINAL: 'Gốc', ADJUST: 'Điều chỉnh', REPLACE: 'Thay thế' };
type Tab = 'can-lap' | 'dieu-chinh' | 'da-ghi' | 'gop-ngay' | 'nhap-file';
interface RecForm { item: OutstandingItem; templateCode: '1' | '2'; series: string; number: string; date: string }
/** Ghi nhận hoá đơn gộp: các đợt giao là đúng danh sách đang hiện (đã xuất Excel) lúc mở form. */
interface BatchForm { date: string; deliveryIds: string[]; total: number; templateCode: '1' | '2'; series: string; number: string; issueDate: string }

function savedSeries(): string {
  try { return localStorage.getItem(SERIES_KEY) || `C${String(new Date().getFullYear()).slice(2)}TAA`; }
  catch { return `C${String(new Date().getFullYear()).slice(2)}TAA`; }
}

/**
 * /hoa-don-ban — hoá đơn bán ra phát hành ngoài phần mềm (cổng của nhà cung cấp, ví dụ MISA): xem đợt giao chưa có hoá đơn, xuất Excel
 * để nhập lên cổng, ghi nhận số hoá đơn (tay hoặc nhập danh sách từ cổng) để bảng kê thuế bán ra có đủ số liệu. Phần mềm không tự
 * phát hành hoá đơn có giá trị pháp lý.
 */
@Component({
  selector: 'app-sales-invoices',
  standalone: true,
  imports: [DateInputDirective, FormsModule, NavIconComponent, DataTableComponent, PeriodFilterComponent],
  styles: [`.gn-batches { margin-top: var(--space-lg); }`],
  template: `
    <div class="page-header">
      <div>
        <h1>Hoá đơn bán ra</h1>
        <p class="subtitle">Hoá đơn được lập và ký trên cổng của nhà cung cấp (MISA…). Tại đây xuất dữ liệu bán hàng để nhập lên cổng, rồi ghi nhận số hoá đơn đã phát hành.</p>
      </div>
      @if (tab() === 'can-lap' && outstanding(); as o) {
        <div class="toolbar">
          <button type="button" class="btn btn-primary" [disabled]="busy() || !o.items.length" (click)="exportExcel()">
            <app-nav-icon name="download" />Xuất Excel {{ selected().length ? '(' + selected().length + ' dòng đã chọn)' : '(tất cả ' + o.items.length + ' dòng)' }}
          </button>
        </div>
      }
      @if (tab() === 'dieu-chinh' && adjusts(); as a) {
        <div class="toolbar">
          <button type="button" class="btn btn-primary" [disabled]="busy() || !a.length" (click)="exportAdjusts()"><app-nav-icon name="download" />Xuất Excel ({{ a.length }} phiếu)</button>
        </div>
      }
    </div>

    <div class="detail-tabs" role="tablist">
      <button type="button" role="tab" [attr.aria-selected]="tab() === 'can-lap'" (click)="tab.set('can-lap')">Cần lập hoá đơn @if (outstanding()) { <span class="tab-count num">{{ outstanding()!.items.length }}</span> }</button>
      <button type="button" role="tab" [attr.aria-selected]="tab() === 'dieu-chinh'" (click)="tab.set('dieu-chinh'); loadAdjusts()">Cần điều chỉnh @if (adjusts()) { <span class="tab-count num">{{ adjusts()!.length }}</span> }</button>
      <button type="button" role="tab" [attr.aria-selected]="tab() === 'da-ghi'" (click)="tab.set('da-ghi'); loadList()">Đã ghi nhận @if (list()) { <span class="tab-count num">{{ list()!.length }}</span> }</button>
      <button type="button" role="tab" [attr.aria-selected]="tab() === 'gop-ngay'" (click)="tab.set('gop-ngay'); loadDaily()">Gộp theo ngày @if (daily()?.items?.length) { <span class="tab-count num">{{ daily()!.items.length }}</span> }</button>
      @if (canRecord()) { <button type="button" role="tab" [attr.aria-selected]="tab() === 'nhap-file'" (click)="tab.set('nhap-file')">Nhập số hoá đơn từ file</button> }
    </div>

    @if (tab() === 'gop-ngay') {
      <div class="filters-bar">
        <input type="text" appDate aria-label="Ngày bán" [ngModel]="dailyDate()" (ngModelChange)="dailyDate.set($event); loadDaily()" />
        <button type="button" class="btn" (click)="loadDaily()"><app-nav-icon name="refresh" />Tải lại</button>
      </div>
      <p class="rp-notes">Đơn bán lẻ trong ngày mà khách không lấy hoá đơn lẻ được lập chung một hoá đơn "Người mua không lấy hoá đơn" trên cổng. Khách cần hoá đơn riêng thì ghi người mua ở tab Cần lập hoá đơn trước khi gộp.</p>

      @if (batchForm(); as f) {
        <section class="card section-block" aria-labelledby="gn-rec">
          <h2 id="gn-rec" class="form-section-title">Ghi nhận hoá đơn gộp ngày {{ formatDay(f.date) }} · {{ f.deliveryIds.length }} đơn · {{ money(f.total) }}</h2>
          <p class="hint"><strong>Lưu ý:</strong> sau khi ghi nhận, không gỡ riêng một đơn khỏi hoá đơn gộp. Khách đòi hoá đơn lẻ sau đó: gỡ ghi nhận cả hoá đơn gộp (và điều chỉnh trên cổng), rồi gộp lại.</p>
          <div class="form-grid-3">
            <div class="field">
              <label for="gn-tpl">Mẫu số</label>
              <select id="gn-tpl" [ngModel]="f.templateCode" (ngModelChange)="patchBatch({ templateCode: $event })"><option value="1">1 — Hoá đơn GTGT</option><option value="2">2 — Hoá đơn bán hàng</option></select>
            </div>
            <div class="field">
              <label for="gn-series">Ký hiệu <span class="required-mark">*</span></label>
              <input id="gn-series" type="text" class="num" maxlength="6" placeholder="C26TAA" [ngModel]="f.series" (ngModelChange)="patchBatch({ series: $event.toUpperCase() })" />
            </div>
            <div class="field">
              <label for="gn-no">Số hoá đơn <span class="required-mark">*</span></label>
              <input id="gn-no" type="text" class="num" inputmode="numeric" maxlength="8" [ngModel]="f.number" (ngModelChange)="patchBatch({ number: $event })" />
            </div>
            <div class="field">
              <label for="gn-date">Ngày hoá đơn <span class="required-mark">*</span></label>
              <input id="gn-date" appDate [ngModel]="f.issueDate" (ngModelChange)="patchBatch({ issueDate: $event })" />
              <span class="hint">Không trước ngày bán {{ formatDay(f.date) }}.</span>
            </div>
          </div>
          <div class="toolbar">
            <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="saveBatch()">Ghi nhận hoá đơn gộp</button>
            <button type="button" class="btn" (click)="batchForm.set(null)">Huỷ</button>
          </div>
        </section>
      }

      @if (daily(); as d) {
        <dl class="list-totals">
          <div><dt>Đơn chờ gộp</dt><dd class="num" [class.text-warning]="d.items.length > 0">{{ d.items.length }}</dd></div>
          <div><dt>Giá trị (gồm thuế)</dt><dd class="num">{{ money(d.total) }}</dd></div>
        </dl>
        <div class="toolbar">
          <button type="button" class="btn btn-primary" [disabled]="busy() || !d.items.length" (click)="exportDaily()"><app-nav-icon name="download" />Xuất Excel hoá đơn gộp</button>
          @if (canRecord()) { <button type="button" class="btn" [disabled]="busy() || !d.items.length || !!batchForm()" (click)="openBatch()">Ghi nhận số hoá đơn gộp</button> }
        </div>
        <div class="rp-surface rp-grid">
          <table class="book-table">
            <thead><tr><th scope="col">Đơn bán lẻ</th><th scope="col">Giờ bán</th><th scope="col" class="r">Đã trả, giảm giá</th><th scope="col" class="r">Lên hoá đơn (gồm thuế)</th></tr></thead>
            <tbody>
              @for (i of d.items; track i.deliveryId) {
                <tr><td class="code">{{ i.orderCode }}</td><td class="num">{{ timeOf(i.at) }}</td><td class="r num">{{ money(i.reduced) }}</td><td class="r num">{{ money(i.amount) }}</td></tr>
              } @empty {
                <tr><td class="book-none" colspan="4">Không còn đơn bán lẻ nào chờ gộp trong ngày này.</td></tr>
              }
            </tbody>
          </table>
        </div>
        @if (d.batches.length) {
          <h2 class="form-section-title gn-batches">Hoá đơn gộp của ngày</h2>
          <div class="rp-surface rp-grid">
            <table class="book-table">
              <thead><tr>
                <th scope="col">Hoá đơn</th><th scope="col">Ngày hoá đơn</th><th scope="col" class="r">Số đơn</th><th scope="col" class="r">Giá trị (gồm thuế)</th>
                <th scope="col">Trạng thái</th><th scope="col"><span class="visually-hidden">Thao tác</span></th>
              </tr></thead>
              <tbody>
                @for (b of d.batches; track b.id) {
                  <tr>
                    <td class="code">{{ b.templateCode }}{{ b.series }} · {{ b.number }}</td><td class="num">{{ formatDay(b.issueDate) }}</td>
                    <td class="r num">{{ b.orderCount }}</td><td class="r num">{{ money(b.total) }}</td>
                    <td><span class="badge" [class.badge-success]="b.status === 'ISSUED'" [class.badge-muted]="b.status === 'VOID'">{{ statusLabel(b.status) }}</span>@if (b.reason) { <span class="hint"> {{ b.reason }}</span> }</td>
                    <td class="r">@if (canRecord() && b.status === 'ISSUED') { <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="askVoidBatch(b)">Gỡ ghi nhận</button> }</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      } @else if (!failure()) {
        <div class="empty-state"><h3>Đang tải…</h3></div>
      }
    }

    @if (tab() === 'can-lap' || tab() === 'da-ghi' || tab() === 'dieu-chinh') {
      <div class="filters-bar">
        <input type="search" class="filter-search" placeholder="Tìm số đơn, khách, MST…" aria-label="Tìm hoá đơn" [value]="search()" (input)="search.set($any($event.target).value)" (keyup.enter)="reload()" />
        @if (tab() === 'da-ghi') {
          <select aria-label="Trạng thái" [value]="status()" (change)="status.set($any($event.target).value); loadList()">
            <option value="">Mọi trạng thái</option><option value="ISSUED">Đã ghi nhận</option><option value="VOID">Đã gỡ</option><option value="REPLACED">Đã thay thế</option>
          </select>
        }
        <app-period-filter [value]="period()" (valueChange)="onPeriod($event)" />
        <button type="button" class="btn" (click)="reload()"><app-nav-icon name="refresh" />Tải lại</button>
      </div>
    }

    @if (tab() === 'can-lap') {
      @if (rec(); as r) {
        <section class="card section-block" aria-labelledby="hd-rec">
          <h2 id="hd-rec" class="form-section-title">Ghi nhận số hoá đơn cho {{ r.item.ref }}</h2>
          <div class="form-grid-3">
            <div class="field">
              <label for="hd-tpl">Mẫu số</label>
              <select id="hd-tpl" [ngModel]="r.templateCode" (ngModelChange)="patchRec({ templateCode: $event })"><option value="1">1 — Hoá đơn GTGT</option><option value="2">2 — Hoá đơn bán hàng</option></select>
            </div>
            <div class="field">
              <label for="hd-series">Ký hiệu <span class="required-mark">*</span></label>
              <input id="hd-series" type="text" class="num" maxlength="6" placeholder="C26TAA" [ngModel]="r.series" (ngModelChange)="patchRec({ series: $event.toUpperCase() })" />
            </div>
            <div class="field">
              <label for="hd-no">Số hoá đơn <span class="required-mark">*</span></label>
              <input id="hd-no" type="text" class="num" inputmode="numeric" maxlength="8" [ngModel]="r.number" (ngModelChange)="patchRec({ number: $event })" />
            </div>
            <div class="field">
              <label for="hd-date">Ngày hoá đơn <span class="required-mark">*</span></label>
              <input id="hd-date" appDate [ngModel]="r.date" (ngModelChange)="patchRec({ date: $event })" />
              <span class="hint">Không trước ngày giao {{ formatDay(r.item.date) }}.</span>
            </div>
          </div>
          <div class="toolbar">
            <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="saveRecord()">Ghi nhận</button>
            <button type="button" class="btn" (click)="rec.set(null)">Huỷ</button>
          </div>
        </section>
      }

      @if (outstanding(); as o) {
        @if (o.truncated) { <div class="notice">Có quá nhiều đơn trong khoảng ngày này, chỉ hiện một phần — thu hẹp khoảng ngày.</div> }
        <dl class="list-totals">
          <div><dt>Đợt giao chưa có hoá đơn</dt><dd class="num" [class.text-warning]="o.items.length > 0">{{ o.items.length }}</dd></div>
          <div><dt>Giá trị (gồm thuế)</dt><dd class="num">{{ money(outstandingTotal()) }}</dd></div>
        </dl>
        <p class="rp-notes">Nhập file Excel này lên cổng nhà cung cấp theo bước ghép cột; giữ cột "Mã tham chiếu" để nhập số hoá đơn về sau.</p>

        <div class="rp-surface rp-grid">
          <table class="book-table">
            <thead><tr>
              <th scope="col" class="check-col"><input type="checkbox" [checked]="allSelected()" (change)="toggleAll($any($event.target).checked)" aria-label="Chọn tất cả" /></th>
              <th scope="col">Mã tham chiếu</th><th scope="col">Ngày giao</th><th scope="col">Khách hàng</th><th scope="col">MST</th>
              <th scope="col" class="r">Giá trị (gồm thuế)</th><th scope="col"><span class="visually-hidden">Thao tác</span></th>
            </tr></thead>
            <tbody>
              @for (i of o.items; track i.ref) {
                <tr>
                  <td class="check-col"><input type="checkbox" [checked]="selected().includes(i.ref)" (change)="toggle(i.ref)" [attr.aria-label]="'Chọn ' + i.ref" /></td>
                  <td class="code">{{ i.ref }}</td><td class="num">{{ formatDay(i.date) }}</td>
                  <td>{{ i.customerName }}@if (i.retail && !i.buyer) { <span class="hint"> · không lấy hoá đơn lẻ</span> }</td><td class="code">{{ i.taxCode }}</td>
                  <td class="r num">{{ money(i.amount) }}</td>
                  <td class="r">
                    <span class="row-actions">
                      @if (i.retail && canSetBuyer()) {
                        <button type="button" class="btn row-act-btn" (click)="editBuyer(i)" [attr.aria-label]="'Người mua lấy hoá đơn của ' + i.ref">Người mua</button>
                      }
                      @if (canRecord()) { <button type="button" class="btn row-act-btn" (click)="openRecord(i)">Ghi nhận số</button> }
                    </span>
                  </td>
                </tr>
              } @empty {
                <tr><td class="book-none" colspan="7">Không có đợt giao nào chưa có hoá đơn trong khoảng ngày này.</td></tr>
              }
            </tbody>
          </table>
        </div>
      } @else if (!failure()) {
        <div class="empty-state"><h3>Đang tải…</h3></div>
      }
    }

    @if (tab() === 'dieu-chinh') {
      @if (adjusts(); as a) {
        <dl class="list-totals">
          <div><dt>Phiếu chưa có hoá đơn điều chỉnh</dt><dd class="num" [class.text-warning]="a.length > 0">{{ a.length }}</dd></div>
          <div><dt>Giá trị giảm (gồm thuế)</dt><dd class="num">{{ money(adjustTotal()) }}</dd></div>
        </dl>
        <p class="rp-notes">Khách trả hàng hoặc được giảm giá sau khi đã có hoá đơn thì lập hoá đơn điều chỉnh giảm trên cổng, rồi ghi nhận số tại đây. Chưa ghi nhận thì thuế trên bảng kê bán ra còn cao hơn sổ cái.</p>
        <div class="rp-surface rp-grid">
          <table class="book-table">
            <thead><tr>
              <th scope="col">Phiếu</th><th scope="col">Lý do</th><th scope="col">Ngày</th><th scope="col">Đơn</th><th scope="col">Khách hàng</th><th scope="col">Hoá đơn được điều chỉnh</th>
              <th scope="col" class="r">Giá trị giảm (gồm thuế)</th><th scope="col"><span class="visually-hidden">Thao tác</span></th>
            </tr></thead>
            <tbody>
              @for (i of a; track i.sourceId) {
                <tr>
                  <td class="code">{{ i.code }}</td><td>{{ i.source === 'RETURN' ? 'Trả hàng' : 'Giảm giá' }}: {{ i.reason }}</td>
                  <td class="num">{{ formatDay(i.date) }}</td><td class="code">{{ i.orderCode }}</td><td>{{ i.customerName }}</td>
                  <td class="num">{{ i.originals[0].label }}@if (i.originals.length > 1) { <span class="hint"> và {{ i.originals.length - 1 }} hoá đơn khác</span> }</td>
                  <td class="r num">{{ money(i.amount) }}</td>
                  <td class="r">@if (canRecord()) { <button type="button" class="btn row-act-btn" (click)="askAdjust(i)" [attr.aria-label]="'Ghi nhận hoá đơn điều chỉnh cho ' + i.code">Ghi nhận số</button> }</td>
                </tr>
              } @empty {
                <tr><td class="book-none" colspan="8">Không có phiếu trả hàng, giảm giá nào chờ hoá đơn điều chỉnh trong khoảng ngày này.</td></tr>
              }
            </tbody>
          </table>
        </div>
      } @else if (!failure()) {
        <div class="empty-state"><h3>Đang tải…</h3></div>
      }
    }

    @if (tab() === 'da-ghi') {

      <app-data-table [columns]="listColumns" [rows]="list() ?? []" [actions]="listActions()" emptyTitle="Chưa có hoá đơn nào" emptyHint="Hoá đơn đã ghi nhận trong khoảng ngày này sẽ hiện ở đây." />
    }

    @if (tab() === 'nhap-file' && canRecord()) {
      <p class="rp-notes">Xuất danh sách hoá đơn đã phát hành từ cổng ra Excel (dòng đầu là tiêu đề). Cần cột mã tham chiếu (hoặc diễn giải chứa mã), số hoá đơn và ngày hoá đơn; cột ký hiệu nếu có. Hoá đơn không có mã tham chiếu (không lập từ dữ liệu của phần mềm) được bỏ qua.</p>
      <div class="toolbar">
        <label class="btn"><app-nav-icon name="upload" />Chọn file Excel <input type="file" accept=".xlsx" class="visually-hidden" (change)="onFile($event)" /></label>
        <button type="button" class="btn" (click)="downloadSample()" title="File Excel mẫu có dòng ví dụ và hướng dẫn"><app-nav-icon name="download" />Tải file mẫu</button>
        @if (fileName()) { <span class="subtitle">{{ fileName() }} · {{ fileRows().length }} dòng</span> }
      </div>
      @if (fileRows().length) {
        <section class="card section-block" aria-labelledby="hd-map">
          <h2 id="hd-map" class="form-section-title">Ghép cột</h2>
          <div class="form-grid-3">
            <div class="field">
              <label for="hd-m-ref">Cột mã tham chiếu</label>
              <select id="hd-m-ref" [ngModel]="map().ref ?? ''" (ngModelChange)="setMap('ref', $event)"><option value="">Chọn cột…</option>@for (h of fileHeaders(); track h) { <option [value]="h">{{ h }}</option> }</select>
            </div>
            <div class="field">
              <label for="hd-m-no">Cột số hoá đơn</label>
              <select id="hd-m-no" [ngModel]="map().number ?? ''" (ngModelChange)="setMap('number', $event)"><option value="">Chọn cột…</option>@for (h of fileHeaders(); track h) { <option [value]="h">{{ h }}</option> }</select>
            </div>
            <div class="field">
              <label for="hd-m-date">Cột ngày hoá đơn</label>
              <select id="hd-m-date" [ngModel]="map().date ?? ''" (ngModelChange)="setMap('date', $event)"><option value="">Chọn cột…</option>@for (h of fileHeaders(); track h) { <option [value]="h">{{ h }}</option> }</select>
            </div>
            <div class="field">
              <label for="hd-m-series">Cột ký hiệu</label>
              <select id="hd-m-series" [ngModel]="map().series ?? ''" (ngModelChange)="setMap('series', $event)"><option value="">Không có</option>@for (h of fileHeaders(); track h) { <option [value]="h">{{ h }}</option> }</select>
            </div>
            <div class="field">
              <label for="hd-d-tpl">Mẫu số mặc định</label>
              <select id="hd-d-tpl" [ngModel]="templateCode()" (ngModelChange)="templateCode.set($event)"><option value="1">1 — Hoá đơn GTGT</option><option value="2">2 — Hoá đơn bán hàng</option></select>
            </div>
            <div class="field">
              <label for="hd-d-series">Ký hiệu mặc định (khi file không có)</label>
              <input id="hd-d-series" type="text" class="num" maxlength="6" [ngModel]="series()" (ngModelChange)="series.set($event.toUpperCase())" />
            </div>
          </div>
          <p class="hint">Đọc được {{ parsed().rows.length }} hoá đơn có mã tham chiếu.</p>
          @for (p of parsed().problems.slice(0, 5); track p) { <p class="hint text-danger">{{ p }}</p> }
          @if (parsed().problems.length > 5) { <p class="hint">… và {{ parsed().problems.length - 5 }} dòng khác.</p> }
          <div class="toolbar">
            <button type="button" class="btn" [disabled]="busy() || !parsed().rows.length" (click)="runImport(true)">Kiểm tra trước</button>
            <button type="button" class="btn btn-primary" [disabled]="busy() || !parsed().rows.length || !checked()" (click)="runImport(false)">Ghi nhận</button>
          </div>
        </section>
      }
      @if (result(); as r) {
        <dl class="list-totals">
          <div><dt>{{ r.dryRun ? 'Hợp lệ (chưa ghi)' : 'Đã ghi' }}</dt><dd class="num">{{ r.summary.ok }}</dd></div>
          <div><dt>Bỏ qua</dt><dd class="num">{{ r.summary.skipped }}</dd></div>
          <div><dt>Lỗi</dt><dd class="num" [class.text-danger]="r.summary.errors > 0">{{ r.summary.errors }}</dd></div>
        </dl>
        <div class="rp-surface book-wrap">
          <table class="book-table">
            <thead><tr><th scope="col">Mã tham chiếu</th><th scope="col">Số hoá đơn</th><th scope="col">Kết quả</th></tr></thead>
            <tbody>
              @for (x of r.results; track x.index) {
                <tr>
                  <td class="code">{{ x.ref || '—' }}</td><td class="code">{{ rowsSent()[x.index]?.number }}</td>
                  <td>
                    <span class="badge" [class.badge-success]="x.status === 'OK'" [class.badge-muted]="x.status === 'SKIPPED'" [class.badge-danger]="x.status === 'ERROR'">{{ x.status === 'OK' ? (r.dryRun ? 'Hợp lệ' : 'Đã ghi') : x.status === 'SKIPPED' ? 'Bỏ qua' : 'Lỗi' }}</span>
                    {{ x.message }}
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    }

    <ng-template #listActionsTpl let-r>
      @if (canRecord() && r.provider === 'EXTERNAL' && r.status === 'ISSUED' && !r.adjusted) {
        <span class="row-actions">
          @if (r.kind !== 'ADJUST' && !r.batch) { <button type="button" class="btn row-act-btn" (click)="askReplace(r)">Thay thế</button> }
          <button type="button" class="btn row-act-btn btn-danger-ghost" (click)="askVoid(r)">Gỡ ghi nhận</button>
        </span>
      }
    </ng-template>
  `,
})
export class SalesInvoicesComponent {
  protected readonly toast = inject(ToastService);
  /** A failure still shown by the page logic also raises a toast. */
  protected readonly failureToast = effect(() => this.toast.error(this.failure()));
  private readonly dialogs = inject(ConfirmService);
  private readonly svc = inject(EInvoiceService);
  private readonly auth = inject(AuthService);
  readonly money = formatVnd;
  readonly formatDay = formatDay;
  readonly statusLabel = (s: string) => STATUS_LABEL[s] ?? s;
  readonly canRecord = computed(() => this.auth.can('einvoice.issue'));
  readonly canSetBuyer = computed(() => this.auth.can('einvoice.issue') || this.auth.can('order.retail'));

  readonly tab = signal<Tab>('can-lap');
  readonly adjusts = signal<AdjustItem[] | null>(null);
  readonly adjustTotal = computed(() => (this.adjusts() ?? []).reduce((s, i) => s + i.amount, 0));
  readonly dailyDate = signal(isoDay(new Date()));
  readonly daily = signal<DailyView | null>(null);
  readonly batchForm = signal<BatchForm | null>(null);
  readonly period = signal<PeriodValue>({ preset: 'last30', range: presetRange('last30') });
  readonly from = computed(() => this.period().range.from ?? '');
  readonly to = computed(() => this.period().range.to ?? '');
  readonly search = signal('');
  readonly status = signal('');
  readonly failure = signal('');
  readonly busy = signal(false);

  readonly outstanding = signal<OutstandingView | null>(null);
  readonly list = signal<RecordedInvoice[] | null>(null);
  readonly selected = signal<string[]>([]);
  readonly rec = signal<RecForm | null>(null);
  readonly outstandingTotal = computed(() => (this.outstanding()?.items ?? []).reduce((sum, i) => sum + i.amount, 0));
  private readonly listActionsRef = viewChild<TemplateRef<{ $implicit: RecordedInvoice }>>('listActionsTpl');
  readonly listActions = computed(() => this.listActionsRef());
  readonly listColumns: DataTableColumn<RecordedInvoice>[] = [
    { key: 'issueDate', label: 'Ngày', format: (r) => formatDay(r.issueDate), mono: true },
    { key: 'invoice', label: 'Hoá đơn', format: (r) => `${r.templateCode}${r.series} · ${r.number || '—'}`, mono: true },
    { key: 'kind', label: 'Loại', format: (r) => `${KIND_LABEL[r.kind] ?? r.kind}${r.sourceCode ? ` (${r.sourceCode})` : ''}${r.originalNo ? ` cho ${r.originalNo}` : ''}` },
    { key: 'orderCode', label: 'Đơn' },
    { key: 'customerName', label: 'Khách hàng' },
    { key: 'total', label: 'Giá trị (gồm thuế)', align: 'right', format: (r) => formatVnd(r.total) },
    { key: 'status', label: 'Trạng thái', format: (r) => `${STATUS_LABEL[r.status] ?? r.status}${r.reason ? ` — ${r.reason}` : ''}`, badge: (r) => (r.status === 'ISSUED' ? 'badge-success' : r.status === 'FAILED' ? 'badge-danger' : r.status === 'PENDING' ? 'badge-warning' : 'badge-muted') },
    { key: 'provider', label: 'Nguồn', format: (r) => (r.provider === 'EXTERNAL' ? 'Cổng ngoài' : 'Phần mềm') },
  ];

  readonly allSelected = computed(() => {
    const items = this.outstanding()?.items ?? [];
    return items.length > 0 && items.every((i) => this.selected().includes(i.ref));
  });

  // nhập từ file
  readonly fileName = signal('');
  readonly fileHeaders = signal<string[]>([]);
  readonly fileRows = signal<SheetRow[]>([]);
  readonly map = signal<ImportColumnMap>({});
  readonly templateCode = signal<'1' | '2'>('1');
  readonly series = signal(savedSeries());
  readonly result = signal<RecordImportResult | null>(null);
  readonly rowsSent = signal<RecordImportRow[]>([]);
  /** Đã kiểm tra trước bộ dữ liệu hiện tại và có hoá đơn hợp lệ: mới cho ghi (các dòng lỗi vẫn bị bỏ, báo ở kết quả). */
  readonly checked = signal(false);
  readonly parsed = computed(() => importRows(this.fileRows(), this.map()));

  constructor() {
    if (inject(ActivatedRoute).snapshot.queryParamMap.get('tab') === 'dieu-chinh') {
      this.tab.set('dieu-chinh');
      // Chuông báo đếm phiếu trong 60 ngày qua: mở đúng khoảng đó.
      this.period.set({ preset: 'custom', range: { from: isoDay(new Date(Date.now() - 60 * 86_400_000)), to: isoDay(new Date()) } });
    }
    void this.loadOutstanding();
    void this.loadAdjusts();
  }

  onPeriod(v: PeriodValue) {
    this.period.set(v);
    this.reload();
  }

  reload() {
    return this.tab() === 'dieu-chinh' ? this.loadAdjusts() : this.tab() === 'da-ghi' ? this.loadList() : this.tab() === 'gop-ngay' ? this.loadDaily() : this.loadOutstanding();
  }

  async loadOutstanding() {
    this.failure.set('');
    try {
      this.outstanding.set(await this.svc.outstanding(this.from(), this.to(), this.search()));
      this.selected.update((s) => s.filter((r) => this.outstanding()!.items.some((i) => i.ref === r)));
    } catch (e) { this.failure.set(errorText(e)); }
  }

  async loadAdjusts() {
    this.failure.set('');
    try { this.adjusts.set((await this.svc.adjustments(this.from(), this.to(), this.search())).items); }
    catch (e) { this.failure.set(errorText(e)); }
  }

  exportAdjusts() {
    const items = (this.adjusts() ?? []).map(({ source, sourceId }) => ({ source, sourceId }));
    return this.run(async () => {
      const ok = (await this.svc.adjustExport(items)).filter((d) => d.invoice);
      if (!ok.length) throw new Error('Không còn phiếu nào chờ hoá đơn điều chỉnh. Bấm Tải lại.');
      await downloadWorkbook(exportFileName('Dữ liệu hoá đơn điều chỉnh'), [{ name: 'Hoá đơn điều chỉnh', columns: ADJUST_COLUMNS, rows: adjustRows(ok), notes: ADJUST_NOTES }]);
      this.toast.success(`Đã xuất ${ok.length} hoá đơn điều chỉnh.`);
    });
  }

  /** Mẫu số, ký hiệu, số và ngày: phần chung của các hộp thoại ghi nhận số hoá đơn. */
  private numberFields(templateCode: string, min: string): DialogField[] {
    return [
      { key: 'templateCode', label: 'Mẫu số', type: 'select', value: templateCode, options: [{ value: '1', label: '1 — Hoá đơn GTGT' }, { value: '2', label: '2 — Hoá đơn bán hàng' }] },
      { key: 'series', label: 'Ký hiệu', required: true, value: savedSeries(), maxLength: 6, placeholder: 'C26TAA' },
      { key: 'number', label: 'Số hoá đơn', required: true, maxLength: 8 },
      { key: 'issueDate', label: 'Ngày hoá đơn', type: 'date', required: true, value: isoDay(new Date()), min, max: isoDay(new Date()), hint: `Không trước ngày ${formatDay(min)}.` },
    ];
  }

  private numberOf(v: Record<string, string>) {
    return { templateCode: v['templateCode'] as '1' | '2', series: v['series'].trim().toUpperCase(), number: v['number'].trim(), issueDate: v['issueDate'] };
  }

  async askAdjust(i: AdjustItem): Promise<void> {
    const done = await this.dialogs.form({
      title: `Ghi nhận hoá đơn điều chỉnh cho ${i.code}`,
      message: `Điều chỉnh giảm ${formatVnd(i.amount)} (gồm thuế) của đơn ${i.orderCode}. Nhập số hoá đơn điều chỉnh đã lập và ký trên cổng.`,
      confirmLabel: 'Ghi nhận', cancelLabel: 'Đóng', tone: 'primary',
      fields: [
        ...(i.originals.length > 1 ? [{ key: 'originalId', label: 'Điều chỉnh cho hoá đơn', type: 'select' as const, value: i.originals[0].id, options: i.originals.map((o) => ({ value: o.id, label: `${o.label} · ${formatDay(o.issueDate)} · ${formatVnd(o.total)}` })) }] : []),
        ...this.numberFields(i.originals[0].label.startsWith('2') ? '2' : '1', i.originals.length === 1 && i.originals[0].issueDate > i.date ? i.originals[0].issueDate : i.date),
      ],
      run: (v) => this.svc.adjustRecord({ source: i.source, sourceId: i.sourceId, originalId: v['originalId'] || i.originals[0].id, ...this.numberOf(v) }),
    });
    if (!done) return;
    this.toast.success(`Đã ghi nhận hoá đơn điều chỉnh cho ${i.code}.`);
    await this.loadAdjusts();
  }

  async askReplace(r: RecordedInvoice): Promise<void> {
    const was = cleanBuyer(r.buyer ?? {});
    const done = await this.dialogs.form({
      title: `Thay thế hoá đơn ${r.templateCode}${r.series} số ${r.number}`,
      message: 'Dùng khi hoá đơn đã phát hành ghi sai thông tin và bạn đã lập hoá đơn thay thế trên cổng. Số tiền giữ nguyên; hoá đơn mới kê khai ở kỳ của hoá đơn cũ.',
      confirmLabel: 'Ghi nhận thay thế', cancelLabel: 'Đóng', tone: 'primary',
      fields: [
        ...this.numberFields(r.templateCode, r.issueDate),
        { key: 'reason', label: 'Lý do thay thế', required: true, maxLength: 300, placeholder: 'Ví dụ: Sai mã số thuế người mua' },
        { key: 'companyName', label: 'Tên đơn vị trên hoá đơn mới', value: was.companyName, maxLength: 400 },
        { key: 'taxCode', label: 'Mã số thuế', value: was.taxCode, maxLength: 20 },
        { key: 'address', label: 'Địa chỉ', value: was.address, maxLength: 500 },
        { key: 'name', label: 'Họ tên người mua', value: was.name, maxLength: 200 },
      ],
      run: (v) => {
        const buyer = cleanBuyer({ ...was, companyName: v['companyName'], taxCode: v['taxCode'], address: v['address'], name: v['name'] });
        const changed = JSON.stringify(buyer) !== JSON.stringify(was);
        const why = changed ? buyerFormIssue(buyer) : null;
        if (why) throw new Error(why);
        return this.svc.replaceRecord({ originalId: r.id, reason: v['reason'].trim(), ...this.numberOf(v), ...(changed ? { buyer } : {}) });
      },
    });
    if (!done) return;
    this.toast.success('Đã ghi nhận hoá đơn thay thế.');
    await this.loadList();
  }

  async loadList() {
    this.failure.set('');
    try { this.list.set((await this.svc.list(this.from(), this.to(), this.status(), this.search())).rows.sort((a, b) => b.issueDate.localeCompare(a.issueDate) || (b.number ?? '').localeCompare(a.number ?? '', 'vi', { numeric: true }))); }
    catch (e) { this.failure.set(errorText(e)); }
  }

  private async run(action: () => Promise<unknown>, done?: string) {
    if (this.busy()) return;
    this.busy.set(true);
    this.failure.set('');
    try {
      await action();
      if (done) this.toast.success(done);
    } catch (e) {
      this.failure.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }

  toggle(ref: string) {
    this.selected.update((s) => (s.includes(ref) ? s.filter((x) => x !== ref) : [...s, ref]));
  }

  toggleAll(on: boolean) {
    this.selected.set(on ? (this.outstanding()?.items ?? []).map((i) => i.ref) : []);
  }

  exportExcel() {
    const all = this.outstanding()?.items ?? [];
    const pick = this.selected().length ? all.filter((i) => this.selected().includes(i.ref)) : all;
    return this.run(async () => {
      const data = await this.svc.exportData(pick.map((i) => ({ orderId: i.orderId, deliveryId: i.deliveryId ?? undefined })));
      const ok = data.filter((d) => d.invoice);
      const bad = data.filter((d) => d.error);
      if (ok.length) {
        await downloadWorkbook(exportFileName('Dữ liệu hoá đơn bán ra'), [{ name: 'Hoá đơn', columns: EXPORT_COLUMNS, rows: exportRows(ok), notes: EXPORT_NOTES }]);
      }
      this.toast.success(`Đã xuất ${ok.length} hoá đơn.${bad.length ? ` Không xuất được ${bad.length}: ${bad.slice(0, 3).map((b) => b.error).join('; ')}` : ''}`);
    });
  }

  openRecord(item: OutstandingItem) {
    this.rec.set({ item, templateCode: '1', series: savedSeries(), number: '', date: item.date });
  }

  patchRec(change: Partial<RecForm>) {
    this.rec.update((r) => (r ? { ...r, ...change } : r));
  }

  saveRecord() {
    const r = this.rec();
    if (!r) return Promise.resolve();
    return this.run(async () => {
      await this.svc.record({
        orderId: r.item.orderId, deliveryId: r.item.deliveryId ?? undefined, templateCode: r.templateCode, series: r.series.trim(), number: r.number.trim(), issueDate: r.date,
      });
      try { localStorage.setItem(SERIES_KEY, r.series.trim()); } catch { /* không lưu được thì thôi */ }
      this.toast.success(`Đã ghi nhận hoá đơn ${r.templateCode}${r.series.trim()} số ${r.number.trim()} cho ${r.item.ref}.`);
      this.rec.set(null);
      await this.loadOutstanding();
    });
  }

  /** Đơn bán lẻ: khách quay lại xin hoá đơn (hoặc thôi không lấy) — để trống tất cả là không lấy hoá đơn lẻ. */
  async editBuyer(i: OutstandingItem): Promise<void> {
    const b = i.buyer ?? emptyBuyer();
    const done = await this.dialogs.form({
      title: `Người mua lấy hoá đơn của ${i.orderCode}`,
      message: 'Khách lẻ dùng chung một hồ sơ nên người mua ghi riêng trên đơn này. Để trống tất cả nếu khách không lấy hoá đơn lẻ.',
      confirmLabel: 'Lưu người mua', cancelLabel: 'Đóng', tone: 'primary',
      fields: [
        { key: 'name', label: 'Họ tên người mua', value: b.name, maxLength: 200 },
        { key: 'companyName', label: 'Tên đơn vị', value: b.companyName, maxLength: 400 },
        { key: 'taxCode', label: 'Mã số thuế', value: b.taxCode, maxLength: 20, hint: 'Đơn vị: bắt buộc mã số thuế và địa chỉ.' },
        { key: 'address', label: 'Địa chỉ', value: b.address, maxLength: 500 },
        { key: 'email', label: 'Email nhận hoá đơn', value: b.email, maxLength: 200 },
      ],
      run: (v) => {
        const form = cleanBuyer(v);
        if (blankBuyer(form)) return this.svc.setRetailBuyer(i.orderId, null);
        const why = buyerFormIssue(form);
        if (why) throw new Error(why);
        return this.svc.setRetailBuyer(i.orderId, form);
      },
    });
    if (!done) return;
    this.toast.success(blankBuyer(cleanBuyer(done)) ? `${i.orderCode}: khách không lấy hoá đơn lẻ.` : `Đã ghi người mua cho ${i.orderCode}.`);
    await this.loadOutstanding();
  }

  async loadDaily() {
    this.failure.set('');
    try {
      this.daily.set(await this.svc.daily(this.dailyDate()));
      this.batchForm.set(null);
    } catch (e) { this.failure.set(errorText(e)); }
  }

  timeOf(at: string): string {
    return new Date(at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  }

  exportDaily() {
    const d = this.daily();
    if (!d?.items.length) return Promise.resolve();
    return this.run(async () => {
      const data = await this.svc.dailyExport(d.date, d.items.map((i) => i.deliveryId));
      await downloadWorkbook(exportFileName(`Hoá đơn gộp ngày ${formatDay(d.date).replaceAll('/', '-')}`), [{
        name: 'Hoá đơn', columns: EXPORT_COLUMNS, rows: exportRows([{ orderId: '', ...data }]),
        notes: { ...EXPORT_NOTES, lines: [...EXPORT_NOTES.lines, `Hoá đơn gộp ${d.items.length} đơn bán lẻ ngày ${formatDay(d.date)}: các dòng đã cộng theo mặt hàng, đơn giá và thuế suất; tiền thuế theo thuế suất bằng tổng các đơn. Người mua: "Người mua không lấy hoá đơn".`] },
      }]);
      this.toast.success(`Đã xuất hoá đơn gộp ${d.items.length} đơn · ${formatVnd(d.total)}.`);
    });
  }

  openBatch() {
    const d = this.daily();
    if (!d?.items.length) return;
    this.batchForm.set({ date: d.date, deliveryIds: d.items.map((i) => i.deliveryId), total: d.total, templateCode: '1', series: savedSeries(), number: '', issueDate: d.date });
  }

  patchBatch(change: Partial<BatchForm>) {
    this.batchForm.update((f) => (f ? { ...f, ...change } : f));
  }

  saveBatch() {
    const f = this.batchForm();
    if (!f) return Promise.resolve();
    return this.run(async () => {
      const b = await this.svc.dailyRecord({ date: f.date, deliveryIds: f.deliveryIds, templateCode: f.templateCode, series: f.series.trim(), number: f.number.trim(), issueDate: f.issueDate });
      try { localStorage.setItem(SERIES_KEY, f.series.trim()); } catch { /* không lưu được thì thôi */ }
      this.toast.success(`Đã ghi nhận hoá đơn gộp ${b.templateCode}${b.series} số ${b.number} cho ${b.orderCount} đơn bán lẻ.`);
      await Promise.all([this.loadDaily(), this.loadOutstanding()]);
    });
  }

  async askVoidBatch(b: Pick<DailyBatch, 'id' | 'templateCode' | 'series' | 'number'>): Promise<boolean> {
    const done = await this.dialogs.form({
      title: `Gỡ ghi nhận hoá đơn gộp ${b.templateCode}${b.series} số ${b.number}?`,
      message: 'Dùng khi nhập nhầm số, hoá đơn đã huỷ trên cổng, hoặc khách đòi hoá đơn lẻ. Các đơn trong hoá đơn gộp trở lại danh sách chờ gộp.',
      confirmLabel: 'Gỡ ghi nhận', cancelLabel: 'Không gỡ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do gỡ', type: 'textarea', required: true, placeholder: 'Ví dụ: Khách đòi hoá đơn lẻ cho DH0000123', maxLength: 300 }],
      run: (v) => {
        if (v['reason'].length < 3) throw new Error('Lý do gỡ cần ít nhất 3 ký tự.');
        return this.svc.dailyVoid(b.id, v['reason']);
      },
    });
    if (!done) return false;
    this.toast.success('Đã gỡ ghi nhận hoá đơn gộp; các đơn trở lại danh sách chờ gộp.');
    await Promise.all([this.tab() === 'gop-ngay' ? this.loadDaily() : Promise.resolve(), this.loadOutstanding()]);
    return true;
  }

  async askVoid(r: RecordedInvoice): Promise<void> {
    if (r.batch) {
      if (await this.askVoidBatch({ id: r.id, templateCode: r.templateCode, series: r.series, number: r.number ?? '' })) await this.loadList();
      return;
    }
    const done = await this.dialogs.form({
      title: `Gỡ ghi nhận hoá đơn ${r.templateCode}${r.series} số ${r.number}?`,
      message: r.kind === 'REPLACE' ? 'Dùng khi nhập nhầm số. Hoá đơn bị thay thế có hiệu lực trở lại.'
        : r.kind === 'ADJUST' ? 'Dùng khi nhập nhầm số. Phiếu trả hàng hoặc giảm giá trở lại danh sách cần điều chỉnh.'
        : 'Dùng khi nhập nhầm số hoặc hoá đơn đã bị huỷ trên cổng. Đợt giao đó có thể ghi nhận lại.',
      confirmLabel: 'Gỡ ghi nhận', cancelLabel: 'Không gỡ', tone: 'danger',
      fields: [{ key: 'reason', label: 'Lý do gỡ', type: 'textarea', required: true, placeholder: 'Ví dụ: Nhập nhầm số hoá đơn', maxLength: 300 }],
      run: (v) => {
        if (v['reason'].length < 3) throw new Error('Lý do gỡ cần ít nhất 3 ký tự.');
        return this.svc.voidRecord(r.id, v['reason']);
      },
    });
    if (!done) return;
    this.toast.success('Đã gỡ ghi nhận hoá đơn.');
    await Promise.all([this.loadList(), this.loadAdjusts(), this.loadOutstanding()]);
  }
  /** File mẫu: các cột phần mềm cần để ghi nhận số hoá đơn (danh sách hoá đơn tải từ cổng thường đã có đủ). */
  async downloadSample() {
    await downloadWorkbook('Mẫu nhập số hoá đơn.xlsx', [{
      name: 'Hoá đơn',
      columns: [
        { header: 'Mã tham chiếu', width: 22, required: true }, { header: 'Ký hiệu', width: 12 },
        { header: 'Số hoá đơn', width: 14, required: true }, { header: 'Ngày hoá đơn', width: 14, required: true },
      ],
      rows: [],
      exampleRows: [['DH0000110', 'C26TAA', '0000123', '12/11/2026'], ['DH0000112#2', 'C26TAA', '0000124', '15/11/2026']],
      notes: {
        title: 'Nhập số hoá đơn từ cổng — hướng dẫn',
        lines: [
          'Dùng khi bạn đã lập và ký hoá đơn trên cổng của nhà cung cấp và muốn ghi nhận số hoá đơn về phần mềm một lượt.',
          'Mã tham chiếu: số đơn bán (DH0000110), hoặc số đơn#số đợt giao (DH0000112#2) nếu đơn giao nhiều đợt. Đây là cột "Mã tham chiếu" trong file xuất dữ liệu bán hàng; giữ nguyên khi lập hoá đơn trên cổng.',
          'Danh sách hoá đơn xuất từ cổng thường có sẵn các cột này (có thể tên khác: Số hoá đơn, Ký hiệu, Ngày lập, Diễn giải chứa mã đơn…): chọn file đó và ghép cột ở bước sau, không cần chép lại vào file mẫu.',
          'Hoá đơn không có mã tham chiếu bị bỏ qua. Dùng "Kiểm tra trước" để xem kết quả, rồi "Ghi nhận".',
        ],
      },
    }]);
  }

  async onFile(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.failure.set('');
    this.result.set(null);
    this.checked.set(false);
    try {
      const { headers, rows } = await readSheet(file);
      this.fileName.set(file.name);
      this.fileHeaders.set(headers);
      this.fileRows.set(rows);
      this.map.set(detectColumns(headers));
      if (!rows.length) this.failure.set('File không có dòng dữ liệu nào.');
    } catch (e) {
      this.failure.set(errorText(e));
    }
  }

  setMap(key: keyof ImportColumnMap, value: string) {
    this.map.update((m) => ({ ...m, [key]: value || undefined }));
    this.checked.set(false);
  }

  runImport(dryRun: boolean) {
    const rows = this.parsed().rows;
    return this.run(async () => {
      const r = await this.svc.importRecords(dryRun, this.templateCode(), this.series().trim() || undefined, rows);
      this.rowsSent.set(rows);
      this.result.set(r);
      this.checked.set(dryRun && r.summary.ok > 0);
      if (!dryRun) {
        try { if (this.series().trim()) localStorage.setItem(SERIES_KEY, this.series().trim()); } catch { /* bỏ qua */ }
        this.toast.success(`Đã ghi nhận ${r.summary.ok} hoá đơn.`);
        void this.loadOutstanding();
      }
    });
  }
}
