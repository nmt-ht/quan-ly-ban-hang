/** Công đoạn sản xuất. Đơn giá và tiền khoán chỉ có khi người xem được phép (showsPay); API bỏ các giá trị null. */
export interface RoutingStep { name: string; team?: string; days: number; minutes?: number; unitPrice?: number }
export interface ProductRouting { productId: string; steps: RoutingStep[] }

/** Một dòng đang sửa trên bảng công đoạn; `id` có khi là công đoạn đã có của lệnh. */
export interface StepDraft { id?: string; name: string; team: string; days: number | null; minutes: number | null; unitPrice: number | null }

export interface StepEntryView { id: string; date: string; quantity: number; scrap: number; employeeName?: string; note?: string; createdBy: string; amount?: number }
export interface OrderStepView extends RoutingStep {
  id: string; done: number; scrap: number;
  /** Số đang nằm chờ công đoạn này làm. */
  waiting: number;
  dueDate?: string; entries: StepEntryView[];
}
export interface OrderStepsView { orderId: string; showsPay: boolean; steps: OrderStepView[] }

export interface StepEntryInput { date: string; quantity: number; scrap: number; employeeId?: string; note?: string }

export interface BoardRow {
  orderId: string; orderCode: string; startDate?: string; productCode: string; productName: string; unit: string; customerName: string; neededByDate?: string; orderQuantity: number;
  position: number; stepCount: number; stepId: string; name: string; team?: string; done: number; scrap: number; waiting: number; dueDate?: string; late: boolean;
}
export interface BoardView { rows: BoardRow[]; withoutSteps: { id: string; code: string; productName: string }[] }

export interface OutputRow { employeeCode: string; employeeName: string; stepName: string; team?: string; quantity: number; scrap: number; amount?: number }
export interface OutputView { from: string; to: string; showsPay: boolean; rows: OutputRow[] }
export interface Worker { id: string; code: string; name: string }
