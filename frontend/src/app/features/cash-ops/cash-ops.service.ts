import { Injectable, inject } from '@angular/core';
import { ApiService, upsertById } from '../../core/api/api.service';
import { DataStore } from '../../core/services/data-store.service';
import { CashAccount, CashVoucher } from '../../core/models/domain.models';
import {
  AdvanceInput, AdvanceSettlementInput, AdvanceView, CashCountInput, CashCountView, CashFlowMethod, CashFlowView, CashForecastView, CashTransferInput, CashTransferView, CollectionPlanInput, CollectionPlanView, CollectionSuggestion, CountResolution, CountSettlementInput, CountSettlementView,
  ForecastStep, PlannedCashInput, PlannedCashView, ReconciliationView, StatementRowInput,
} from '../../core/models/cash-ops.models';

/** Chuyển tiền nội bộ, kiểm kê quỹ, đối chiếu sao kê ngân hàng và lưu chuyển tiền tệ. */
@Injectable({ providedIn: 'root' })
export class CashOpsService {
  private readonly api = inject(ApiService);
  private readonly data = inject(DataStore);

  /** Số dư các quỹ và hai phiếu của một chuyển tiền đã đổi: đọc lại để màn hình Thu, chi tiền thấy ngay. */
  private async refreshCash(t: CashTransferView): Promise<void> {
    const [accounts, vouchers] = await Promise.all([
      this.api.get<CashAccount[]>('/cash-accounts'),
      this.api.get<CashVoucher[]>('/cash-vouchers?codes=' + [t.outVoucherCode, t.inVoucherCode].join(',')),
    ]);
    this.data.cashAccounts.set(accounts);
    this.data.cashVouchers.update((list) => vouchers.reduce((acc, v) => upsertById(acc, v), list));
  }

  // ---------- chuyển tiền nội bộ ----------
  transfers() {
    return this.api.get<CashTransferView[]>('/cash-transfers');
  }

  async createTransfer(dto: CashTransferInput) {
    const t = await this.api.post<CashTransferView>('/cash-transfers', dto);
    await this.refreshCash(t);
    return t;
  }

  async cancelTransfer(id: string, reason?: string) {
    const t = await this.api.post<CashTransferView>(`/cash-transfers/${id}/cancel`, { reason });
    await this.refreshCash(t);
    return t;
  }

  // ---------- kiểm kê quỹ ----------
  counts() {
    return this.api.get<CashCountView[]>('/cash-counts');
  }

  bookAmount(accountId: string, date: string) {
    return this.api.get<{ bookAmount: number }>(`/cash-counts/book/${accountId}/${date}`);
  }

  createCount(dto: CashCountInput) {
    return this.api.post<CashCountView>('/cash-counts', dto);
  }

  /** Số dư các quỹ và các phiếu vừa lập hoặc huỷ: đọc lại để màn hình Thu, chi tiền thấy ngay. */
  async refreshCount(...voucherCodes: (string | undefined)[]): Promise<void> {
    const codes = voucherCodes.filter((c): c is string => !!c);
    const [accounts, vouchers] = await Promise.all([
      this.api.get<CashAccount[]>('/cash-accounts'),
      codes.length ? this.api.get<CashVoucher[]>('/cash-vouchers?codes=' + codes.join(',')) : Promise.resolve([] as CashVoucher[]),
    ]);
    this.data.cashAccounts.set(accounts);
    this.data.cashVouchers.update((list) => vouchers.reduce((acc, v) => upsertById(acc, v), list));
  }

  async cancelCount(c: CashCountView, reason?: string) {
    const out = await this.api.post<CashCountView>(`/cash-counts/${c.id}/cancel`, { reason });
    if (c.resolutionVoucherCode) await this.refreshCount(c.resolutionVoucherCode);
    return out;
  }

  /** Lập phiếu thu / chi xử lý chênh lệch của biên bản. */
  async resolveCount(c: CashCountView, option: CountResolution) {
    const out = await this.api.post<CashCountView>(`/cash-counts/${c.id}/resolve`, { option });
    await this.refreshCount(out.resolutionVoucherCode);
    return out;
  }

  /** Huỷ phiếu xử lý chênh lệch: biên bản trở lại chưa xử lý. */
  async unresolveCount(c: CashCountView, reason?: string) {
    const out = await this.api.post<CashCountView>(`/cash-counts/${c.id}/unresolve`, { reason });
    await this.refreshCount(c.resolutionVoucherCode);
    return out;
  }

  /** Xử lý tiếp phần thừa, thiếu đang treo: bồi thường, trả lại, hoặc vào chi phí, thu nhập khác. */
  async settleCount(c: CashCountView, dto: CountSettlementInput) {
    const out = await this.api.post<CashCountView>(`/cash-counts/${c.id}/settle`, dto);
    await this.refreshCount(...out.settlements.map((s) => s.voucherCode));
    return out;
  }

  async cancelCountSettlement(c: CashCountView, s: CountSettlementView, reason?: string) {
    const out = await this.api.post<CashCountView>(`/cash-counts/${c.id}/settlements/${s.id}/cancel`, { reason });
    if (s.voucherCode) await this.refreshCount(s.voucherCode);
    return out;
  }

  // ---------- tạm ứng nhân viên ----------
  advances() {
    return this.api.get<AdvanceView[]>('/advances');
  }

  advanceEmployees() {
    return this.api.get<{ id: string; code: string; name: string }[]>('/advances/employees');
  }

  async createAdvance(dto: AdvanceInput) {
    const a = await this.api.post<AdvanceView>('/advances', dto);
    await this.refreshCount(a.voucherCode);
    return a;
  }

  async settleAdvance(id: string, dto: AdvanceSettlementInput) {
    const a = await this.api.post<AdvanceView>(`/advances/${id}/settlements`, dto);
    await this.refreshCount(...a.settlements.map((s) => s.voucherCode));
    return a;
  }

  async cancelSettlement(id: string, reason?: string) {
    const a = await this.api.post<AdvanceView>(`/advances/settlements/${id}/cancel`, { reason });
    await this.refreshCount(...a.settlements.map((s) => s.voucherCode));
    return a;
  }

  async cancelAdvance(id: string, reason?: string) {
    const a = await this.api.post<AdvanceView>(`/advances/${id}/cancel`, { reason });
    await this.refreshCount(a.voucherCode);
    return a;
  }

  // ---------- đối chiếu sao kê ----------
  reconciliation(accountId: string, from: string, to: string) {
    return this.api.get<ReconciliationView>('/bank-reconciliation?' + new URLSearchParams({ accountId, from, to }).toString());
  }

  importStatement(accountId: string, rows: StatementRowInput[]) {
    return this.api.post<{ inserted: number; skipped: number }>('/bank-reconciliation/import', { accountId, rows });
  }

  autoMatch(accountId: string, from: string, to: string) {
    return this.api.post<{ matched: number; lines: number }>('/bank-reconciliation/auto-match', { accountId, from, to });
  }

  match(lineId: string, voucherId: string) {
    return this.api.post<{ ok: boolean }>(`/bank-reconciliation/lines/${lineId}/match`, { voucherId });
  }

  unmatch(lineId: string) {
    return this.api.post<{ ok: boolean }>(`/bank-reconciliation/lines/${lineId}/unmatch`);
  }

  removeLine(lineId: string) {
    return this.api.post<{ ok: boolean }>(`/bank-reconciliation/lines/${lineId}/delete`);
  }

  // ---------- dự báo dòng tiền ----------
  forecast(to: string, step: ForecastStep, orders: boolean) {
    return this.api.get<CashForecastView>('/cash-forecast?' + new URLSearchParams({ to, step, orders: String(orders) }).toString());
  }

  savePlanned(dto: PlannedCashInput, id?: string) {
    return id ? this.api.put<PlannedCashView>(`/cash-forecast/items/${id}`, dto) : this.api.post<PlannedCashView>('/cash-forecast/items', dto);
  }

  removePlanned(id: string) {
    return this.api.delete<{ ok: boolean }>(`/cash-forecast/items/${id}`);
  }

  // ---------- kế hoạch thu nợ ----------
  collectionPlans() {
    return this.api.get<CollectionPlanView[]>('/collection-plans');
  }

  collectionSuggestions(to: string) {
    return this.api.get<CollectionSuggestion[]>('/collection-plans/suggest?' + new URLSearchParams({ to }).toString());
  }

  saveCollectionPlan(dto: CollectionPlanInput, id?: string) {
    return id ? this.api.put<CollectionPlanView>(`/collection-plans/${id}`, dto) : this.api.post<CollectionPlanView>('/collection-plans', dto);
  }

  cancelCollectionPlan(id: string, reason?: string) {
    return this.api.post<CollectionPlanView>(`/collection-plans/${id}/cancel`, { reason });
  }

  // ---------- lưu chuyển tiền tệ ----------
  cashFlow(from: string, to: string, method: CashFlowMethod = 'direct') {
    return this.api.get<CashFlowView>('/accounting/cash-flow?' + new URLSearchParams({ from, to, method }).toString());
  }
}
