import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../../core/api/api.service';
import { AuthService } from '../../core/services/auth.service';
import { CompanyService } from '../../core/services/company.service';
import { NavIconComponent } from '../../layout/nav-icon/nav-icon.component';
import { isoDay } from '../period';
import { SearchSelectComponent } from '../search-select/search-select.component';
import { HTKK_VERSION, HtkkAreas, HtkkError, HtkkFile, HtkkTaxpayer, downloadXml, officesFor, taxpayerOf } from './htkk-xml';

export type HtkkBuild = (taxpayer: HtkkTaxpayer, today: string) => HtkkFile | Promise<HtkkFile>;

/**
 * Hộp "Xuất file cho HTKK": hỏi phường/xã đặt trụ sở, cơ quan thuế nơi nộp và người ký (nhớ cho lần sau), tải file XML rồi liệt kê
 * việc kế toán còn phải xem lại trong HTKK.
 */
@Component({
  selector: 'app-htkk-export-dialog',
  standalone: true,
  imports: [FormsModule, NavIconComponent, SearchSelectComponent],
  styleUrl: '../quick-create/quick-create-dialog.scss',
  styles: [`.htkk-list { margin: 0; padding-left: var(--space-md); display: grid; gap: var(--space-2xs); } .htkk-list-title { margin: 0 0 var(--space-2xs); }`],
  template: `
    <dialog #dialog class="qc-dialog" aria-labelledby="htkk-title">
      <header class="qc-head">
        <div>
          <h2 id="htkk-title">{{ title() }}</h2>
          <p class="subtitle">File XML theo cấu trúc của HTKK {{ version }}. Mở bằng HTKK để kiểm tra trước khi nộp.</p>
        </div>
        <button type="button" class="icon-action" aria-label="Đóng" (click)="close()"><app-nav-icon name="x" /></button>
      </header>

      <div class="qc-body">
        @if (done(); as f) {
          <div class="span-2" role="status">
            <p class="htkk-list-title">Đã tải <span class="code">{{ f.fileName }}</span>. Xem lại trong HTKK:</p>
            <ul class="htkk-list">
              @for (w of f.warnings; track w) { <li>{{ w }}</li> }
            </ul>
          </div>
        } @else {
          <div class="field span-2">
            <label for="htkk-ward">Phường/xã đặt trụ sở <span class="required-mark">*</span></label>
            <app-search-select inputId="htkk-ward" [options]="wardOptions()" [value]="ward()" (valueChange)="setWard($event)" [disabled]="!areas()"
              placeholder="Chọn phường/xã" searchPlaceholder="Gõ tên phường/xã hoặc tỉnh (không cần dấu)…" />
          </div>
          <div class="field span-2">
            <label for="htkk-office">Cơ quan thuế nơi nộp <span class="required-mark">*</span></label>
            <select id="htkk-office" [ngModel]="office()" (ngModelChange)="office.set($event)" [disabled]="!ward()">
              @if (!office()) { <option value="">Chọn cơ quan thuế</option> }
              @for (o of offices(); track o[0]) { <option [value]="o[0]">{{ o[1] }}</option> }
            </select>
          </div>
          <div class="field span-2">
            <label for="htkk-signer">Người ký tờ khai</label>
            <input id="htkk-signer" type="text" maxlength="100" autocomplete="off" [ngModel]="signer()" (ngModelChange)="signer.set($event)" />
          </div>
        }
      </div>

      <footer class="qc-foot">
        @if (error()) { <p class="notice is-error" role="alert">{{ error() }}</p> }
        <div class="toolbar">
          @if (done()) {
            <button type="button" class="btn btn-primary" (click)="close()">Xong</button>
          } @else {
            <button type="button" class="btn" (click)="close()">Huỷ</button>
            <button type="button" class="btn btn-primary" [disabled]="busy() || !ward() || !office()" (click)="run()">{{ busy() ? 'Đang tạo…' : 'Tải file XML' }}</button>
          }
        </div>
      </footer>
    </dialog>
  `,
})
export class HtkkExportDialogComponent {
  private readonly company = inject(CompanyService);
  private readonly canSave = inject(AuthService).can('accounting.manual');
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private build: HtkkBuild | null = null;

  readonly version = HTKK_VERSION;
  readonly title = signal('');
  readonly areas = signal<HtkkAreas | null>(null);
  readonly ward = signal('');
  readonly office = signal('');
  readonly signer = signal('');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly done = signal<HtkkFile | null>(null);

  readonly wardOptions = computed(() => {
    const a = this.areas();
    if (!a) return [];
    const provinces = new Map(a.provinces.map((p) => [p[0], p[1]]));
    return a.wards.map((w) => ({ value: w[0], label: `${w[1]}, ${provinces.get(w[2])}` }));
  });
  readonly offices = computed(() => {
    const a = this.areas();
    return a ? officesFor(this.ward(), a) : [];
  });

  async open(title: string, build: HtkkBuild): Promise<void> {
    const saved = this.company.info().taxFiling;
    this.build = build;
    this.title.set(title);
    this.ward.set(saved?.wardCode ?? '');
    this.office.set(saved?.officeCode ?? '');
    this.signer.set(saved?.signer ?? '');
    this.error.set('');
    this.done.set(null);
    this.dialog().nativeElement.showModal();
    if (this.areas()) return;
    try {
      const res = await fetch('/htkk-areas.json');
      if (!res.ok) throw new Error(String(res.status));
      this.areas.set((await res.json()) as HtkkAreas);
    } catch {
      this.error.set('Không tải được danh mục phường/xã. Kiểm tra mạng rồi mở lại.');
    }
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  setWard(code: string): void {
    this.ward.set(code);
    this.office.set(this.offices()[0]?.[0] ?? '');
  }

  async run(): Promise<void> {
    const areas = this.areas();
    if (!areas || !this.build) return;
    const signer = this.signer().trim();
    const filing = { wardCode: this.ward(), officeCode: this.office(), ...(signer ? { signer } : {}) };
    this.busy.set(true);
    this.error.set('');
    try {
      const file = await this.build(taxpayerOf(this.company.info(), filing, areas), isoDay(new Date()));
      const saved = this.company.info().taxFiling;
      const changed = saved?.wardCode !== filing.wardCode || saved?.officeCode !== filing.officeCode || (saved?.signer ?? '') !== signer;
      if (changed && this.canSave) await this.company.setTaxFiling(filing);
      downloadXml(file);
      this.done.set(file);
    } catch (e) {
      this.error.set(e instanceof HtkkError ? e.message : errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
