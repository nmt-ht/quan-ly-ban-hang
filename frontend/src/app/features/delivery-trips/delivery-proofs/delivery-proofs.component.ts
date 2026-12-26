/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { Component, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { errorText } from '../../../core/api/api.service';
import { AuthService } from '../../../core/services/auth.service';
import { ToastService } from '../../../core/services/toast.service';
import { NavIconComponent } from '../../../layout/nav-icon/nav-icon.component';
import { ConfirmService } from '../../../shared/confirm/confirm.service';
import { MAX_PHOTO_BYTES, PHOTO_TYPES, shrinkImage } from '../../../shared/shrink-image';
import { PhotoStripComponent } from './photo-strip.component';
import { DeliveryProof, OrderDeliveryService } from '../order-delivery.service';

export const MAX_PROOFS = 6;

/** Ảnh giao hàng của từng đơn trên chuyến: tài xế chụp hàng đã giao hoặc biên nhận có chữ ký. */
@Component({
  selector: 'app-delivery-proofs',
  standalone: true,
  imports: [NavIconComponent, PhotoStripComponent],
  template: `
    <p class="form-note">Chụp hàng đã giao hoặc biên nhận có chữ ký, mỗi đơn tối đa {{ max }} ảnh. Chuyến hoàn tất thì không xoá được nữa.</p>
    <input #file type="file" [accept]="types" hidden (change)="picked($event)" />
    @for (o of orders(); track o.id) {
      <section class="dp-order" [attr.aria-label]="'Ảnh giao hàng đơn ' + o.code">
        <div class="dp-head">
          <h3><span class="num">{{ o.code }}</span> · {{ o.customer }}</h3>
          @if (canAdd() && of(o.id).length < max) {
            <button type="button" class="btn" [disabled]="!!busy()" (click)="pick(o.id)"><app-nav-icon name="image-plus" />{{ busy() === o.id ? 'Đang gửi ảnh…' : 'Thêm ảnh' }}</button>
          }
        </div>
        @if (of(o.id).length) {
          <app-photo-strip [photos]="of(o.id)" [removable]="canRemove()" (remove)="remove($event)" />
        } @else { <p class="hint">Chưa có ảnh.</p> }
      </section>
    }
  `,
  styles: [`
    :host { display: block; }
    .dp-order { padding: var(--space-sm) 0; border-top: var(--rule-hair) solid var(--color-rule); }
    .dp-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2xs); margin-bottom: var(--space-2xs); }
    h3 { margin: 0; font-size: var(--text-sm); font-weight: 600; }
    .hint { margin: 0; }
  `],
})
export class DeliveryProofsComponent {
  private readonly svc = inject(OrderDeliveryService);
  private readonly dialogs = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  private readonly allowed = inject(AuthService).can('trip.deliver');
  readonly tripId = input.required<string>();
  readonly status = input.required<string>();
  readonly orders = input.required<{ id: string; code: string; customer: string }[]>();
  readonly max = MAX_PROOFS;
  readonly types = PHOTO_TYPES.join(',');
  readonly canAdd = computed(() => this.allowed && this.status() !== 'GOM_DON' && this.status() !== 'HUY');
  readonly canRemove = computed(() => this.canAdd() && this.status() !== 'HOAN_TAT');
  readonly proofs = signal<DeliveryProof[]>([]);
  readonly of = (orderId: string) => this.proofs().filter((p) => p.orderId === orderId);
  /** Đơn đang gửi ảnh. */
  readonly busy = signal('');
  private readonly file = viewChild.required<ElementRef<HTMLInputElement>>('file');
  private orderId = '';

  constructor() {
    effect(() => { const id = this.tripId(); untracked(() => void this.load(id)); });
  }

  private async load(id: string) {
    try { this.proofs.set(await this.svc.tripProofs(id)); } catch (e) { this.toast.error(errorText(e)); }
  }

  pick(orderId: string) {
    this.orderId = orderId;
    this.file().nativeElement.click();
  }

  async picked(event: Event) {
    const el = event.target as HTMLInputElement, file = el.files?.[0], orderId = this.orderId;
    el.value = '';
    if (!file) return;
    if (!PHOTO_TYPES.includes(file.type) || file.size > MAX_PHOTO_BYTES) { this.toast.error('Chọn ảnh JPEG, PNG hoặc WebP, tối đa 10MB.'); return; }
    this.busy.set(orderId);
    try {
      const { url } = await shrinkImage(file, 0.75);
      this.proofs.set([...this.proofs(), await this.svc.addProof(this.tripId(), orderId, { dataUrl: url })]);
      this.toast.success('Đã lưu ảnh giao hàng.');
    } catch (e) { this.toast.error(errorText(e)); } finally { this.busy.set(''); }
  }

  async remove(p: DeliveryProof) {
    const done = await this.dialogs.form({ title: 'Xoá ảnh giao hàng này?', message: 'Xoá rồi không lấy lại được.', confirmLabel: 'Xoá ảnh', cancelLabel: 'Không xoá', tone: 'danger', fields: [], run: () => this.svc.removeProof(p.tripId, p.id) });
    if (done) this.proofs.set(this.proofs().filter((x) => x.id !== p.id));
  }
}
