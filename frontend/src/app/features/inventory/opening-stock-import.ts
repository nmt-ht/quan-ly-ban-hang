import { Product, Warehouse } from '../../core/models/domain.models';
import { ExcelImportConfig } from '../../shared/import/excel-import-dialog.component';

const MONEY = '#,##0';
const QTY = '#,##0.####';

/** Ngày gợi ý: hôm trước ngày bắt đầu ghi sổ để tồn nằm ở cột đầu kỳ; chưa bật sổ kế toán thì hôm nay. */
export function openingDay(ledgerStartDate: string | null | undefined, today: string): string {
  if (!ledgerStartDate) return today;
  const day = new Date(Date.parse(ledgerStartDate.slice(0, 10)) - 86_400_000).toISOString().slice(0, 10);
  return day < today ? day : today;
}

/** Nhập tồn kho đầu kỳ (POST /warehouse-vouchers/opening/import). */
export function openingStockConfig(data: { products: () => Product[]; warehouses: () => Warehouse[] }): ExcelImportConfig {
  const active = () => data.warehouses().filter((w) => w.isActive);
  return {
    title: 'Nhập tồn kho đầu kỳ từ Excel',
    noun: 'mặt hàng tồn đầu kỳ',
    sheetName: 'Tồn đầu kỳ',
    endpoint: '/warehouse-vouchers/opening/import',
    columns: [
      { key: 'code', header: 'Mã hàng', width: 14, required: true },
      { key: 'name', header: 'Tên hàng', width: 36 },
      { key: 'warehouse', header: 'Kho', width: 22, required: true },
      { key: 'unit', header: 'ĐVT', width: 10 },
      { key: 'quantity', header: 'Số lượng', width: 13, numFmt: QTY, required: true },
      { key: 'unitCost', header: 'Đơn giá vốn', width: 15, numFmt: MONEY },
      { key: 'value', header: 'Giá trị tồn', width: 17, numFmt: MONEY },
    ],
    notes: [
      'Mỗi dòng là một mặt hàng ở một kho. Mặt hàng nằm ở hai kho thì ghi hai dòng.',
      'Hàng hoá phải có trong danh mục trước. "Tên hàng" chỉ để dễ đọc, hệ thống tìm theo "Mã hàng".',
      `Kho (ghi đúng tên): ${active().map((w) => w.name).join(' · ')}.`,
      'ĐVT: để trống = ĐVT chính. Ghi ĐVT quy đổi thì số lượng và đơn giá tính theo ĐVT đó.',
      'Ghi "Đơn giá vốn" hoặc "Giá trị tồn", một trong hai là đủ. Ghi cả hai thì giá vốn lấy từ "Giá trị tồn".',
      'Số lượng để trống thì bỏ qua dòng đó.',
      'Mỗi kho được lập một phiếu nhập kho, lý do "Tồn kho đầu kỳ". Nhập sai thì huỷ phiếu đó rồi nhập lại; mặt hàng đã nhập tồn đầu kỳ ở một kho không nhập lần hai được.',
      'Phiếu không ghi sổ cái. Số dư TK 152, 153, 155, 156 nhập ở Kế toán › Số dư đầu kỳ, bằng giá trị hiện dưới bảng xem trước.',
      'Hàng theo dõi lô, hạn dùng, serial: ghi lô sau ở Kho › Lô, hạn dùng, serial.',
    ],
    sampleRows: [
      ['VT0000001', 'Ví dụ: ghi theo đơn giá', active()[0]?.name ?? '', '', 120, 45000, ''],
      ['VT0000002', 'Ví dụ: ghi theo giá trị', active()[0]?.name ?? '', '', 7, '', 1000000],
    ],
    // Mọi mặt hàng có tồn kho, đủ kho mặc định, để chỉ còn điền số.
    currentRows: () => {
      const name = new Map(active().map((w) => [w.id, w.name]));
      return data.products().filter((p) => p.type !== 'DICH_VU' && p.isActive).sort((a, b) => a.code.localeCompare(b.code))
        .map((p) => [p.code, p.name, name.get(p.defaultWarehouseId ?? '') ?? active()[0]?.name ?? '', p.baseUnit, '', '', '']);
    },
  };
}
