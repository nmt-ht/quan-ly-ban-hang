import { byStockAccount, stockAccountOf } from './stock-account.js';

describe('Tài khoản kho của mặt hàng', () => {
  it('không chọn thì theo tính chất, chọn thì theo tài khoản đã chọn', () => {
    expect(stockAccountOf({ type: 'VAT_TU' })).toBe('156');
    expect(stockAccountOf({ type: 'THANH_PHAM', stockAccount: null })).toBe('155');
    expect(stockAccountOf({ type: 'VAT_TU', stockAccount: '152' })).toBe('152');
  });

  it('cộng theo tài khoản, làm tròn cả tài khoản, bỏ số 0', () => {
    expect(byStockAccount([
      { product: { type: 'VAT_TU' }, value: 100.4 }, { product: { type: 'VAT_TU' }, value: 100.4 },
      { product: { type: 'VAT_TU', stockAccount: '152' }, value: 50 }, { product: { type: 'THANH_PHAM' }, value: 0.2 },
    ])).toEqual([{ accountCode: '152', amount: 50 }, { accountCode: '156', amount: 201 }]);
  });
});
