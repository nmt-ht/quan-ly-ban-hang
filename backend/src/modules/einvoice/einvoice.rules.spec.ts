import { describe, expect, it } from 'vitest';
import { invoiceData } from '../sales/invoice.rules.js';
import {
  INVOICE_NUMBER, batchRef, buyerIssue, buyerLabel, mergeInvoices, buyerOf, canMove, retailBuyerIssue, storedBuyer, invoiceRef, isLive, numberKey, parseInvoiceRef, partnerKey, seriesIssue, toProviderInvoice, vatCode,
} from './einvoice.rules.js';

describe('hoá đơn điện tử: quy tắc', () => {
  it('ký hiệu: đúng dạng, đúng năm của ngày lập', () => {
    expect(seriesIssue('C26TAA', '2026-11-11')).toBeNull();
    expect(seriesIssue('K26TNT', '2026-01-02')).toBeNull();
    expect(seriesIssue('C25TAA', '2026-01-02')).toContain('năm 2026');
    expect(seriesIssue('C26XAA', '2026-01-02')).toContain('không đúng dạng');
    expect(seriesIssue('c26taa', '2026-01-02')).toContain('không đúng dạng');
    expect(seriesIssue(null, '2026-01-02')).toContain('Chưa đặt');
  });

  it('người mua: tổ chức cần MST và địa chỉ; cá nhân không cần; định dạng MST / CCCD', () => {
    const org = buyerOf({ name: 'Anh Nam', companyName: 'Cty A', companyTaxCode: ' 0101234567 ', address: 'Hà Nội' });
    expect(org.taxCode).toBe('0101234567');
    expect(buyerIssue(org)).toBeNull();
    expect(buyerIssue({ ...org, taxCode: '' })).toContain('cần mã số thuế');
    expect(buyerIssue({ ...org, address: '' })).toContain('địa chỉ');
    expect(buyerIssue({ ...org, taxCode: '0101234567-001' })).toBeNull();
    expect(buyerIssue({ ...org, taxCode: '12345' })).toContain('không hợp lệ');
    const person = buyerOf({ name: 'Chị Lan', personalTaxCode: '', idNumber: '001203004005' });
    expect(buyerIssue(person)).toBeNull();
    expect(buyerIssue({ ...person, idNumber: '123' })).toContain('CCCD');
    expect(buyerIssue(buyerOf({ name: '' }))).toBeNull();
    expect(buyerIssue({ ...person, email: 'x@y' })).toContain('Email');
  });

  it('người mua của đơn bán lẻ: đọc từ JSON, bỏ khoảng trắng; phải có tên mới xuất hoá đơn lẻ', () => {
    expect(storedBuyer(null)).toBeNull();
    expect(storedBuyer({ email: 'a@b.vn' })).toBeNull();
    const b = storedBuyer({ companyName: ' Công ty A ', taxCode: '0101 234 567', address: 'Hà Nội', name: 7 })!;
    expect(b).toEqual({ companyName: 'Công ty A', name: '', taxCode: '0101234567', idNumber: '', address: 'Hà Nội', email: '', phone: '' });
    expect(buyerLabel(b)).toBe('Công ty A');
    expect(retailBuyerIssue(b)).toBeNull();
    expect(retailBuyerIssue(null)).toContain('họ tên người mua');
    expect(retailBuyerIssue(storedBuyer({ taxCode: '0101234567' }))).toContain('họ tên người mua');
    expect(retailBuyerIssue({ ...b, address: '' })).toContain('địa chỉ');
    expect(retailBuyerIssue(storedBuyer({ name: 'Nguyễn Văn A' }))).toBeNull();
  });

  it('khoá chống trùng: ổn định theo đơn / phần / loại / lần, khác nhau giữa các phần', () => {
    const a = partnerKey('DH0000012', { deliveryId: 'aaaaaaaa-1111' }, 'ORIGINAL', 1);
    expect(a).toBe('DH0000012-Daaaaaaaa-O1');
    expect(partnerKey('DH0000012', { deliveryId: 'aaaaaaaa-1111' }, 'ORIGINAL', 1)).toBe(a);
    expect(partnerKey('DH0000012', { deliveryId: 'aaaaaaaa-1111' }, 'ORIGINAL', 2)).not.toBe(a);
    expect(partnerKey('DH0000012', {}, 'ORIGINAL', 1)).toBe('DH0000012-ALL-O1');
    expect(partnerKey('DH0000012', { returnId: 'bbbbbbbb-2' }, 'ADJUST', 1)).toBe('DH0000012-Rbbbbbbbb-A1');
  });

  it('trạng thái: đã phát hành chỉ có thể bị thay thế; lỗi không còn sống', () => {
    expect(canMove('PENDING', 'ISSUED')).toBe(true);
    expect(canMove('PENDING', 'FAILED')).toBe(true);
    expect(canMove('ISSUED', 'FAILED')).toBe(false);
    expect(canMove('ISSUED', 'REPLACED')).toBe(true);
    expect(canMove('FAILED', 'ISSUED')).toBe(false);
    expect(isLive('FAILED')).toBe(false);
    expect(isLive('ISSUED')).toBe(true);
    expect(isLive('PENDING')).toBe(true);
  });

  it('hoá đơn ghi nhận từ ngoài: gỡ ghi nhận không còn sống; số bỏ số 0 đầu; mã tham chiếu đi và về', () => {
    expect(canMove('ISSUED', 'VOID')).toBe(true);
    expect(canMove('VOID', 'ISSUED')).toBe(false);
    expect(isLive('VOID')).toBe(false);
    expect(INVOICE_NUMBER.test('0000101')).toBe(true);
    expect(INVOICE_NUMBER.test('123456789')).toBe(false);
    expect(INVOICE_NUMBER.test('12a')).toBe(false);
    expect(numberKey('0000101')).toBe('101');
    expect(numberKey('000')).toBe('0');
    expect(invoiceRef('DH0000012', null)).toBe('DH0000012');
    expect(invoiceRef('DH0000012', 2)).toBe('DH0000012#2');
    expect(parseInvoiceRef(' dh0000012 # 2 ')).toEqual({ orderCode: 'DH0000012', deliveryIndex: 2 });
    expect(parseInvoiceRef('DH0000012')).toEqual({ orderCode: 'DH0000012', deliveryIndex: null });
    expect(parseInvoiceRef('DH0000012#0')).toBeNull();
    expect(parseInvoiceRef('')).toBeNull();
  });

  it('thuế suất: chỉ 0, 5, 8, 10', () => {
    expect(vatCode(8)).toBe('8');
    expect(vatCode(null)).toBeNull();
    expect(() => vatCode(7)).toThrow('7%');
  });

  it('dựng hoá đơn gửi nhà cung cấp: hàng, khuyến mại, chiết khấu; tổng khớp bản xem trước', () => {
    const line = (id: string, over: object) => ({
      id, productId: id, unit: 'Cái', quantity: 2, unitPrice: 100_000, vatRate: 10, receivedQuantity: 2, ratioToBase: 1, ...over,
    });
    const order = { lines: [line('a', { discountAmount: 10_000 }), line('b', { isGift: true, unitPrice: 0 }), line('c', { vatRate: 8 })], discountAmount: 0 };
    const d = invoiceData(order, [0, 1, 2].map((index) => ({ index, before: 0, quantity: 2 })), (id) => `Hàng ${id}`);
    const p = toProviderInvoice(d, {
      key: 'k', kind: 'ORIGINAL', templateCode: '1', series: 'C26TAA', issueDate: '2026-11-11', currency: 'VND', exchangeRate: 1,
      buyer: buyerOf({ name: 'Khách' }),
    });
    expect(p.lines.map((l) => [l.nature, l.vat, l.amount])).toEqual([[1, '10', 200_000], [2, null, 0], [1, '8', 200_000], [3, '10', -10_000]]);
    expect(p.total).toBe(d.total);
    expect(p.totalVnd).toBe(d.total);
    expect(p.groups).toEqual([{ vat: '10', taxable: 190_000, vatAmount: 19_000 }, { vat: '8', taxable: 200_000, vatAmount: 16_000 }]);
  });

  it('hoá đơn gộp theo ngày: cộng dòng cùng hàng, cùng đơn giá; đơn giá khác giữ riêng; thuế bằng tổng các đợt', () => {
    const goods = (name: string, quantity: number, unitPrice: number, vat: '10' | '8') =>
      ({ no: 0, nature: 1 as const, name, unit: 'Cái', quantity, unitPrice, amount: quantity * unitPrice, vat });
    const disc = (amount: number, vat: '10' | '8') => ({ no: 0, nature: 3 as const, name: 'Chiết khấu thương mại', unit: '', quantity: null, unitPrice: null, amount, vat });
    const a = { lines: [goods('Khung A', 2, 100_000, '10'), disc(-10_000, '10')], groups: [{ vat: '10' as const, taxable: 190_000, vatAmount: 19_000 }], taxable: 190_000, vatAmount: 19_000, total: 209_000 };
    const b = { lines: [goods('Khung A', 1, 100_000, '10'), goods('Khung A', 1, 90_000, '10'), goods('Móc', 3, 5_001, '8')], groups: [{ vat: '10' as const, taxable: 190_000, vatAmount: 19_000 }, { vat: '8' as const, taxable: 15_003, vatAmount: 1_200 }], taxable: 205_003, vatAmount: 20_200, total: 225_203 };
    const c = { lines: [goods('Móc', 0.5, 5_001, '8'), disc(-1_000, '8')], groups: [{ vat: '8' as const, taxable: 1_500, vatAmount: 120 }], taxable: 1_500, vatAmount: 120, total: 1_620 };
    const m = mergeInvoices([a, b, c]);
    expect(m.lines.map((l) => [l.no, l.name, l.quantity, l.unitPrice, l.amount, l.vat])).toEqual([
      [1, 'Khung A', 3, 100_000, 300_000, '10'],
      [2, 'Khung A', 1, 90_000, 90_000, '10'],
      [3, 'Móc', 3.5, 5_001, 17_503.5, '8'],
      [4, 'Chiết khấu thương mại (hàng thuế suất 10%)', null, null, -10_000, '10'],
      [5, 'Chiết khấu thương mại (hàng thuế suất 8%)', null, null, -1_000, '8'],
    ]);
    expect(m.groups).toEqual([{ vat: '10', taxable: 380_000, vatAmount: 38_000 }, { vat: '8', taxable: 16_503, vatAmount: 1_320 }]);
    expect(m.total).toBe(209_000 + 225_203 + 1_620);
    expect(m.taxable + m.vatAmount).toBe(m.total);
    expect(a.lines[0].quantity).toBe(2);
    expect(batchRef('2026-12-06')).toBe('GN20261206');
  });
});
