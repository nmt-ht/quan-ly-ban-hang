import { searchProducts, searchText, typos } from './product-search';

const P = [
  { code: 'VT0000001', name: 'Khung nhôm 20 × 30 vàng', crossRefCode: '0625', aliases: ['khuôn tranh vàng'] },
  { code: 'VT0000002', name: 'Khung nhôm 20*40 bạc' },
  { code: 'VT0000003', name: 'Đinh tán inox 2,4m', aliases: ['rive'] },
  { code: 'SP0000001', name: 'Kính cường lực 5mm' },
  { code: 'VT0000010', name: 'Keo dán kính' },
];
const codes = (q: string) => searchProducts(P, q).map((p) => p.code);

describe('tìm hàng hoá', () => {
  it('chuẩn hoá chữ và kích thước', () => {
    expect(searchText('Khung nhôm 20 × 30')).toBe('khung nhom 20x30');
    expect(searchText(' ĐINH (2,4m) ')).toBe('dinh 2.4m');
  });

  it('không dấu, đảo thứ tự từ, gõ liền', () => {
    expect(codes('khung vang')).toEqual(['VT0000001']);
    expect(codes('vàng khung nhôm')).toEqual(['VT0000001']);
    expect(codes('khungnhom')).toEqual(['VT0000001', 'VT0000002']);
    expect(codes('20x30')).toEqual(['VT0000001']);
    expect(codes('dinh 2.4m')).toEqual(['VT0000003']);
  });

  it('tìm theo tên gọi khác và mã đối chiếu', () => {
    expect(codes('rive')).toEqual(['VT0000003']);
    expect(codes('khuon tranh')).toEqual(['VT0000001']);
    expect(codes('0625')).toEqual(['VT0000001']);
  });

  it('gõ sai vẫn ra, nhưng số phải đúng', () => {
    expect(codes('khugn nhom')).toEqual(['VT0000001', 'VT0000002']);
    expect(codes('kinh cuong luc')).toEqual(['SP0000001']);
    expect(codes('kinhs cuogn')).toEqual(['SP0000001']);
    expect(codes('khugn 20x50')).toEqual([]);
    expect(codes('xyz')).toEqual([]);
  });

  it('khớp hẳn thì không lẫn kết quả gần đúng; đúng mã đứng đầu', () => {
    expect(codes('kinh')).toEqual(['SP0000001', 'VT0000010']);
    expect(codes('vt0000001')).toEqual(['VT0000001']);
    expect(codes('')).toHaveLength(5);
    expect(codes('***')).toEqual([]);
  });

  it('đếm lỗi gõ', () => {
    expect(typos('khugn', 'khung', 2)).toBe(1);
    expect(typos('nhm', 'nhom', 1)).toBe(1);
    expect(typos('abc', 'xyzt', 1)).toBe(2);
  });
});
