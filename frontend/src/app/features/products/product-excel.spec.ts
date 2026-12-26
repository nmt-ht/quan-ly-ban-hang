import { TRACK_MODE_LABEL } from '../../shared/status-labels';
import { splitAliases } from '../../shared/product-search';
import { ProductLookups, productExportSheet, productTemplateSheet } from './product-excel';

const lk: ProductLookups = { products: [], categories: [], warehouses: [], stockLevels: [] };

describe('Excel hàng hoá', () => {
  it('dòng ví dụ và dòng xuất có đủ số cột', () => {
    const t = productTemplateSheet(lk);
    for (const r of t.exampleRows ?? []) expect((r as unknown[]).length).toBe(t.columns.length);
    const sheet = productExportSheet([{
      id: 'p', code: 'VT1', name: 'Dây', type: 'VAT_TU', baseUnit: 'm', minStock: 0, vatRate: 8, warrantyMonths: 0, retailPrice: 1, wholesalePrice: 1, dropshipPrice: 1,
      unitConversions: [], isSellable: true, isActive: true, aliases: ['dây a', 'dây b'], stockAccount: '152', trackMode: 'LO',
    }], lk);
    const row = sheet.rows[0] as unknown[], at = (h: string) => row[sheet.columns.findIndex((c) => c.header === h)];
    expect(row.length).toBe(sheet.columns.length);
    expect(at('Tên gọi khác')).toBe('dây a; dây b');
    expect(at('Tài khoản kho')).toBe('152');
    expect(at('Theo dõi lô, serial')).toBe(TRACK_MODE_LABEL.LO);
  });

  it('tách tên gọi khác', () => expect(splitAliases(' a; B ;; b;')).toEqual(['a', 'b']));
});
