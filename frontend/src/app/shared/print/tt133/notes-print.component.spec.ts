import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { FinancialNotesView } from '../../../core/models/statements.models';
import { NotesPrintComponent } from './notes-print.component';

const notes: FinancialNotesView = {
  date: '2026-12-31',
  yearStart: '2026-01-01',
  ledgerStartDate: '2026-03-01',
  costingMethod: 'NHAP_TRUOC',
  balance: [
    { no: '01', title: 'Tiền và các khoản tương đương tiền', heads: ['Cuối năm', 'Đầu năm'], rows: [
      { label: 'Tiền mặt', values: [25_000_000, 10_000_000] },
      { label: 'Cộng', values: [25_000_000, 10_000_000], bold: true },
    ] },
  ],
  income: [
    { no: '10', title: 'Doanh thu bán hàng và cung cấp dịch vụ', heads: ['Năm nay', 'Năm trước'], rows: [
      { label: 'Doanh thu bán hàng và cung cấp dịch vụ', values: [300_000_000, -1_500_000] },
    ] },
  ],
};

describe('NotesPrintComponent (B09-DNN)', () => {
  it('prints the narrative sections and every note table with its columns', async () => {
    await TestBed.configureTestingModule({
      imports: [NotesPrintComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(NotesPrintComponent);
    fixture.componentRef.setInput('notes', notes);
    fixture.componentRef.setInput('sub', 'Năm 2026');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const text = el.textContent!.replace(/\s+/g, ' ');

    expect(text).toContain('Mẫu số B09-DNN');
    expect(text).toContain('BẢN THUYẾT MINH BÁO CÁO TÀI CHÍNH');
    for (const heading of ['I. Đặc điểm hoạt động', 'II. Kỳ kế toán', 'III. Chuẩn mực', 'IV. Các chính sách', 'V. Thông tin bổ sung', 'VI. Thông tin bổ sung', 'VII. Những thông tin khác']) {
      expect(text).toContain(heading);
    }
    expect(text).toContain('bắt đầu từ ngày 01/01/2026 kết thúc vào ngày 31/12/2026');
    expect(text).toContain('bắt đầu ghi sổ trên phần mềm từ ngày 01/03/2026');

    const tables = el.querySelectorAll('table');
    expect(tables.length).toBe(2);
    expect([...tables[0].querySelectorAll('th')].map((th) => th.textContent!.trim())).toEqual(['Chỉ tiêu', 'Cuối năm', 'Đầu năm']);
    const cash = [...tables[0].querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent!.trim()));
    expect(cash[0]).toEqual(['Tiền mặt', (25_000_000).toLocaleString('vi-VN'), (10_000_000).toLocaleString('vi-VN')]);
    expect(tables[0].querySelector('tbody tr:last-child')!.classList).toContain('bold');
    expect(tables[1].textContent).toContain(`(${(1_500_000).toLocaleString('vi-VN')})`); // số âm trong ngoặc
  });
});
