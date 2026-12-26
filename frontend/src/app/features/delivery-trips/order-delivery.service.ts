import { Injectable, inject } from '@angular/core';
import { ApiService } from '../../core/api/api.service';
import { TenantService } from '../../core/services/tenant.service';

/** Ảnh xác nhận giao hàng của một đơn trên một chuyến. */
export interface DeliveryProof {
  id: string; tripId: string; tripCode?: string; orderId: string; url: string; note?: string; createdBy: string; createdAt: string;
}
export interface TrackingLink { token?: string; createdBy?: string; createdAt?: string }

/** Ảnh giao hàng và link theo dõi đơn gửi khách. */
@Injectable({ providedIn: 'root' })
export class OrderDeliveryService {
  private readonly api = inject(ApiService);
  private readonly tenant = inject(TenantService);

  tripProofs(tripId: string) { return this.api.get<DeliveryProof[]>(`/delivery-trips/${tripId}/proofs`); }
  orderProofs(orderId: string) { return this.api.get<DeliveryProof[]>(`/sales-orders/${orderId}/proofs`); }
  addProof(tripId: string, orderId: string, dto: { dataUrl: string; note?: string }) { return this.api.post<DeliveryProof>(`/delivery-trips/${tripId}/orders/${orderId}/proofs`, dto); }
  removeProof(tripId: string, id: string) { return this.api.delete(`/delivery-trips/${tripId}/proofs/${id}`); }

  link(orderId: string) { return this.api.get<TrackingLink>(`/sales-orders/${orderId}/tracking-link`); }
  createLink(orderId: string) { return this.api.post<TrackingLink>(`/sales-orders/${orderId}/tracking-link`); }
  revokeLink(orderId: string) { return this.api.delete(`/sales-orders/${orderId}/tracking-link`); }

  /** Địa chỉ gửi khách; nhiều doanh nghiệp thì kèm mã doanh nghiệp, vì máy của khách không biết. */
  address(token: string): string {
    const dn = this.tenant.code();
    return `${location.origin}/theo-doi/${token}${dn ? `?dn=${encodeURIComponent(dn)}` : ''}`;
  }
}
