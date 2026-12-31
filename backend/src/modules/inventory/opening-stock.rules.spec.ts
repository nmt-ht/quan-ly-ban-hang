import { openingLine } from './opening-stock.rules.js';

const P = { code: 'SP1', baseUnit: 'Cây', type: 'VAT_TU', unitConversions: [{ unitName: 'Bó', ratioToBaseUnit: 10 }] };

describe('openingLine', () => {
  it('đơn giá theo ĐVT chính, số kiểu Việt Nam', () => {
    expect(openingLine({ quantity: '1.200', unitCost: '5.000' }, P)).toEqual({ line: { quantity: 1200, unitCost: 5000 }, errors: [] });
  });

  it('ĐVT quy đổi: 3 bó giá 50.000 = 30 cây giá 5.000; tên ĐVT không phân biệt hoa thường, dấu', () => {
    expect(openingLine({ quantity: 3, unit: 'bo', unitCost: 50_000 }, P).line).toEqual({ quantity: 30, unitCost: 5000, unitName: 'Bó', unitQuantity: 3 });
    expect(openingLine({ quantity: 3, unit: 'CÂY', unitCost: 50_000 }, P).line).toEqual({ quantity: 3, unitCost: 50_000 });
  });

  it('giá trị tồn được ưu tiên hơn đơn giá đã làm tròn', () => {
    // 1.000.000 / 3 = 333.333,3333
    expect(openingLine({ quantity: 3, value: 1_000_000 }, P).line?.unitCost).toBe(333_333.3333);
    expect(openingLine({ quantity: 3, unitCost: 333_333, value: 1_000_000 }, P).line?.unitCost).toBe(333_333.3333);
    expect(openingLine({ quantity: 3, unitCost: 300_000, value: 1_000_000 }, P).errors.join()).toContain('không bằng');
  });

  it('ô số lượng trống thì bỏ qua, không báo lỗi', () => {
    expect(openingLine({ quantity: '', unitCost: null }, P)).toEqual({ line: null, errors: [] });
  });

  it.each([
    [{ quantity: 0, unitCost: 1 }, 'Số lượng'],
    [{ quantity: -2, unitCost: 1 }, 'Số lượng'],
    [{ quantity: 'nhiều', unitCost: 1 }, 'Số lượng'],
    [{ quantity: 2 }, 'thiếu Đơn giá vốn'],
    [{ quantity: 2, unitCost: 0 }, 'Đơn giá vốn'],
    [{ quantity: 2, unitCost: 'x' }, 'Đơn giá vốn'],
    [{ quantity: 2, unitCost: 1, unit: 'Thùng' }, 'không có ĐVT "Thùng"'],
  ])('%o bị từ chối', (cells, message) => {
    const r = openingLine(cells, P);
    expect(r.line).toBeNull();
    expect(r.errors.join()).toContain(message);
  });

  it('dịch vụ không có tồn', () => {
    expect(openingLine({ quantity: 1, unitCost: 1 }, { ...P, type: 'DICH_VU' }).errors.join()).toContain('dịch vụ');
  });
});
