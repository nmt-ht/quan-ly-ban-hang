import { Injectable, inject } from '@angular/core';
import { ApiService } from '../api/api.service';
import { BudgetView, DeferredRevenueInput, DeferredRevenueView, LoanInput, LoanInterest, LoanView, RatiosView } from '../models/finance.models';

/** Vốn vay, doanh thu nhận trước, ngân sách và chỉ số tài chính. */
@Injectable({ providedIn: 'root' })
export class FinanceService {
  private readonly api = inject(ApiService);

  loans() { return this.api.get<LoanView[]>('/accounting/loans'); }
  createLoan(dto: LoanInput) { return this.api.post<LoanView>('/accounting/loans', dto); }
  updateLoan(id: string, dto: LoanInput) { return this.api.put<LoanView>(`/accounting/loans/${id}`, dto); }
  cancelLoan(id: string, reason?: string) { return this.api.post<LoanView>(`/accounting/loans/${id}/cancel`, { reason }); }
  loanInterest(id: string, to: string) { return this.api.get<LoanInterest>(`/accounting/loans/${id}/interest?to=${to}`); }
  drawLoan(id: string, dto: { date: string; accountId: string; amount: number; note?: string }) { return this.api.post<LoanView>(`/accounting/loans/${id}/draws`, dto); }
  payLoan(id: string, dto: { date: string; accountId: string; principal?: number; interest?: number; note?: string }) { return this.api.post<LoanView>(`/accounting/loans/${id}/payments`, dto); }
  accrueInterest(period: string) { return this.api.post<{ total: number; count: number }>('/accounting/loans/accrue', { period }); }
  undoAccrual(period: string) { return this.api.post<{ total: number; count: number }>('/accounting/loans/accrue/undo', { period }); }
  cancelLoanEntry(entryId: string, reason?: string) { return this.api.post<LoanView>(`/accounting/loans/entries/${entryId}/cancel`, { reason }); }

  deferredRevenues() { return this.api.get<DeferredRevenueView[]>('/accounting/deferred-revenues'); }
  createDeferred(dto: DeferredRevenueInput) { return this.api.post<DeferredRevenueView>('/accounting/deferred-revenues', dto); }
  recognizeDeferred(period: string) { return this.api.post<{ total: number; count: number }>('/accounting/deferred-revenues/recognize', { period }); }
  undoRecognize(period: string) { return this.api.post<unknown>('/accounting/deferred-revenues/recognize/undo', { period }); }
  cancelDeferred(id: string, reason?: string) { return this.api.post<DeferredRevenueView>(`/accounting/deferred-revenues/${id}/cancel`, { reason }); }
  endDeferred(id: string, dto: { date: string; reason: string; refundAccountId?: string; invoiceNo?: string }) { return this.api.post<DeferredRevenueView>(`/accounting/deferred-revenues/${id}/end`, dto); }
  undoEndDeferred(id: string) { return this.api.post<DeferredRevenueView>(`/accounting/deferred-revenues/${id}/end/undo`); }

  budget(year: number) { return this.api.get<BudgetView>(`/accounting/budget?year=${year}`); }
  saveBudget(year: number, lines: { accountCode: string; months: number[] }[]) { return this.api.put<BudgetView>('/accounting/budget', { year, lines }); }

  ratios(date: string) { return this.api.get<RatiosView>(`/accounting/financial-ratios?date=${date}`); }
}
