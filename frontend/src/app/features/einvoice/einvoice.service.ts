import { Injectable, inject } from '@angular/core';
import { ApiService } from '../../core/api/api.service';
import {
  AdjustInput, AdjustItem, BuyerView, DailyBatch, DailyRecordInput, DailyView, ExportDatum, OutstandingView, RecordImportResult, RecordImportRow, RecordInvoiceInput, RecordedInvoice, ReplaceInput,
} from '../../core/models/einvoice.models';
import { BuyerForm } from './invoice-buyer';

/** Hoá đơn bán ra phát hành ngoài phần mềm: danh sách cần lập, xuất dữ liệu cho cổng, ghi nhận và nhập số về. */
@Injectable({ providedIn: 'root' })
export class EInvoiceService {
  private readonly api = inject(ApiService);

  outstanding(from: string, to: string, search: string) {
    const q = new URLSearchParams({ from, to });
    if (search.trim()) q.set('search', search.trim());
    return this.api.get<OutstandingView>(`/einvoice/outstanding?${q}`);
  }

  list(from: string, to: string, status: string, search: string) {
    const q = new URLSearchParams({ from, to });
    if (status) q.set('status', status);
    if (search.trim()) q.set('search', search.trim());
    return this.api.get<{ from: string; to: string; rows: RecordedInvoice[] }>(`/einvoice?${q}`);
  }

  exportData(items: { orderId: string; deliveryId?: string }[]) {
    return this.api.post<ExportDatum[]>('/einvoice/export-data', { items });
  }

  record(dto: RecordInvoiceInput) {
    return this.api.post<RecordedInvoice>('/einvoice/record', dto);
  }

  importRecords(dryRun: boolean, templateCode: '1' | '2', series: string | undefined, rows: RecordImportRow[]) {
    return this.api.post<RecordImportResult>('/einvoice/record/import', { dryRun, templateCode, series, rows });
  }

  /** Người mua lấy hoá đơn của một đơn bán lẻ; null = khách không lấy hoá đơn lẻ. */
  setRetailBuyer(orderId: string, buyer: BuyerForm | null) {
    return this.api.put<{ id: string; invoiceBuyer: BuyerView | null }>(`/retail-sales/${orderId}/buyer`, { buyer });
  }

  /** Hoá đơn gộp theo ngày (bán lẻ). */
  daily(date: string) {
    return this.api.get<DailyView>(`/einvoice/daily?date=${date}`);
  }

  dailyExport(date: string, deliveryIds: string[]) {
    return this.api.post<Omit<ExportDatum, 'orderId'>>('/einvoice/daily/export-data', { date, deliveryIds });
  }

  dailyRecord(dto: DailyRecordInput) {
    return this.api.post<DailyBatch>('/einvoice/daily/record', dto);
  }

  dailyVoid(id: string, reason: string) {
    return this.api.post<DailyBatch>(`/einvoice/daily/${id}/void`, { reason });
  }

  /** Phiếu trả hàng, giảm giá sau hoá đơn còn chờ hoá đơn điều chỉnh. */
  adjustments(from: string, to: string, search: string) {
    const q = new URLSearchParams({ from, to });
    if (search.trim()) q.set('search', search.trim());
    return this.api.get<{ from: string; to: string; items: AdjustItem[] }>(`/einvoice/adjustments?${q}`);
  }

  adjustExport(items: Pick<AdjustItem, 'source' | 'sourceId'>[]) {
    return this.api.post<ExportDatum[]>('/einvoice/adjustments/export-data', { items });
  }

  adjustRecord(dto: AdjustInput) {
    return this.api.post<RecordedInvoice>('/einvoice/adjustments/record', dto);
  }

  replaceRecord(dto: ReplaceInput) {
    return this.api.post<RecordedInvoice>('/einvoice/adjustments/replace', dto);
  }

  voidRecord(id: string, reason: string) {
    return this.api.post<RecordedInvoice>(`/einvoice/${id}/void`, { reason });
  }
}
