import { Injectable, inject } from '@angular/core';
import { ApiService } from '../../core/api/api.service';
import { Purchase, Ticket, TicketDetail, TicketDraft, TicketResult, TicketStats } from '../../core/models/ticket.models';

@Injectable({ providedIn: 'root' })
export class TicketService {
  private readonly api = inject(ApiService);
  private readonly query = (q: Record<string, string | undefined>) => new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])).toString();

  list(q: { customerId?: string; orderId?: string } = {}) { return this.api.get<Ticket[]>(`/support-tickets?${this.query(q)}`); }
  one(id: string) { return this.api.get<TicketDetail>(`/support-tickets/${id}`); }
  purchases(q: { customerId?: string; orderId?: string; q?: string }) { return this.api.get<Purchase[]>(`/support-tickets/purchases?${this.query(q)}`); }
  stats(from: string, to: string) { return this.api.get<TicketStats>(`/support-tickets/stats?${this.query({ from, to })}`); }
  create(d: TicketDraft) { return this.api.post<TicketDetail>('/support-tickets', d); }
  update(id: string, d: TicketDraft, updatedAt: string) { return this.api.put<TicketDetail>(`/support-tickets/${id}`, { ...d, updatedAt }); }
  note(id: string, text: string, status?: string) { return this.api.post<TicketDetail>(`/support-tickets/${id}/notes`, { text, status: status || undefined }); }
  close(id: string, result: TicketResult, resolution: string, date: string) { return this.api.post<TicketDetail>(`/support-tickets/${id}/close`, { result, resolution, date }); }
  cancel(id: string, reason: string) { return this.api.post<TicketDetail>(`/support-tickets/${id}/cancel`, { reason }); }
  reopen(id: string, reason: string) { return this.api.post<TicketDetail>(`/support-tickets/${id}/reopen`, { reason }); }
}
