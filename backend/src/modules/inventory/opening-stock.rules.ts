// Quy tắc đọc một dòng tồn kho đầu kỳ từ Excel: quy về ĐVT chính, suy đơn giá từ giá trị tồn khi có.
import { Cell, cellNumber, cellText, fold } from '../../common/import.js';

export interface OpeningProduct { code: string; baseUnit: string; type: string; unitConversions: { unitName: string; ratioToBaseUnit: number }[] }
export interface OpeningLine {
  quantity: number; // ĐVT chính
  unitCost: number; // mỗi ĐVT chính
  /** Chỉ có khi file ghi theo ĐVT quy đổi. */
  unitName?: string;
  unitQuantity?: number;
}

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** null = ô số lượng trống: chưa có tồn, bỏ qua dòng. */
export function openingLine(cells: Record<string, Cell>, p: OpeningProduct): { line: OpeningLine | null; errors: string[] } {
  const quantity = cellNumber(cells.quantity), price = cellNumber(cells.unitCost), value = cellNumber(cells.value);
  if (quantity === null) return { line: null, errors: [] };
  const errors: string[] = [];
  if (p.type === 'DICH_VU') errors.push(`${p.code} là dịch vụ, không có tồn kho`);

  const unit = cellText(cells.unit);
  const conversion = unit && fold(unit) !== fold(p.baseUnit) ? p.unitConversions.find((u) => fold(u.unitName) === fold(unit)) : undefined;
  if (unit && fold(unit) !== fold(p.baseUnit) && !conversion) errors.push(`${p.code} không có ĐVT "${unit}"`);
  const ratio = conversion?.ratioToBaseUnit ?? 1;

  if (!(quantity > 0)) errors.push('Số lượng phải lớn hơn 0');
  if (price === null && value === null) errors.push('thiếu Đơn giá vốn hoặc Giá trị tồn');
  if (price !== null && !(price > 0)) errors.push('Đơn giá vốn phải lớn hơn 0');
  if (value !== null && !(value > 0)) errors.push('Giá trị tồn phải lớn hơn 0');
  // Đơn giá ghi trong file thường đã làm tròn đến đồng, nên mỗi đơn vị được lệch nửa đồng.
  if (!errors.length && price !== null && value !== null && Math.abs(quantity * price - value) > quantity * 0.5 + 1) {
    errors.push('Giá trị tồn không bằng số lượng × đơn giá vốn');
  }
  if (errors.length) return { line: null, errors };

  const base = round4(quantity * ratio);
  if (!(base > 0)) return { line: null, errors: ['Số lượng quá nhỏ'] };
  const unitCost = round4((value ?? quantity * price!) / base);
  if (!(unitCost > 0)) return { line: null, errors: ['Đơn giá vốn quá nhỏ'] };
  return { line: { quantity: base, unitCost, ...(conversion ? { unitName: conversion.unitName, unitQuantity: quantity } : {}) }, errors: [] };
}
