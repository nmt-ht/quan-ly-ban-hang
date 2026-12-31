import { describe, expect, it } from 'vitest';
import { Product } from '../../core/models/domain.models';
import { CartLine, addToCart, cartTotals, change, findScanned, neededInBase, payIssue, paymentsOf, receiptOf, retailTransferNote } from './retail.rules';

const product = (over: Partial<Product> = {}): Product => ({
  id: 'p1', code: 'VT0001', name: 'Hàng', type: 'VAT_TU', baseUnit: 'Cái', minStock: 0, vatRate: 10, warrantyMonths: 0,
  retailPrice: 100_000, wholesalePrice: 90_000, dropshipPrice: 95_000, unitConversions: [], isSellable: true, isActive: true, ...over,
});
const line = (over: Partial<CartLine> = {}): CartLine =>
  ({ key: 'k', productId: 'p1', unitName: '', quantity: 1, unitPrice: 100_000, discountAmount: 0, vatRate: 10, ...over });

describe('retail rules', () => {
  it('adds a product at the retail price, and counts up when it is picked again', () => {
    let cart = addToCart([], product(), [], 'a');
    expect(cart).toEqual([line({ key: 'a' })]);
    cart = addToCart(cart, product(), [], 'b');
    expect(cart).toHaveLength(1);
    expect(cart[0].quantity).toBe(2);
  });

  it('takes the walk-in customer price list before the retail price', () => {
    const cart = addToCart([], product(), [{ productId: 'p1', unitName: '', price: 80_000 }], 'a');
    expect(cart[0].unitPrice).toBe(80_000);
  });

  it('counts the stock a product needs across lines in different units', () => {
    const p = product({ unitConversions: [{ unitName: 'Thùng', ratioToBaseUnit: 12 }] as Product['unitConversions'] });
    expect(neededInBase([line({ unitName: 'Thùng', quantity: 2 }), line({ key: 'k2' }), line({ key: 'k3', productId: 'p2', quantity: 9 })], p)).toBe(25);
  });

  it('totals goods, discounts and VAT as the order does', () => {
    const t = cartTotals([line({ quantity: 3, discountAmount: 10_000 }), line({ key: 'k2', productId: 'p2', unitPrice: 50_000, vatRate: 5 })], 20_000);
    expect(t.goods).toBe(350_000);
    expect(t.discount).toBe(30_000);
    expect(t.total).toBe(t.goods - t.discount + t.vat);
  });

  it('gives change back, or says how much is still owed', () => {
    expect(change(500_000, 330_000)).toEqual({ back: 170_000, short: 0 });
    expect(change(300_000, 330_000)).toEqual({ back: 0, short: 30_000 });
    expect(change(null, 330_000)).toEqual({ back: 0, short: 0 });
  });

  it('names the first thing missing before payment', () => {
    const base = { cart: [line()], warehouseId: 'w', accountId: 'a', second: null, tendered: null, cashDue: 110_000, total: 110_000 };
    expect(payIssue({ ...base, cart: [] })).toBe('Chọn hàng để bắt đầu bán');
    expect(payIssue({ ...base, cart: [line({ quantity: 0 })] })).toContain('Dòng 1');
    expect(payIssue({ ...base, warehouseId: '' })).toBe('Chọn kho bán');
    expect(payIssue({ ...base, accountId: '' })).toBe('Chọn quỹ nhận tiền');
    expect(payIssue({ ...base, tendered: 100_000 })).toBe('Khách đưa chưa đủ tiền');
    expect(payIssue(base)).toBeNull();
    const second = (accountId: string, amount: number) => payIssue({ ...base, second: { accountId, amount } });
    expect(second('', 10_000)).toContain('Chọn quỹ');
    expect(second('a', 10_000)).toContain('hai quỹ khác nhau');
    expect(second('b', 0)).toContain('Nhập số tiền');
    expect(second('b', 110_000)).toContain('nhỏ hơn tổng tiền');
    expect(second('b', 10_000)).toBeNull();
    expect(payIssue({ ...base, second: { accountId: 'b', amount: 90_000 }, cashDue: 20_000, tendered: 50_000 })).toBeNull();
  });

  it('splits the total between two accounts', () => {
    expect(paymentsOf('a', null, 110_000)).toEqual([{ accountId: 'a', amount: 110_000 }]);
    expect(paymentsOf('a', { accountId: 'b', amount: 90_000 }, 110_000)).toEqual([{ accountId: 'a', amount: 20_000 }, { accountId: 'b', amount: 90_000 }]);
  });

  it('finds a scanned product by barcode, then code, then cross reference, whole codes only', () => {
    const list = [product({ id: 'x', code: 'VT9', crossRefCode: '893' }), product({ id: 'y', code: 'VT8', barcode: '893' }), product({ id: 'z', code: '893' })];
    expect(findScanned(list, ' 893 ')?.id).toBe('y');
    expect(findScanned(list.filter((p) => p.id !== 'y'), '893')?.id).toBe('z');
    expect(findScanned([list[0]], '893')?.id).toBe('x');
    expect(findScanned(list, 'vt9')?.id).toBe('x');
    expect(findScanned(list, '89')).toBeUndefined();
    expect(findScanned(list, '')).toBeUndefined();
  });

  it('builds the till receipt from the cart: line amounts after line discount, change for cash', () => {
    const r = receiptOf({
      cart: [line({ quantity: 3, discountAmount: 10_000 }), line({ key: 'k2', productId: 'p2', unitPrice: 50_000, vatRate: 5 })],
      orderDiscount: 20_000,
      describe: (l) => ({ name: l.productId === 'p1' ? 'Hàng một' : 'Hàng hai', unit: 'Cái' }),
      payments: [{ name: 'Tiền mặt', amount: 1 }], cashDue: 300_000, tendered: 500_000, note: '  ', date: '2026-12-06', code: 'DH0000001',
    });
    expect(r.lines.map((l) => [l.name, l.amount, l.discount])).toEqual([['Hàng một', 290_000, 10_000], ['Hàng hai', 50_000, 0]]);
    expect(r.total).toBe(cartTotals([line({ quantity: 3, discountAmount: 10_000 }), line({ key: 'k2', productId: 'p2', unitPrice: 50_000, vatRate: 5 })], 20_000).total);
    expect(r.back).toBe(200_000);
    expect(r.note).toBe('');
    expect(receiptOf({ ...r, cart: [line()], orderDiscount: 0, describe: () => ({ name: 'x', unit: '' }), cashDue: 0, tendered: null }).back).toBe(0);
  });

  it('suggests a transfer note from the date and time', () => {
    expect(retailTransferNote(new Date(2026, 11, 6, 9, 5))).toBe('BL 0612 0905');
  });
});
