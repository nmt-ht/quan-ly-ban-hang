import { TRACK_MODE_LABEL } from '../../shared/status-labels';
import { Product } from '../../core/models/domain.models';
import { SheetSpec, downloadWorkbook } from '../../shared/excel.util';
import { splitAliases } from '../../shared/product-search';
import { ProductLookups, planProductImport, productExportSheet, productTemplateSheet } from './product-excel';

const lk: ProductLookups = { products: [], categories: [], warehouses: [], stockLevels: [] };

/** File .xlsx thật mà nút Xuất Excel tải về. */
async function fileOf(sheet: SheetSpec): Promise<File> {
  let blob: Blob | undefined;
  const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { blob = b as Blob; return 'blob:x'; });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  try { await downloadWorkbook('x.xlsx', [sheet]); } finally { create.mockRestore(); click.mockRestore(); }
  return new File([blob!], 'x.xlsx');
}

const wire: Product = {
  id: 'p', code: 'VT0000001', name: 'Dây', type: 'VAT_TU', baseUnit: 'm', minStock: 0, vatRate: 8, warrantyMonths: 0, retailPrice: 1, wholesalePrice: 1, dropshipPrice: 1,
  unitConversions: [], isSellable: true, isActive: true, aliases: ['dây a', 'dây b'], stockAccount: '152', trackMode: 'LO', barcode: '0893456789012',
};

describe('Excel hàng hoá', () => {
  // ExcelJS nặng: nạp trước để không tính vào giờ của từng bài.
  beforeAll(() => import('exceljs'), 60_000);

  it('xuất ra rồi nhập lại: giữ tên gọi khác, tài khoản kho, theo dõi lô; sửa ô nào đổi ô đó', async () => {
    const own = { ...lk, products: [wire] };
    const same = await planProductImport(await fileOf(productExportSheet([wire], own)), own);
    expect(same.issues).toEqual([]);
    expect(same.updates[0]).toMatchObject({ id: 'p', aliases: ['dây a', 'dây b'], stockAccount: '152', trackMode: 'LO', barcode: '0893456789012' });

    const sheet = productExportSheet([wire], own), col = (h: string) => sheet.columns.findIndex((c) => c.header === h);
    const row = [...(sheet.rows[0] as unknown[])];
    row[col('Tên gọi khác')] = 'dây c'; row[col('Tài khoản kho')] = 153; row[col('Mã vạch')] = 8934567890123; row[col('Theo dõi lô, serial')] = '';
    const edited = await planProductImport(await fileOf({ ...sheet, rows: [row] }), own);
    expect(edited.updates[0]).toMatchObject({ aliases: ['dây c'], stockAccount: '153', trackMode: 'LO', barcode: '8934567890123' });

    row[col('Tài khoản kho')] = 999; row[col('Theo dõi lô, serial')] = 'abc';
    const bad = await planProductImport(await fileOf({ ...sheet, rows: [row] }), own);
    expect(bad.updates).toEqual([]);
    expect(bad.issues[0].message).toContain('Tài khoản kho');
    expect(bad.issues[0].message).toContain('Theo dõi lô, serial');
  });

  it('file cũ không có ba cột mới thì giữ giá trị đang lưu', async () => {
    const own = { ...lk, products: [wire] }, sheet = productExportSheet([wire], own);
    const keep = sheet.columns.map((c, i) => [c.header, i] as const).filter(([h]) => !['Tên gọi khác', 'Tài khoản kho', 'Theo dõi lô, serial', 'Mã vạch'].includes(h)).map(([, i]) => i);
    const old = await planProductImport(await fileOf({ ...sheet, columns: keep.map((i) => sheet.columns[i]), rows: [keep.map((i) => (sheet.rows[0] as unknown[])[i])] }), own);
    expect(old.updates[0]).toMatchObject({ aliases: ['dây a', 'dây b'], stockAccount: '152', trackMode: 'LO', barcode: '0893456789012' });
  });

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
