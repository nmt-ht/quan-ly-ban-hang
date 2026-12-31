import { Component, input, model } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StepDraft } from '../../core/models/production-step.models';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { MoneyInputDirective } from '../../shared/money-input.directive';
import { blankStep, moveStep } from './production-step.rules';

/** Bảng sửa các công đoạn theo thứ tự, dùng cho quy trình của thành phẩm và cho một lệnh. */
@Component({
  selector: 'app-step-editor',
  standalone: true,
  imports: [FormsModule, MoneyInputDirective, NavIconComponent],
  template: `
    <div class="rp-surface rp-grid">
      <table class="line-table book-table">
        <thead><tr>
          <th scope="col" class="r">#</th><th scope="col">Công đoạn</th><th scope="col">Tổ, bộ phận</th><th scope="col" class="r">Số ngày</th><th scope="col" class="r">Phút công / {{ unit() }}</th>
          @if (showsPay()) { <th scope="col" class="r">Đơn giá khoán / {{ unit() }}</th> }
          <th scope="col"><span class="visually-hidden">Thao tác</span></th>
        </tr></thead>
        <tbody>
          @for (s of steps(); track $index; let i = $index) {
            <tr>
              <td class="r num">{{ i + 1 }}</td>
              <td><input type="text" class="se-name" maxlength="120" placeholder="VD: Cắt" [attr.aria-label]="'Tên công đoạn ' + (i + 1)" [ngModel]="s.name" (ngModelChange)="patch(i, { name: $event })" /></td>
              <td><input type="text" class="se-team" maxlength="80" placeholder="VD: Tổ cắt" [attr.aria-label]="'Tổ của công đoạn ' + (i + 1)" [ngModel]="s.team" (ngModelChange)="patch(i, { team: $event })" /></td>
              <td class="r"><input type="number" min="0" step="1" class="num se-num" placeholder="0" [attr.aria-label]="'Số ngày của công đoạn ' + (i + 1)" [ngModel]="s.days" (ngModelChange)="patch(i, { days: $event })" /></td>
              <td class="r"><input type="number" min="0" step="any" class="num se-num" placeholder="0" [attr.aria-label]="'Phút công của công đoạn ' + (i + 1)" [ngModel]="s.minutes" (ngModelChange)="patch(i, { minutes: $event })" /></td>
              @if (showsPay()) {
                <td class="r"><input type="text" appMoney class="num se-price" placeholder="0" [attr.aria-label]="'Đơn giá khoán của công đoạn ' + (i + 1)" [ngModel]="s.unitPrice" (ngModelChange)="patch(i, { unitPrice: $event })" /></td>
              }
              <td class="se-acts">
                <button type="button" class="icon-action" title="Lên" [attr.aria-label]="'Đưa công đoạn ' + (i + 1) + ' lên'" [disabled]="i === 0" (click)="move(i, -1)"><app-nav-icon name="chevron-down" class="se-up" /></button>
                <button type="button" class="icon-action" title="Xuống" [attr.aria-label]="'Đưa công đoạn ' + (i + 1) + ' xuống'" [disabled]="i === steps().length - 1" (click)="move(i, 1)"><app-nav-icon name="chevron-down" /></button>
                <button type="button" class="icon-action" title="Bỏ" [attr.aria-label]="'Bỏ công đoạn ' + (i + 1)" (click)="remove(i)"><app-nav-icon name="trash" /></button>
              </td>
            </tr>
          } @empty { <tr><td class="book-none" [attr.colspan]="showsPay() ? 7 : 6">Chưa có công đoạn nào.</td></tr> }
        </tbody>
      </table>
    </div>
    <button type="button" class="btn se-add" (click)="add()"><app-nav-icon name="plus" />Thêm công đoạn</button>
  `,
  styles: `
    .se-name { min-width: 11rem; width: 100%; }
    .se-team { min-width: 9rem; width: 100%; }
    .se-num { width: 5rem; text-align: right; }
    .se-price { width: 8rem; text-align: right; }
    .se-acts { white-space: nowrap; }
    .se-up { display: inline-flex; transform: rotate(180deg); }
    .se-add { margin-top: var(--space-sm); }
  `,
})
export class StepEditorComponent {
  readonly steps = model.required<StepDraft[]>();
  readonly showsPay = input(true);
  readonly unit = input('ĐVT');

  patch(i: number, p: Partial<StepDraft>) { this.steps.update((l) => l.map((s, k) => (k === i ? { ...s, ...p } : s))); }
  move(i: number, by: -1 | 1) { this.steps.update((l) => moveStep(l, i, by)); }
  remove(i: number) { this.steps.update((l) => l.filter((_, k) => k !== i)); }
  add() { this.steps.update((l) => [...l, blankStep()]); }
}
