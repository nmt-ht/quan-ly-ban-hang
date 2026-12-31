import { Injectable, inject } from '@angular/core';
import { ApiService } from '../../core/api/api.service';
import { BoardView, OrderStepsView, OutputView, ProductRouting, StepDraft, StepEntryInput, Worker } from '../../core/models/production-step.models';
import { ToastService } from '../../core/services/toast.service';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { isoDay } from '../../shared/period';
import { parseCount, stepsPayload } from './production-step.rules';

/** Công đoạn sản xuất qua API, và hộp thoại ghi sản lượng dùng chung cho lệnh sản xuất và bảng việc của xưởng. */
@Injectable({ providedIn: 'root' })
export class ProductionStepService {
  private readonly api = inject(ApiService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  routings() { return this.api.get<ProductRouting[]>('/production-routings'); }
  saveRouting(productId: string, steps: StepDraft[]) { return this.api.put<ProductRouting[]>(`/production-routings/${productId}`, { steps: stepsPayload(steps) }); }
  ofOrder(orderId: string) { return this.api.get<OrderStepsView>(`/production-orders/${orderId}/steps`); }
  saveOrderSteps(orderId: string, steps: StepDraft[]) { return this.api.put<OrderStepsView>(`/production-orders/${orderId}/steps`, { steps: stepsPayload(steps) }); }
  addEntry(stepId: string, dto: StepEntryInput) { return this.api.post<OrderStepsView>(`/production-steps/${stepId}/entries`, dto); }
  removeEntry(id: string) { return this.api.delete<OrderStepsView>(`/production-step-entries/${id}`); }
  board() { return this.api.get<BoardView>('/production-board'); }
  output(from: string, to: string) { return this.api.get<OutputView>(`/production-output?from=${from}&to=${to}`); }

  /** Hộp thoại ghi sản lượng một công đoạn; trả về các công đoạn sau khi ghi, null khi bỏ qua. */
  async record(step: { id: string; name: string; waiting: number }, order: { code: string; unit: string; startDate?: string | null }): Promise<OrderStepsView | null> {
    const workers = await this.api.get<Worker[]>('/production-workers');
    const today = isoDay(new Date());
    let result: OrderStepsView | null = null;
    await this.dialogs.form({
      title: `Ghi sản lượng ${step.name}`, message: `${order.code}: đang chờ làm ${step.waiting.toLocaleString('vi-VN')} ${order.unit}.`, confirmLabel: 'Ghi sản lượng', cancelLabel: 'Để sau', tone: 'primary',
      fields: [
        { key: 'quantity', label: `Số đạt (${order.unit})`, type: 'number', required: true, value: String(step.waiting) },
        { key: 'scrap', label: `Số hỏng (${order.unit})`, type: 'number', value: '', placeholder: '0', hint: 'Phần hỏng quay lại công đoạn đầu để làm bù.' },
        { key: 'employeeId', label: 'Người làm', type: 'select', value: '', options: [{ value: '', label: 'Không ghi người làm' }, ...workers.map((w) => ({ value: w.id, label: `${w.code} ${w.name}` }))], hint: 'Người hưởng lương khoán thì tiền khoán tự vào bảng lương của tháng.' },
        { key: 'date', label: 'Ngày làm', type: 'date', required: true, value: today, min: order.startDate ?? undefined, max: today },
        { key: 'note', label: 'Ghi chú', type: 'text', maxLength: 300 },
      ],
      run: async (v) => {
        result = await this.addEntry(step.id, { date: v['date'], quantity: parseCount(v['quantity']), scrap: parseCount(v['scrap']), employeeId: v['employeeId'] || undefined, note: v['note'] || undefined });
      },
    });
    if (result) this.toast.success(`Đã ghi sản lượng ${step.name} của ${order.code}.`);
    return result;
  }
}
