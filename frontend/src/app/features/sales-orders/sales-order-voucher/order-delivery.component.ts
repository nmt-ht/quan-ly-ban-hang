/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { errorText } from '../../../core/api/api.service';
import { AuthService } from '../../../core/services/auth.service';
import { ToastService } from '../../../core/services/toast.service';
import { NavIconComponent } from '../../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../../shared/confirm/confirm.service';
import { CopyButtonComponent } from '../../../shared/copy-button/copy-button.component';
import { PhotoStripComponent } from '../../delivery-trips/delivery-proofs/photo-strip.component';
import { DeliveryProof, OrderDeliveryService, TrackingLink } from '../../delivery-trips/order-delivery.service';

/** Tab Giao hàng của đơn bán: link theo dõi gửi khách và ảnh xác nhận giao hàng. */
@Component({
  selector: 'app-order-delivery',
  standalone: true,
  imports: [CopyButtonComponent, NavIconComponent, PhotoStripComponent],
  template: `
    <section class="card section-block" aria-labelledby="od-link">
      <h2 id="od-link" class="form-section-title">Link theo dõi đơn cho khách</h2>
      @if (address(); as url) {
        <p class="od-url"><a class="num" [href]="url" target="_blank" rel="noopener">{{ url }}</a><app-copy-button [text]="url" label="link theo dõi" /></p>
      }
      <p class="form-note">Khách mở link là xem được đơn đang ở bước nào, hàng gì, số lượng bao nhiêu, không cần đăng nhập. Link không hiện giá, công nợ hay địa chỉ.{{ address() ? ' Thu hồi thì link cũ hết tác dụng.' : '' }}</p>
      @if (canEdit && !cancelled()) {
        <div class="toolbar">
          @if (address()) { <button type="button" class="btn btn-danger-ghost" [disabled]="busy()" (click)="revoke()">Thu hồi link</button> }
          @else { <button type="button" class="btn" [disabled]="busy()" (click)="create()"><app-nav-icon name="plus" />Tạo link theo dõi</button> }
        </div>
      }
    </section>
    <section class="card section-block" aria-labelledby="od-photos">
      <h2 id="od-photos" class="form-section-title">Ảnh giao hàng</h2>
      @if (proofs().length) { <app-photo-strip [photos]="proofs()" /> }
      @else { <p class="form-note">Chưa có ảnh. Tài xế thêm ảnh ở tab Ảnh giao hàng của chuyến giao.</p> }
    </section>
  `,
  styles: [`.od-url { display: flex; align-items: center; gap: var(--space-2xs); margin: 0 0 var(--space-2xs); font-size: var(--text-sm); } .od-url a { min-width: 0; overflow-wrap: anywhere; }`],
})
export class OrderDeliveryComponent {
  private readonly svc = inject(OrderDeliveryService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  readonly canEdit = inject(AuthService).can('order.update');
  readonly orderId = input.required<string>();
  readonly cancelled = input(false);
  readonly link = signal<TrackingLink>({});
  readonly proofs = signal<DeliveryProof[]>([]);
  readonly busy = signal(false);
  readonly address = computed(() => { const t = this.link().token; return t ? this.svc.address(t) : ''; });

  constructor() {
    effect(() => { const id = this.orderId(); untracked(() => void this.load(id)); });
  }

  private async load(id: string) {
    try {
      const [link, proofs] = await Promise.all([this.svc.link(id), this.svc.orderProofs(id)]);
      this.link.set(link);
      this.proofs.set(proofs);
    } catch (e) { this.toast.error(errorText(e)); }
  }

  async create() {
    this.busy.set(true);
    try {
      this.link.set(await this.svc.createLink(this.orderId()));
      this.toast.success('Đã tạo link theo dõi. Chép link và gửi cho khách.');
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(false); }
  }

  async revoke() {
    const done = await this.dialogs.form({
      title: 'Thu hồi link theo dõi?', message: 'Khách mở link cũ sẽ không xem được nữa. Tạo lại thì ra link mới.', confirmLabel: 'Thu hồi link', cancelLabel: 'Không thu hồi', tone: 'danger', fields: [], run: () => this.svc.revokeLink(this.orderId()),
    });
    if (!done) return;
    this.link.set({});
    this.toast.success('Đã thu hồi link theo dõi.');
  }
}
