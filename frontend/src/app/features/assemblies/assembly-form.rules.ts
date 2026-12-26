import { AssemblyInput, AssemblyKind } from '../../core/models/assembly.models';

export interface PartRow { productId: string; quantity: number | null; percent: number | null }
export interface AssemblyDraft { kind: AssemblyKind; date: string; productId: string; quantity: number | null; fromWarehouseId: string; toWarehouseId: string; note: string; lines: PartRow[] }

export const blankPart = (): PartRow => ({ productId: '', quantity: null, percent: null });
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** Bộ phận theo định mức của hàng, nhân với số lượng lắp hoặc tháo. */
export const partsOfBom = (bom: { finishedProductId: string; componentId: string; quantityPerUnit: number }[], productId: string, quantity: number): PartRow[] =>
  bom.filter((b) => b.finishedProductId === productId).map((b) => ({ productId: b.componentId, quantity: round4(b.quantityPerUnit * quantity), percent: null }));

export const percentTotal = (lines: PartRow[]) => round4(lines.reduce((s, l) => s + (l.percent ?? 0), 0));

/** Điều còn thiếu trên phiếu, câu đầu tiên; rỗng = lưu được. */
export function assemblyIssue(d: AssemblyDraft, today: string): string {
  const parts = d.lines.filter((l) => l.productId);
  if (!d.date) return 'Chọn ngày.';
  if (d.date > today) return 'Ngày không được sau hôm nay.';
  if (!d.productId) return d.kind === 'LAP_RAP' ? 'Chọn hàng lắp xong.' : 'Chọn hàng cần tháo.';
  if (!((d.quantity ?? 0) > 0)) return d.kind === 'LAP_RAP' ? 'Nhập số lượng lắp.' : 'Nhập số lượng tháo.';
  if (!d.fromWarehouseId || !d.toWarehouseId) return 'Chọn kho xuất và kho nhập.';
  if (!parts.length) return 'Thêm ít nhất một bộ phận.';
  if (parts.some((l) => !((l.quantity ?? 0) > 0))) return 'Nhập số lượng của từng bộ phận.';
  if (parts.some((l) => l.productId === d.productId)) return 'Hàng được lắp hoặc tháo không thể là bộ phận của chính nó.';
  if (new Set(parts.map((l) => l.productId)).size !== parts.length) return 'Một bộ phận có hai dòng, gộp lại một dòng.';
  if (d.kind === 'THAO_DO' && parts.some((l) => l.percent !== null)) {
    if (parts.some((l) => l.percent === null)) return 'Nhập tỷ lệ giá trị cho mọi bộ phận, hoặc để trống hết.';
    if (percentTotal(parts) !== 100) return `Tỷ lệ giá trị cộng lại là ${percentTotal(parts).toLocaleString('vi-VN')}%, phải đủ 100%.`;
  }
  return '';
}

export const assemblyInput = (d: AssemblyDraft): AssemblyInput => ({
  kind: d.kind, date: d.date, productId: d.productId, quantity: d.quantity!, fromWarehouseId: d.fromWarehouseId, toWarehouseId: d.toWarehouseId, note: d.note.trim() || undefined,
  lines: d.lines.filter((l) => l.productId).map((l) => ({ productId: l.productId, quantity: l.quantity!, ...(d.kind === 'THAO_DO' && l.percent !== null ? { percent: l.percent } : {}) })),
});
