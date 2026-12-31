import { PriceList, Product, Warehouse } from '../../core/models/domain.models';
import { priceListImportConfig } from '../pricing/price-list-import';
import { openingDay, openingStockConfig } from './opening-stock-import';

const product = (code: string, over: Partial<Product> = {}) =>
  ({ id: code, code, name: `Hàng ${code}`, type: 'VAT_TU', baseUnit: 'Cây', isActive: true, isSellable: true, retailPrice: 1000, unitConversions: [], ...over }) as unknown as Product;
const W = [{ id: 'w1', name: 'Kho A', isActive: false }, { id: 'w2', name: 'Kho B', isActive: true }] as Warehouse[];

describe('nhập tồn kho đầu kỳ', () => {
  it('ngày gợi ý là hôm trước ngày bắt đầu ghi sổ, không vượt hôm nay', () => {
    expect(openingDay('2026-01-01', '2026-12-31')).toBe('2025-12-31');
    expect(openingDay('2026-03-01T00:00:00.000Z', '2026-12-31')).toBe('2026-02-28');
    expect(openingDay('2027-01-01', '2026-12-20')).toBe('2026-12-20');
    expect(openingDay(null, '2026-12-31')).toBe('2026-12-31');
  });

  it('danh sách để điền: bỏ dịch vụ, hàng ngừng dùng; kho ngừng dùng không được chọn sẵn', () => {
    const products = [product('B', { defaultWarehouseId: 'w1' }), product('A', { defaultWarehouseId: 'w2' }), product('C', { type: 'DICH_VU' }), product('D', { isActive: false })];
    const c = openingStockConfig({ products: () => products, warehouses: () => W });
    expect(c.currentRows!()).toEqual([['A', 'Hàng A', 'Kho B', 'Cây', '', '', ''], ['B', 'Hàng B', 'Kho B', 'Cây', '', '', '']]);
    for (const r of [...c.currentRows!(), ...c.sampleRows!]) expect(r).toHaveLength(c.columns.length);
  });
});

describe('nhập giá vào chính sách giá', () => {
  it('danh sách để điền: giá đã có theo từng ĐVT, hàng chưa có giá để trống', () => {
    const list = { id: 'l', name: 'Đại lý', items: [{ productId: 'A', unitName: '', price: 900 }, { productId: 'A', unitName: 'Bó', price: 8500 }] } as PriceList;
    const a = product('A', { isActive: false, unitConversions: [{ unitName: 'Bó', ratioToBaseUnit: 10, price: 0 }] as Product['unitConversions'] });
    const c = priceListImportConfig(list, [product('B'), a, product('C', { isSellable: false })]);
    expect(c.currentRows!()).toEqual([['A', 'Hàng A', 'Cây', 1000, 900], ['A', 'Hàng A', 'Bó', 10000, 8500], ['B', 'Hàng B', 'Cây', 1000, '']]);
    expect(c.sampleRows![0]).toHaveLength(c.columns.length);
  });
});
