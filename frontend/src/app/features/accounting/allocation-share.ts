import { AllocationCriterion, AllocationOrder } from '../../core/models/costing.models';

const weightOf = (c: AllocationCriterion, o: AllocationOrder): number =>
  c === 'VAT_TU' ? o.material : c === 'NHAN_CONG' ? o.directLabor : c === 'SAN_LUONG' ? o.quantity : o.quantity * o.coefficient;

function spread(amount: number, weights: number[]): number[] {
  const total = weights.reduce((s, w) => s + w, 0);
  if (amount <= 0 || total <= 0) return weights.map(() => 0);
  const out = weights.map((w) => Math.round((amount * w) / total));
  out[weights.indexOf(Math.max(...weights))] += amount - out.reduce((s, x) => s + x, 0);
  return out;
}

/** Phần mỗi lệnh sẽ nhận, để xem trước khi ghi (khớp backend cost-allocation.rules.ts). Lương khoán gắn lệnh vào thẳng lệnh đó. */
export function previewShares(orders: AllocationOrder[], criterion: AllocationCriterion, labor: number, overhead: number): Map<string, { labor: number; overhead: number }> {
  const weights = orders.map((o) => weightOf(criterion, o));
  const own = (o: AllocationOrder) => (labor > 0 ? o.piecework : 0);
  const common = spread(labor - orders.reduce((s, o) => s + own(o), 0), weights), shared = spread(overhead, weights);
  return new Map(orders.map((o, i) => [o.id, { labor: common[i] + own(o), overhead: shared[i] }]));
}
