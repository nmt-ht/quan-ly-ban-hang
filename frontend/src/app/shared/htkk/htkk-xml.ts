import { CompanyInfo, TaxFiling } from '../../core/models/domain.models';

// Khung chung của file tờ khai XML mà HTKK / eTax đọc. Tên thẻ, thứ tự và mã tờ khai lấy từ file cấu trúc (.xsd) và danh mục
// (menu.xml) trong bộ cài HTKK 5.9.0 của Cục Thuế. HTKK đổi phiên bản mẫu thì sửa HtkkForm tương ứng.

export const HTKK_VERSION = '5.9.0';
const NAMESPACE = 'http://kekhaithue.gdt.gov.vn/TKhaiThue';

export type XmlNode = readonly [name: string, value: string | number | readonly XmlNode[], attrs?: string];

export interface HtkkForm {
  code: string; // maTKhai
  name: string;
  basis: string; // moTaBMau
  version: string; // pbanTKhaiXML
}

export interface HtkkPeriod {
  kind: 'M' | 'Q' | 'Y';
  /** 1–12 với tháng, 1–4 với quý; bỏ qua với năm. */
  n: number;
  year: number;
  /** ISO day đầu và cuối kỳ. */
  from: string;
  to: string;
}

/** Danh mục địa bàn và cơ quan thuế của HTKK (public/htkk-areas.json). */
export interface HtkkAreas {
  source: string;
  offices: [code: string, name: string][];
  /** Cơ quan thuế không theo địa bàn (doanh nghiệp lớn, thương mại điện tử). */
  national: string[];
  provinces: [code: string, name: string, officeCode: string][];
  wards: [code: string, name: string, provinceCode: string, officeCode: string][];
}

export interface HtkkTaxpayer {
  name: string;
  taxCode: string;
  address: string;
  phone: string;
  email: string;
  wardCode: string;
  wardName: string;
  provinceCode: string;
  provinceName: string;
  officeCode: string;
  officeName: string;
  signer: string;
}

export interface HtkkFile {
  xml: string;
  fileName: string;
  /** Việc kế toán cần xem lại trong HTKK trước khi nộp. */
  warnings: string[];
}

/** Lỗi khiến không lập được file, đã viết cho người dùng đọc. */
export class HtkkError extends Error {}

const TAX_CODE = /^(\d{10}(-\d{3})?|\d{12})$/;

export function taxpayerOf(c: CompanyInfo, filing: TaxFiling, areas: HtkkAreas): HtkkTaxpayer {
  const taxCode = (c.taxCode ?? '').trim();
  if (!c.name.trim() || !taxCode || !c.address?.trim()) {
    throw new HtkkError('Thiếu tên công ty, mã số thuế hoặc địa chỉ. Nhập ở Thiết lập › Thông tin doanh nghiệp trước.');
  }
  if (!TAX_CODE.test(taxCode)) throw new HtkkError(`Mã số thuế "${taxCode}" không đúng dạng HTKK nhận: 10 số, 10 số-3 số, hoặc 12 số.`);
  const ward = areas.wards.find((w) => w[0] === filing.wardCode);
  const province = ward && areas.provinces.find((p) => p[0] === ward[2]);
  if (!ward || !province) throw new HtkkError('Chọn phường/xã nơi đặt trụ sở.');
  const office = areas.offices.find((o) => o[0] === filing.officeCode);
  if (!office) throw new HtkkError('Chọn cơ quan thuế nơi nộp.');
  return {
    name: c.name, taxCode, address: c.address, phone: c.phone ?? '', email: c.email ?? '',
    wardCode: ward[0], wardName: ward[1], provinceCode: province[0], provinceName: province[1],
    officeCode: office[0], officeName: office[1], signer: filing.signer ?? '',
  };
}

/** Các cơ quan thuế chọn được cho một phường/xã: thuế cơ sở quản lý phường/xã đó, thuế tỉnh, rồi các chi cục toàn quốc. */
export function officesFor(wardCode: string, areas: HtkkAreas): [string, string][] {
  const ward = areas.wards.find((w) => w[0] === wardCode);
  if (!ward) return [];
  const province = areas.provinces.find((p) => p[0] === ward[2]);
  const codes = [ward[3], province?.[2], ...areas.national].filter((c): c is string => !!c);
  return [...new Set(codes)].map((c) => areas.offices.find((o) => o[0] === c)!).filter(Boolean);
}

// Ký tự điều khiển không được phép trong XML 1.0, kể cả khi viết dạng &#x..;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
const escape = (s: string) => s.replace(CONTROL, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Một dòng, bỏ khoảng trắng thừa (kiểu xs:token). */
const line = (s: string) => s.replace(/\s+/g, ' ').trim();

export function render([name, value, attrs]: XmlNode, depth = 0): string {
  const pad = '\t'.repeat(depth);
  const open = attrs ? `${name} ${attrs}` : name;
  if (Array.isArray(value)) {
    if (!value.length) return `${pad}<${open}/>`;
    return `${pad}<${open}>\n${(value as readonly XmlNode[]).map((n) => render(n, depth + 1)).join('\n')}\n${pad}</${name}>`;
  }
  return value === '' ? `${pad}<${open}/>` : `${pad}<${open}>${escape(String(value))}</${name}>`;
}

const vnDay = (iso: string) => iso.split('-').reverse().join('/');
const pad2 = (n: number) => String(n).padStart(2, '0');

function periodText(p: HtkkPeriod): string {
  if (p.kind === 'M') return `${pad2(p.n)}/${p.year}`;
  return p.kind === 'Q' ? `${p.n}/${p.year}` : String(p.year);
}

/**
 * @param oldHeader mẫu theo Thông tư 80 (03/TNDN) ghi phường/xã bằng một thẻ `phuongXa`; mẫu theo Thông tư 89 tách tên và mã.
 * @param today ISO day lập và ký tờ khai.
 */
export function htkkDocument(o: {
  form: HtkkForm; period: HtkkPeriod; taxpayer: HtkkTaxpayer; today: string; oldHeader: boolean; main: XmlNode[]; annexes: XmlNode[];
}): string {
  const { form, period, taxpayer: t } = o;
  const ward: XmlNode[] = o.oldHeader ? [['phuongXa', t.wardName]] : [['tenXaNNT', t.wardName], ['maXaNNT', t.wardCode]];
  const root: XmlNode = ['HSoThueDTu', [
    ['HSoKhaiThue', [
      ['TTinChung', [
        ['TTinDVu', [['maDVu', 'HTKK'], ['tenDVu', 'HTKK'], ['pbanDVu', HTKK_VERSION], ['ttinNhaCCapDVu', 'Ninh Trang ERP']]],
        ['TTinTKhaiThue', [
          ['TKhaiThue', [
            ['maTKhai', form.code], ['tenTKhai', form.name], ['moTaBMau', form.basis], ['pbanTKhaiXML', form.version],
            ['loaiTKhai', 'C'], ['soLan', 0],
            ['KyKKhaiThue', [
              ['kieuKy', period.kind], ['kyKKhai', periodText(period)], ['kyKKhaiTuNgay', vnDay(period.from)], ['kyKKhaiDenNgay', vnDay(period.to)],
              ['kyKKhaiTuThang', ''], ['kyKKhaiDenThang', ''],
            ]],
            ['maCQTNoiNop', t.officeCode], ['tenCQTNoiNop', t.officeName], ['ngayLapTKhai', o.today],
            ['GiaHan', [['maLyDoGiaHan', ''], ['lyDoGiaHan', '']]],
            ['nguoiKy', line(t.signer)], ['ngayKy', o.today], ['nganhNgheKD', ''],
          ]],
          ['NNT', [
            ['mst', t.taxCode], ['tenNNT', line(t.name)], ['dchiNNT', line(t.address)], ...ward, ['maHuyenNNT', ''], ['tenHuyenNNT', ''],
            ['maTinhNNT', t.provinceCode], ['tenTinhNNT', t.provinceName], ['dthoaiNNT', line(t.phone)], ['faxNNT', ''], ['emailNNT', line(t.email)],
          ]],
        ]],
      ]],
      ['CTieuTKhaiChinh', o.main],
      ...(o.annexes.length ? [['PLuc', o.annexes] as const] : []),
    ], 'id="ID_1"'],
  ], `xmlns="${NAMESPACE}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"`];
  return `<?xml version="1.0" encoding="UTF-8"?>\n${render(root)}\n`;
}

export function htkkFileName(form: string, period: HtkkPeriod, taxCode: string): string {
  const p = period.kind === 'Y' ? `${period.year}` : `${period.kind === 'Q' ? 'Q' : 'T'}${period.kind === 'M' ? pad2(period.n) : period.n}-${period.year}`;
  return `${taxCode}-${form}-${p}.xml`;
}

/** Trang trình duyệt lưu file XML về máy. */
export function downloadXml(file: HtkkFile): void {
  const url = URL.createObjectURL(new Blob([file.xml], { type: 'application/xml;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = file.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
