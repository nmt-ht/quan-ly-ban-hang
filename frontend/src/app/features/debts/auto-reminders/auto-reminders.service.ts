import { Injectable, inject } from '@angular/core';
import { ApiService } from '../../../core/api/api.service';

export type AutoChannel = 'EMAIL' | 'SMS' | 'ZALO';
export interface ZaloParam { key: string; field: string }
export interface AutoSettings {
  enabled: boolean; channel: AutoChannel; sendHour: number; skipSunday: boolean; daysBefore: number; everyDays: number; minAmount: number; excluded: string[];
  smsTemplate: string; apiKey?: string; brandname?: string; oaId?: string; templateId?: string; zaloParams: ZaloParam[]; sandbox: boolean;
  lastRunDay?: string; hasSecret: boolean; secretReadable: boolean; missing?: string; fields: Record<string, string>;
}
export type AutoSettingsInput = Pick<AutoSettings, 'enabled' | 'channel' | 'sendHour' | 'skipSunday' | 'daysBefore' | 'everyDays' | 'minAmount' | 'excluded' | 'sandbox' | 'zaloParams'>
  & { smsTemplate?: string; apiKey?: string; secretKey?: string; brandname?: string; oaId?: string; templateId?: string };
export interface AutoRow { customerId: string; customerCode: string; customerName: string; balance: number; overdue: number; due?: string; to?: string; skip?: string; skipLabel?: string; content: string }
export interface AutoPreview { channel: AutoChannel; missing?: string; rows: AutoRow[] }
export interface AutoMessage { id: string; at: string; customerCode?: string; customerName: string; channel: AutoChannel; to: string; content: string; status: 'SENDING' | 'SENT' | 'FAILED'; error?: string; sentByName: string }

/** Nhắc nợ tự động: thiết lập, danh sách đến lượt hôm nay, gửi ngay và nhật ký gửi. */
@Injectable({ providedIn: 'root' })
export class AutoRemindersService {
  private readonly api = inject(ApiService);
  settings() { return this.api.get<AutoSettings>('/auto-reminders/settings'); }
  save(dto: AutoSettingsInput) { return this.api.put<AutoSettings>('/auto-reminders/settings', dto); }
  test(phone: string) { return this.api.post<{ sandbox: boolean }>('/auto-reminders/test', { phone }); }
  preview() { return this.api.get<AutoPreview>('/auto-reminders/preview'); }
  log() { return this.api.get<AutoMessage[]>('/auto-reminders/log'); }
  exclude(customerId: string, excluded: boolean) { return this.api.post<{ ok: boolean }>('/auto-reminders/exclude', { customerId, excluded }); }
  run() { return this.api.post<{ sent: number; failed: number; left: number }>('/auto-reminders/run'); }
}
