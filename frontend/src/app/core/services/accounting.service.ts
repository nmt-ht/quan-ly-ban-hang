import { Injectable, inject } from '@angular/core';
import { ApiService } from '../api/api.service';
import {
  Account, AccountKind, BalanceSheetView, DependentView, EmployeeView, FixedAssetView, IncomeStatementView, JournalEntryView, LedgerView, OpeningBalancesView,
  PayrollCenterKey, PayrollParamsView, PayrollSettingsVersion, PayrollRunSummary, PayrollSheetView, PrepaidItemView, ProductionCostRow, TrialBalanceView,
} from '../models/domain.models';
import {
  AccountBookView, PartnerSummaryView, VatInputsView, VatOutputsView, VatSummaryView,
} from '../models/books-vat.models';
import { PartnerOpeningsView, StockBookView, StockSummaryView } from '../models/stock-book.models';
import { AllocationInput, AllocationView, CostingMethod, CostingOverview, CostingSheet, ProductionSheet } from '../models/costing.models';
import { HouseholdIncomeView, HouseholdMoneyView, HouseholdRevenueView, HouseholdSettingsView, HouseholdSetup } from '../models/household.models';
import { InsuranceDeclaration, InsuranceDeclarationInput, InsuranceMonth, InsuranceProfile, InsuranceUnit } from '../models/insurance.models';
import { ClosingOverview, ClosingPreviewView } from '../models/closing.models';
import { CitInput, CitOverview, CitPreview } from '../models/cit.models';
import { FinancialNotesView, FinancialPositionView, IncomeStatementTt133View, JournalBookView } from '../models/statements.models';

export interface EmployeeInput extends InsuranceProfile {
  name: string; center: PayrollCenterKey; baseSalary: number; allowance?: number; insuranceSalary?: number | null; dependents?: number; note?: string;
  payType?: 'THANG' | 'KHOAN'; taxMode?: 'LUY_TIEN' | 'KHAU_TRU'; taxCode?: string; bankName?: string; bankAccount?: string;
  dependentList?: DependentView[];
}

export interface ProductionCostInput {
  orderId: string; kind: 'NHAN_CONG' | 'SAN_XUAT_CHUNG'; amount: number; date: string; creditAccount: string; description?: string;
}

export interface PrepaidItemInput { name: string; cost: number; startDate: string; allocationMonths: number; expenseAccount?: string; fundingAccount?: string; department?: string; quantity?: number; note?: string }

/** Tài sản cố định và công cụ dụng cụ dùng chung mẫu kiểm kê, điều chuyển; mỗi loại một đường dẫn. */
export type AssetKind = 'asset' | 'tool';

import { PayrollDue, PayrollPaymentInput, PayrollPaymentView, PieceworkInput, PieceworkRow, PieceworkView, PitView, PitYearView, TimesheetInput, TimesheetView } from '../models/payroll.models';
import { AssetYearBook, AssetCardView, AssetPlacesView } from '../models/asset-book.models';
import { AssetAdjustmentInput, AssetAdjustmentView, AssetBookRow, AssetCountInput, AssetCountView, AssetTransferInput, AssetTransferView } from '../models/asset.models';

export interface FixedAssetInput { name: string; cost: number; usageStartDate: string; usefulLifeMonths: number; openingAccumulated?: number; expenseAccount?: string; department?: string; note?: string }

export interface AssetDisposalInput {
  date: string; reason: string; proceeds?: number; vatRate?: number; accountId?: string; buyerName?: string; buyerTaxCode?: string; invoiceSeries?: string; invoiceNo?: string;
}

export interface AccountInput { code?: string; name: string; kind: AccountKind; normalSide: 'NO' | 'CO'; parentCode?: string | null; isDetail: boolean }

export interface ManualEntryInput {
  date: string;
  description?: string;
  lines: { accountCode: string; debit: number; credit: number; description?: string }[];
}

/** Sổ cái kế toán (TT133): danh mục TK, nhật ký, sổ cái, cân đối phát sinh, số dư đầu kỳ. */
@Injectable({ providedIn: 'root' })
export class AccountingService {
  private readonly api = inject(ApiService);

  accounts() {
    return this.api.get<Account[]>('/accounting/accounts');
  }

  createAccount(dto: AccountInput) {
    return this.api.post<Account>('/accounting/accounts', dto);
  }

  updateAccount(code: string, dto: AccountInput) {
    return this.api.patch<Account>('/accounting/accounts/' + code, dto);
  }

  setAccountActive(code: string, isActive: boolean) {
    return this.api.patch<Account>('/accounting/accounts/' + code + '/active', { isActive });
  }

  deleteAccount(code: string) {
    return this.api.delete('/accounting/accounts/' + code);
  }

  journal(from?: string, to?: string) {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const s = q.toString();
    return this.api.get<JournalEntryView[]>('/accounting/journal' + (s ? '?' + s : ''));
  }

  ledger(code: string, period?: string) {
    return this.api.get<LedgerView>('/accounting/ledger/' + encodeURIComponent(code) + (period ? '?period=' + period : ''));
  }

  trialBalance(period?: string) {
    return this.api.get<TrialBalanceView>('/accounting/trial-balance' + (period ? '?period=' + period : ''));
  }

  openingBalances(period?: string) {
    return this.api.get<OpeningBalancesView>('/accounting/opening-balances' + (period ? '?period=' + period : ''));
  }

  partnerOpenings(code: string, period: string) {
    return this.api.get<PartnerOpeningsView>('/accounting/partner-openings/' + code + '?period=' + period);
  }

  savePartnerOpenings(code: string, period: string, rows: { partnerId: string; debit: number; credit: number }[]) {
    return this.api.post<PartnerOpeningsView>('/accounting/partner-openings/' + code, { period, rows });
  }

  saveOpening(period: string, rows: { accountCode: string; debit: number; credit: number }[]) {
    return this.api.post<OpeningBalancesView>('/accounting/opening-balances', { period, rows });
  }

  createManual(dto: ManualEntryInput) {
    return this.api.post<{ id: string }>('/accounting/journal', dto);
  }

  reverse(id: string) {
    return this.api.post<{ ok: boolean }>('/accounting/journal/' + id + '/reverse');
  }

  incomeStatement(period?: string) {
    return this.api.get<IncomeStatementView>('/accounting/income-statement' + (period ? '?period=' + period : ''));
  }

  balanceSheet(period?: string) {
    return this.api.get<BalanceSheetView>('/accounting/balance-sheet' + (period ? '?period=' + period : ''));
  }

  closingOverview(year: number) {
    return this.api.get<ClosingOverview>('/accounting/closing?year=' + year);
  }

  closingPreview(date: string) {
    return this.api.get<ClosingPreviewView>('/accounting/closing/preview?date=' + date);
  }

  closePeriod(date: string) {
    return this.api.post<{ id: string; date: string; profit: number }>('/accounting/closing', { date });
  }

  reverseClosing(id: string) {
    return this.api.post<{ ok: boolean }>('/accounting/closing/' + id + '/reverse');
  }

  closeYear(year: number) {
    return this.api.post<{ year: number; profit: number; carriedAccounts: number }>('/accounting/closing/year/' + year + '/close');
  }

  reopenYear(year: number) {
    return this.api.post<{ ok: boolean }>('/accounting/closing/year/' + year + '/reopen');
  }

  // ---------- Tính giá xuất kho ----------
  costingOverview(year: number) {
    return this.api.get<CostingOverview>('/accounting/costing?year=' + year);
  }

  costingPreview(month: string) {
    return this.api.get<CostingSheet>('/accounting/costing/preview?month=' + month);
  }

  costingResult(month: string) {
    return this.api.get<CostingSheet>('/accounting/costing/result?month=' + month);
  }

  costingRun(month: string) {
    return this.api.post<{ id: string; products: number; skipped: number; cogsDelta: number }>('/accounting/costing/run', { month });
  }

  costingUndo(id: string) {
    return this.api.post<{ ok: boolean }>('/accounting/costing/' + id + '/undo');
  }

  setCostingMethod(method: CostingMethod) {
    return this.api.post<{ method: CostingMethod }>('/accounting/costing/method', { method });
  }

  householdSettings(year: number) {
    return this.api.get<HouseholdSettingsView>('/accounting/household/settings/' + year);
  }

  saveHouseholdSettings(year: number, dto: HouseholdSetup) {
    return this.api.put<HouseholdSettingsView>('/accounting/household/settings/' + year, dto);
  }

  householdRevenue(from: string, to: string) {
    return this.api.get<HouseholdRevenueView>(`/accounting/household/revenue?from=${from}&to=${to}`);
  }

  householdIncome(from: string, to: string) {
    return this.api.get<HouseholdIncomeView>(`/accounting/household/income?from=${from}&to=${to}`);
  }

  householdMoney(from: string, to: string) {
    return this.api.get<HouseholdMoneyView>(`/accounting/household/money?from=${from}&to=${to}`);
  }

  citOverview(year: number) {
    return this.api.get<CitOverview>('/accounting/cit?year=' + year);
  }

  citPreview(q: { year: number; period: string; rate?: number | null; addbacks?: number | null; deductions?: number | null; lossUsed?: number | null }) {
    const p = new URLSearchParams({ year: String(q.year), period: q.period });
    for (const k of ['rate', 'addbacks', 'deductions', 'lossUsed'] as const) if (q[k] !== null && q[k] !== undefined) p.set(k, String(q[k]));
    return this.api.get<CitPreview>('/accounting/cit/preview?' + p.toString());
  }

  citCreate(dto: CitInput) {
    return this.api.post<{ id: string; taxBooked: number; taxCumulative: number }>('/accounting/cit', dto);
  }

  citReverse(id: string) {
    return this.api.post<{ ok: boolean }>('/accounting/cit/' + id + '/reverse');
  }

  fixedAssets() {
    return this.api.get<FixedAssetView[]>('/accounting/assets');
  }

  disposeAsset(id: string, dto: AssetDisposalInput) {
    return this.api.post<{ remaining: number; proceeds: number; vat: number; voucherCode?: string }>(`/accounting/assets/${id}/dispose`, dto);
  }

  undoDisposal(id: string, reason?: string) {
    return this.api.post<{ ok: boolean }>(`/accounting/assets/${id}/dispose/undo`, { reason });
  }

  createAsset(dto: FixedAssetInput) {
    return this.api.post<FixedAssetView>('/accounting/assets', dto);
  }

  depreciate(period: string) {
    return this.api.post<{ period: string; total: number; count: number }>('/accounting/assets/depreciate', { period });
  }

  undoDepreciation(period: string) {
    return this.api.post<{ period: string; total: number; count: number }>('/accounting/assets/depreciate/undo', { period });
  }

  assetAdjustments() {
    return this.api.get<AssetAdjustmentView[]>('/accounting/asset-adjustments');
  }

  adjustAsset(dto: AssetAdjustmentInput) {
    return this.api.post<AssetAdjustmentView>('/accounting/asset-adjustments', dto);
  }

  cancelAssetAdjustment(id: string, reason?: string) {
    return this.api.post<AssetAdjustmentView>(`/accounting/asset-adjustments/${id}/cancel`, { reason });
  }

  assetTransfers(kind: AssetKind = 'asset') {
    return this.api.get<AssetTransferView[]>(`/accounting/${kind}-transfers`);
  }

  transferAsset(dto: AssetTransferInput, kind: AssetKind = 'asset') {
    return this.api.post<AssetTransferView>(`/accounting/${kind}-transfers`, dto);
  }

  cancelAssetTransfer(id: string, reason?: string, kind: AssetKind = 'asset') {
    return this.api.post<AssetTransferView>(`/accounting/${kind}-transfers/${id}/cancel`, { reason });
  }

  assetCounts(kind: AssetKind = 'asset') {
    return this.api.get<AssetCountView[]>(`/accounting/${kind}-counts`);
  }

  assetBook(date: string, kind: AssetKind = 'asset') {
    return this.api.get<AssetBookRow[]>(`/accounting/${kind}-counts/book?` + new URLSearchParams({ date }).toString());
  }

  createAssetCount(dto: AssetCountInput, kind: AssetKind = 'asset') {
    return this.api.post<AssetCountView>(`/accounting/${kind}-counts`, dto);
  }

  cancelAssetCount(id: string, reason?: string, kind: AssetKind = 'asset') {
    return this.api.post<AssetCountView>(`/accounting/${kind}-counts/${id}/cancel`, { reason });
  }

  employees() {
    return this.api.get<EmployeeView[]>('/accounting/employees');
  }

  createEmployee(dto: EmployeeInput) {
    return this.api.post<EmployeeView>('/accounting/employees', dto);
  }

  updateEmployee(id: string, dto: Partial<EmployeeInput> & { isActive?: boolean }) {
    return this.api.patch<EmployeeView>('/accounting/employees/' + id, dto);
  }

  /** Bộ tham số áp dụng cho một kỳ (YYYY-MM); trống = kỳ hiện tại. */
  payrollSettings(period = '') {
    return this.api.get<PayrollParamsView>('/accounting/payroll/settings' + (period ? '?period=' + period : ''));
  }

  payrollSettingsVersions() {
    return this.api.get<PayrollSettingsVersion[]>('/accounting/payroll/settings/versions');
  }

  removePayrollSettings(effectiveFrom: string) {
    return this.api.delete<{ ok: boolean }>('/accounting/payroll/settings/' + effectiveFrom);
  }

  savePayrollSettings(p: PayrollParamsView) {
    return this.api.post<PayrollParamsView>('/accounting/payroll/settings', p);
  }

  payrollPreview(period: string, adjustments: { employeeId: string; amount: number }[]) {
    return this.api.post<PayrollSheetView>('/accounting/payroll/preview', { period, adjustments });
  }

  payrollRun(period: string, adjustments: { employeeId: string; amount: number }[]) {
    return this.api.post<{ id: string; period: string }>('/accounting/payroll/run', { period, adjustments });
  }

  payrollRuns() {
    return this.api.get<PayrollRunSummary[]>('/accounting/payroll/runs');
  }

  payrollRunDetail(period: string) {
    return this.api.get<PayrollSheetView>('/accounting/payroll/runs/' + period);
  }

  payrollCancel(period: string) {
    return this.api.post<{ ok: boolean; reversed: number }>('/accounting/payroll/runs/' + period + '/cancel');
  }

  timesheet(period: string) {
    return this.api.get<TimesheetView>('/accounting/timesheets/' + period);
  }

  saveTimesheet(period: string, dto: TimesheetInput) {
    return this.api.post<TimesheetView>('/accounting/timesheets/' + period, dto);
  }

  clearTimesheet(period: string) {
    return this.api.delete<TimesheetView>('/accounting/timesheets/' + period);
  }

  piecework(period: string) {
    return this.api.get<PieceworkView>('/accounting/piecework?' + new URLSearchParams({ period }).toString());
  }

  addPiecework(dto: PieceworkInput) {
    return this.api.post<PieceworkRow>('/accounting/piecework', dto);
  }

  removePiecework(id: string) {
    return this.api.delete<{ ok: boolean }>('/accounting/piecework/' + id);
  }

  insuranceMonth(period: string) {
    return this.api.get<InsuranceMonth>('/accounting/insurance/months/' + period);
  }

  insuranceDeclarations() {
    return this.api.get<InsuranceDeclaration[]>('/accounting/insurance/declarations');
  }

  addInsuranceDeclaration(dto: InsuranceDeclarationInput) {
    return this.api.post<{ id: string }>('/accounting/insurance/declarations', dto);
  }

  removeInsuranceDeclaration(id: string) {
    return this.api.delete<{ ok: boolean }>('/accounting/insurance/declarations/' + id);
  }

  saveInsuranceUnit(dto: InsuranceUnit) {
    return this.api.put<InsuranceUnit>('/accounting/insurance/unit', dto);
  }

  payrollPayments() {
    return this.api.get<{ payments: PayrollPaymentView[]; due: PayrollDue }>('/accounting/payroll-payments');
  }

  payPayroll(dto: PayrollPaymentInput) {
    return this.api.post<PayrollPaymentView>('/accounting/payroll-payments', dto);
  }

  cancelPayrollPayment(id: string, reason?: string) {
    return this.api.post<PayrollPaymentView>(`/accounting/payroll-payments/${id}/cancel`, { reason });
  }

  payrollPit(from: string, to: string) {
    return this.api.get<PitView>('/accounting/payroll/pit?' + new URLSearchParams({ from, to }).toString());
  }

  pitYear(year: number) {
    return this.api.get<PitYearView>('/accounting/payroll/pit-year/' + year);
  }

  setPitAuthorization(year: number, employeeIds: string[], authorized: boolean) {
    return this.api.post<PitYearView>(`/accounting/payroll/pit-year/${year}/authorizations`, { employeeIds, authorized });
  }

  productionCosts() {
    return this.api.get<ProductionCostRow[]>('/accounting/production-costs');
  }

  costAllocations(month: string) {
    return this.api.get<AllocationView>('/accounting/cost-allocations?month=' + month);
  }

  allocateCosts(dto: AllocationInput) {
    return this.api.post<{ id: string; orders: number; toCogs: number; needsCosting: boolean }>('/accounting/cost-allocations', dto);
  }

  undoCostAllocation(id: string) {
    return this.api.post<{ ok: boolean }>('/accounting/cost-allocations/' + id + '/undo');
  }

  productionSheet(month: string) {
    return this.api.get<ProductionSheet>('/accounting/cost-allocations/sheet?month=' + month);
  }

  addProductionCost(dto: ProductionCostInput) {
    return this.api.post<{ id: string; date: string }>('/accounting/production-costs', dto);
  }

  prepaidItems() {
    return this.api.get<PrepaidItemView[]>('/accounting/prepaid');
  }

  writeOffPrepaid(id: string, dto: { date: string; reason: string; accountCode?: string; quantity?: number }) {
    return this.api.post<{ amount: number }>(`/accounting/prepaid/${id}/write-off`, dto);
  }

  undoWriteOff(id: string) {
    return this.api.post<{ ok: boolean }>(`/accounting/prepaid/${id}/write-off/undo`);
  }

  createPrepaid(dto: PrepaidItemInput) {
    return this.api.post<PrepaidItemView>('/accounting/prepaid', dto);
  }

  allocatePrepaid(period: string) {
    return this.api.post<{ period: string; total: number; count: number }>('/accounting/prepaid/allocate', { period });
  }

  undoAllocation(period: string) {
    return this.api.post<{ period: string; total: number; count: number }>('/accounting/prepaid/allocate/undo', { period });
  }

  // ---------- Sổ sách TT133 ----------
  accountBook(code: string, from: string, to: string, partnerId?: string) {
    const q = new URLSearchParams({ code, from, to });
    if (partnerId) q.set('partnerId', partnerId);
    return this.api.get<AccountBookView>('/accounting/books/account?' + q.toString());
  }

  partnerSummary(code: string, from: string, to: string) {
    return this.api.get<PartnerSummaryView>('/accounting/books/partners?' + new URLSearchParams({ code, from, to }).toString());
  }

  /** Sổ nhật ký chung S03a-DNN cho khoảng ngày (theo ngày tăng dần, đủ dòng Nợ / Có). */
  journalBook(from: string, to: string) {
    return this.api.get<JournalBookView>('/accounting/books/journal?' + new URLSearchParams({ from, to }).toString());
  }

  stockSummary(from: string, to: string) {
    return this.api.get<StockSummaryView>('/accounting/stock-book?' + new URLSearchParams({ from, to }).toString());
  }

  stockBook(productId: string, from: string, to: string) {
    return this.api.get<StockBookView>('/accounting/stock-book/' + productId + '?' + new URLSearchParams({ from, to }).toString());
  }

  /** Sổ tài sản cố định cả năm (S09-DNN). */
  assetYearBook(year: number) {
    return this.api.get<AssetYearBook>('/accounting/asset-book?year=' + year);
  }

  /** Tài sản và công cụ ở từng bộ phận (S10-DNN). */
  assetPlaces(year: number) {
    return this.api.get<AssetPlacesView>('/accounting/asset-book/places?year=' + year);
  }

  /** Thẻ một tài sản (S11-DNN). */
  assetCard(id: string) {
    return this.api.get<AssetCardView>('/accounting/asset-book/cards/' + id);
  }

  /** TK Nợ / Có của một chứng từ đã ghi sổ, để in lên chứng từ. */
  documentAccounts(refType: string, refId: string) {
    return this.api.get<{ debit: string[]; credit: string[] }>('/accounting/document-accounts/' + refType + '/' + refId);
  }

  // ---------- Báo cáo tài chính theo mẫu TT133 ----------
  financialPosition(date: string) {
    return this.api.get<FinancialPositionView>('/accounting/statements/financial-position?date=' + date);
  }

  financialNotes(date: string) {
    return this.api.get<FinancialNotesView>('/accounting/statements/notes?date=' + date);
  }

  incomeStatementTt133(from: string, to: string) {
    return this.api.get<IncomeStatementTt133View>('/accounting/statements/income-statement?' + new URLSearchParams({ from, to }).toString());
  }

  // ---------- Thuế GTGT ----------
  vatOutputs(from: string, to: string) {
    return this.api.get<VatOutputsView>('/accounting/vat/outputs?' + new URLSearchParams({ from, to }).toString());
  }

  vatInputs(from: string, to: string) {
    return this.api.get<VatInputsView>('/accounting/vat/inputs?' + new URLSearchParams({ from, to }).toString());
  }

  vatSummary(from: string, to: string) {
    return this.api.get<VatSummaryView>('/accounting/vat/summary?' + new URLSearchParams({ from, to }).toString());
  }

  vatOffset(date: string) {
    return this.api.post<{ id: string; amount: number; date: string }>('/accounting/vat/offset', { date });
  }

  settings() {
    return this.api.get<{ ledgerStartDate?: string | null }>('/accounting/settings');
  }

  setSettings(ledgerStartDate: string | null) {
    return this.api.post<{ ledgerStartDate?: string | null }>('/accounting/settings', { ledgerStartDate });
  }
}
