// Phân bổ chi phí sản xuất chung cho các lệnh — phần tính thuần (cost-allocation.rules.spec.ts).
import type { AllocationCriterion } from '@prisma/client';

export interface AllocationOrder {
  id: string;
  /** Vật tư đã xuất, nhân công trực tiếp đã ghi cho lệnh, số lượng và hệ số của thành phẩm. */
  material: number; directLabor: number; quantity: number; coefficient: number;
}

export const weightOf = (c: AllocationCriterion, o: AllocationOrder): number =>
  c === 'VAT_TU' ? o.material : c === 'NHAN_CONG' ? o.directLabor : c === 'SAN_LUONG' ? o.quantity : o.quantity * o.coefficient;

/** Chia `amount` theo trọng số, làm tròn đồng; phần lẻ dồn vào lệnh có trọng số lớn nhất nên tổng luôn đúng. */
export function spread(amount: number, weights: number[]): number[] {
  const total = weights.reduce((s, w) => s + w, 0);
  if (amount <= 0 || total <= 0) return weights.map(() => 0);
  const out = weights.map((w) => Math.round((amount * w) / total));
  out[weights.indexOf(Math.max(...weights))] += amount - out.reduce((s, x) => s + x, 0);
  return out;
}
