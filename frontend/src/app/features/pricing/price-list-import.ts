import { PriceList, Product } from '../../core/models/domain.models';
import { ExcelImportConfig } from '../../shared/import/excel-import-dialog.component';

const MONEY = '#,##0';

/** Nhập giá vào một chính sách giá (POST /price-lists/:id/import). */
export function priceListImportConfig(list: PriceList, products: Product[]): ExcelImportConfig {
  return {
    title: `Nhập giá vào "${list.name}"`,
    noun: 'giá',
    sheetName: 'Giá',
    endpoint: `/price-lists/${list.id}/import`,
    columns: [
      { key: 'code', header: 'Mã hàng', width: 14, required: true },
      { key: 'name', header: 'Tên hàng', width: 36 },
      { key: 'unit', header: 'ĐVT', width: 10 },
      { key: 'retail', header: 'Giá lẻ', width: 14, numFmt: MONEY },
      { key: 'price', header: 'Giá trong bảng', width: 16, numFmt: MONEY, required: true },
    ],
    notes: [
      'Mỗi dòng là giá của một mặt hàng ở một ĐVT. "Tên hàng" và "Giá lẻ" chỉ để tham khảo, hệ thống không đọc.',
      'ĐVT để trống = ĐVT chính. Chỉ đặt giá ở ĐVT chính thì ĐVT quy đổi tự tính = giá × tỷ lệ.',
      'Mặt hàng đã có trong bảng thì đổi giá, chưa có thì thêm. Mặt hàng không có trong file giữ nguyên.',
      'Giá để trống thì bỏ qua dòng đó. Muốn bỏ một mặt hàng khỏi bảng thì sửa trên màn hình.',
      'Đơn hàng và báo giá đã lưu giữ nguyên giá cũ.',
    ],
    sampleRows: [['VT0000001', 'Ví dụ: Nẹp nhôm', '', 50000, 45000]],
    // Mọi mặt hàng đang bán: đã có giá thì điền sẵn (kể cả giá theo ĐVT quy đổi), chưa có thì để trống.
    currentRows: () => {
      const priced = new Set(list.items.map((x) => x.productId));
      return products.filter((p) => priced.has(p.id) || (p.isActive && p.isSellable)).sort((a, b) => a.code.localeCompare(b.code)).flatMap((p) => {
        const own = list.items.filter((x) => x.productId === p.id);
        return (own.length ? own : [{ unitName: '', price: '' as const }]).map((x) => {
          const uc = p.unitConversions.find((u) => u.unitName === x.unitName);
          return [p.code, p.name, x.unitName || p.baseUnit, uc ? uc.price || Math.round(p.retailPrice * uc.ratioToBaseUnit) : p.retailPrice, x.price];
        });
      });
    },
  };
}
