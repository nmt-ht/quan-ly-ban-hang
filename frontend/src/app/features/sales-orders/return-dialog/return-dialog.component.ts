import { Component, ElementRef, computed, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DataStore } from '../../../core/services/data-store.service';
import { SalesOrder } from '../../../core/models/domain.models';
import { NavIconComponent } from '../../../layout/nav-icon/nav-icon.component';
import { isoDay } from '../../../shared/period';
import { formatVnd } from '../../../shared/format.util';
import { round4 } from '../../purchase-orders/purchase-order.rules';
import { defaultWarehouse, movesStock, orderTotals } from '../sales-order.rules';
import { SalesOrderService } from '../sales-order.service';
import { errorText } from '../../../core/api/api.service';
import { FrozenColsDirective } from '../../../shared/frozen-cols.directive';
import { PickableWarehousesPipe } from '../../../shared/pickable-warehouses.pipe';
import { DateInputDirective } from '../../../shared/date-input/date-input.directive';

interface ReturnRow {
  lineId: string;
  productCode: string;
  productName: string;
  unit: string;
  received: number;
  returned: number;
  /** Còn trả được = đã nhận − đã trả (phiếu chưa huỷ). */
  left: number;
  quantity: number | null;
  stocked: boolean; // false = dịch vụ: không nhập kho, chỉ giảm công nợ
  /** Kho the line's goods left from — the default kho nhập lại. */
  warehouseId: string;
  valuePerUnit: number; // giá trị 1 ĐVT (sau chiết khấu và giảm giá, gồm thuế) — the server fixes the exact amount
}

/** Common reasons, offered as suggestions — any text is accepted. */
const REASONS = ['Hàng lỗi, hư hỏng', 'Giao nhầm mẫu / kích thước', 'Khách đổi ý', 'Thừa so với nhu cầu'];

// "Nhận hàng trả lại" (Pha 1.5): khách trả lại một phần hàng đã nhận. Hàng nhập lại một kho (phiếu "Nhập trả về"),
// giá trị trả giảm công nợ phải thu và doanh thu vào ngày trả (see SalesOrderService.createReturn).
@Component({
  selector: 'app-return-dialog',
  standalone: true,
  imports: [DateInputDirective, PickableWarehousesPipe, FrozenColsDirective, FormsModule, NavIconComponent],
  templateUrl: './return-dialog.component.html',
  styleUrl: '../../purchase-orders/receive-goods-dialog/receive-goods-dialog.component.scss',
})
export class ReturnDialogComponent {
  readonly order = input.required<SalesOrder>();
  readonly returned = output<string>();
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  readonly reasons = REASONS;
  readonly rows = signal<ReturnRow[]>([]);
  readonly date = signal(isoDay(new Date()));
  readonly warehouseId = signal('');
  readonly reason = signal('');
  readonly note = signal('');
  readonly error = signal('');
  readonly busy = signal(false);
  readonly attempted = signal(false);
  readonly money = formatVnd;
  readonly today = isoDay(new Date());

  constructor(
    readonly data: DataStore,
    private readonly orders: SalesOrderService,
  ) {}

  open(): void {
    const o = this.order();
    const products = new Map(this.data.products().map((p) => [p.id, p]));
    const calc = orderTotals(o.lines, o.discountAmount).lines;
    const back = new Map<string, number>();
    for (const r of o.returns ?? []) if (!r.isCancelled) for (const l of r.lines) back.set(l.orderLineId, round4((back.get(l.orderLineId) ?? 0) + l.quantity));
    // Dòng đã giảm giá: giá trị còn lại của hàng khách đang giữ (đã nhận − giảm giá − đã trả), như máy chủ tính.
    const paidBack = (id: string) => (o.returns ?? []).filter((r) => !r.isCancelled).flatMap((r) => r.lines).filter((l) => l.orderLineId === id).reduce((s, l) => s + l.amount, 0);
    const cut = (id: string) => (o.allowances ?? []).filter((a) => !a.isCancelled).flatMap((a) => a.lines).filter((l) => l.orderLineId === id).reduce((s, l) => s + l.taxable + l.vat, 0);
    const rows = o.lines
      .map((l, i): ReturnRow => {
        const p = products.get(l.productId);
        const received = l.receivedQuantity ?? 0;
        const returned = back.get(l.id ?? '') ?? 0;
        const left = round4(received - returned);
        const perUnit = l.quantity > 0 ? calc[i].total / l.quantity : 0;
        const allowed = cut(l.id ?? '');
        const valuePerUnit = allowed > 0 && left > 0 ? Math.max(0, perUnit * received - allowed - paidBack(l.id ?? '')) / left : perUnit;
        return {
          lineId: l.id ?? '', productCode: p?.code ?? l.productId, productName: p?.name ?? '—', unit: l.unit || p?.baseUnit || '',
          received, returned, left, quantity: null, stocked: movesStock(p),
          valuePerUnit, warehouseId: l.warehouseId || defaultWarehouse(p) || '',
        };
      })
      .filter((r) => r.left > 0);
    this.rows.set(rows);
    this.warehouseTouched = false;
    this.followReturnedLine();
    this.date.set(this.today);
    this.reason.set('');
    this.note.set('');
    this.error.set('');
    this.attempted.set(false);
    this.dialog().nativeElement.showModal();
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  patch(i: number, change: Partial<ReturnRow>): void {
    this.rows.update((rs) => rs.map((r, j) => (j === i ? { ...r, ...change } : r)));
    this.followReturnedLine();
  }

  returnAll(): void {
    this.rows.update((rs) => rs.map((r) => ({ ...r, quantity: r.left })));
    this.followReturnedLine();
  }

  /** Kho chosen by hand stays; until then it follows the goods actually returned. */
  private warehouseTouched = false;

  pickWarehouse(id: string): void {
    this.warehouseTouched = true;
    this.warehouseId.set(id);
  }

  /**
   * Back into the kho the returned goods left from: the first stocked line with a số lượng trả (before any is typed,
   * the first stocked line that can still be returned), if that kho is still in use.
   */
  private followReturnedLine(): void {
    if (this.warehouseTouched) return;
    const stocked = this.rows().filter((r) => r.stocked);
    const line = stocked.find((r) => (r.quantity ?? 0) > 0) ?? stocked[0];
    const wh = line?.warehouseId ?? '';
    this.warehouseId.set(this.data.warehouses().some((w) => w.id === wh && w.isActive !== false) ? wh : '');
  }

  rowError(r: ReturnRow): string {
    const q = r.quantity ?? 0;
    if (q < 0) return 'Không được âm';
    if (round4(q) > r.left) return `Tối đa ${r.left.toLocaleString('vi-VN')}`;
    return '';
  }

  lineValue(r: ReturnRow): number {
    return Math.round((r.quantity ?? 0) * r.valuePerUnit);
  }

  readonly returning = computed(() => this.rows().filter((r) => (r.quantity ?? 0) > 0));
  readonly needsWarehouse = computed(() => this.returning().some((r) => r.stocked));
  readonly value = computed(() => this.returning().reduce((s, r) => s + this.lineValue(r), 0));
  readonly issues = computed(() => {
    const out: string[] = [];
    if (!this.date()) out.push('Chọn ngày trả');
    else if (this.date() > this.today) out.push('Ngày trả không được sau hôm nay');
    if (!this.reason().trim()) out.push('Nhập lý do trả hàng');
    this.rows().forEach((r) => {
      const e = this.rowError(r);
      if (e) out.push(`${r.productCode}: ${e}`);
    });
    if (!this.returning().length) out.push('Nhập số lượng trả cho ít nhất một dòng');
    if (this.needsWarehouse() && !this.warehouseId()) out.push('Chọn kho nhập lại hàng trả');
    return out;
  });

  async confirm(): Promise<void> {
    this.attempted.set(true);
    if (this.issues().length || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    let r;
    try {
      r = await this.orders.createReturn(this.order().id, {
        date: this.date(),
        // A return of dịch vụ only moves no stock; the server still wants a kho — any kho in use.
        warehouseId: this.warehouseId() || (this.data.warehouses().find((w) => w.isActive !== false)?.id ?? ''),
        reason: this.reason().trim(),
        note: this.note().trim() || undefined,
        lines: this.returning().map((x) => ({ orderLineId: x.lineId, quantity: x.quantity ?? 0 })),
      });
    } catch (e) {
      this.error.set(errorText(e));
      return;
    } finally {
      this.busy.set(false);
    }
    this.close();
    const pnk = r.voucherCode ? `, nhập lại kho bằng ${r.voucherCode}` : '';
    this.returned.emit(`Đã lập phiếu trả hàng ${r.code}${pnk} — công nợ phải thu giảm ${formatVnd(r.amount)}.`);
  }
}
