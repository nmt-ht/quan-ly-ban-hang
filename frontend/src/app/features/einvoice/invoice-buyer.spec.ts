import { describe, expect, it } from 'vitest';
import { blankBuyer, buyerFormIssue, buyerLine, cleanBuyer, emptyBuyer } from './invoice-buyer';

describe('invoice buyer of a retail sale', () => {
  const company = { companyName: ' Công ty A ', taxCode: '0101 234 567', address: 'Hà Nội', name: '', email: '' };

  it('trims the fields and strips spaces from the MST', () => {
    expect(cleanBuyer(company)).toEqual({ companyName: 'Công ty A', taxCode: '0101234567', address: 'Hà Nội', name: '', email: '' });
    expect(blankBuyer(emptyBuyer())).toBe(true);
    expect(blankBuyer({ ...emptyBuyer(), email: ' ' })).toBe(true);
    expect(buyerLine(company)).toBe('Công ty A · MST 0101234567');
    expect(buyerLine(emptyBuyer())).toBe('');
  });

  it('names what is missing, as the server would', () => {
    expect(buyerFormIssue(company)).toBeNull();
    expect(buyerFormIssue({ ...emptyBuyer(), name: 'Nguyễn Văn A' })).toBeNull();
    expect(buyerFormIssue(emptyBuyer())).toContain('họ tên người mua');
    expect(buyerFormIssue({ ...company, taxCode: '' })).toContain('cần mã số thuế');
    expect(buyerFormIssue({ ...company, taxCode: '123' })).toContain('không hợp lệ');
    expect(buyerFormIssue({ ...company, address: '' })).toContain('địa chỉ');
    expect(buyerFormIssue({ ...company, email: 'x@y' })).toContain('Email');
  });
});
