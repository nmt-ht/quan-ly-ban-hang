/* Hallmark · genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app */
import { ChangeDetectionStrategy, Component, ElementRef, input, output, signal, viewChild } from '@angular/core';
import { NavIconComponent } from '../../../layout/nav-icon/nav-icon.component';
import { DeliveryProof } from '../order-delivery.service';

const time = (iso: string) => new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Dãy ảnh giao hàng: bấm vào thì mở to. */
@Component({
  selector: 'app-photo-strip',
  standalone: true,
  imports: [NavIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="ps-list">
      @for (p of photos(); track p.id) {
        <li>
          <button type="button" class="ps-open" (click)="show(p)" [attr.aria-label]="'Mở ảnh ' + caption(p)"><img [src]="p.url" alt="" loading="lazy" /></button>
          <p class="ps-cap">{{ caption(p) }}</p>
          @if (removable()) { <button type="button" class="icon-action danger-action ps-remove" (click)="remove.emit(p)" [attr.aria-label]="'Xoá ảnh ' + caption(p)" title="Xoá ảnh"><app-nav-icon name="trash" /></button> }
        </li>
      }
    </ul>
    <dialog #dlg class="ps-dialog" aria-label="Ảnh giao hàng" (close)="current.set(null)" (click)="dlg.close()">
      @if (current(); as p) {
        <img [src]="p.url" [alt]="'Ảnh giao hàng ' + caption(p)" />
        <p>{{ caption(p) }}</p>
        <button type="button" class="btn" (click)="dlg.close()">Đóng</button>
      }
    </dialog>
  `,
  styles: [`
    .ps-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr)); gap: var(--space-xs); margin: 0; padding: 0; list-style: none; }
    .ps-list li { position: relative; min-width: 0; }
    .ps-open { display: block; width: 100%; padding: 0; border: var(--rule-hair) solid var(--color-rule); border-radius: var(--radius-control); background: var(--color-paper-2); overflow: hidden; cursor: zoom-in; }
    .ps-open img { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: cover; }
    .ps-cap { margin: var(--space-3xs) 0 0; font-size: var(--text-xs); color: var(--color-muted); overflow-wrap: anywhere; }
    .ps-remove { position: absolute; top: var(--space-3xs); right: var(--space-3xs); background: var(--color-surface); }
    .ps-dialog { max-width: min(60rem, calc(100vw - 2 * var(--space-sm))); max-height: calc(100vh - 2 * var(--space-sm)); padding: var(--space-sm); border: var(--rule-hair) solid var(--color-rule); border-radius: var(--radius-card); background: var(--color-surface); color: var(--color-ink); }
    .ps-dialog img { display: block; max-width: 100%; max-height: 75vh; margin: 0 auto; }
    .ps-dialog p { font-size: var(--text-sm); color: var(--color-muted); }
  `],
})
export class PhotoStripComponent {
  readonly photos = input.required<DeliveryProof[]>();
  readonly removable = input(false);
  readonly remove = output<DeliveryProof>();
  readonly current = signal<DeliveryProof | null>(null);
  readonly caption = (p: DeliveryProof) => [p.tripCode, p.createdBy, time(p.createdAt), p.note].filter(Boolean).join(' · ');
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');

  show(p: DeliveryProof) {
    this.current.set(p);
    this.dialog().nativeElement.showModal();
  }
}
