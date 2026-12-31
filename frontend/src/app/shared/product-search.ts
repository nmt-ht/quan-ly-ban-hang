// Tìm hàng hoá: không dấu, gõ các từ theo thứ tự nào cũng được, tìm cả mã đối chiếu và tên gọi khác. Không từ nào khớp hẳn thì tìm
// gần đúng (gõ thiếu, thừa, sai hoặc đảo một vài chữ). Con số phải khớp đúng: 20x30 không bao giờ ra 20x40.
import { Product } from '../core/models/domain.models';
import { foldVi } from './format.util';

type Searchable = Pick<Product, 'code' | 'name' | 'crossRefCode' | 'barcode' | 'aliases'>;
interface Entry { codes: string[]; names: string[]; hay: string; compact: string; words: string[] }

/** "khuôn vàng; nẹp 2 phân" → từng tên, bỏ chỗ trống và tên lặp. */
export function splitAliases(text: string): string[] {
  return [...new Map(text.split(/[;\n]/).map((x) => x.trim()).filter(Boolean).map((x) => [x.toLowerCase(), x])).values()];
}

/** "Khung nhôm 20 × 30" → "khung nhom 20x30"; "2,4m" → "2.4m". */
export function searchText(text: string): string {
  return foldVi(text)
    .replace(/(\d)\s*[x*×]\s*(?=\d)/g, '$1x')
    .replace(/(\d),(?=\d)/g, '$1.')
    .replace(/[^a-z0-9.]+/g, ' ')
    .replace(/\.(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const cache = new WeakMap<object, Entry>();
function entryOf(p: Searchable): Entry {
  let e = cache.get(p);
  if (!e) {
    const codes = [p.code, p.crossRefCode ?? '', p.barcode ?? ''].map(searchText).filter(Boolean);
    const names = [p.name, ...(p.aliases ?? [])].map(searchText).filter(Boolean);
    const hay = [...codes, ...names].join(' | ');
    e = { codes, names, hay, compact: hay.replace(/ /g, ''), words: [...new Set(hay.split(/[ |]+/).filter(Boolean))] };
    cache.set(p, e);
  }
  return e;
}

/** Số lần sửa ít nhất để biến a thành b (thêm, bớt, đổi, đảo hai chữ kề nhau); vượt `max` thì trả max + 1. */
export function typos(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [], prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    if (Math.min(...row) > max) return max + 1;
    [before, prev] = [prev, row];
  }
  return prev[b.length];
}

/** 0 = đúng mã, 1 = đúng tên, 2 = mã bắt đầu bằng, 3 = tên bắt đầu bằng, 4 = đủ các từ; null = không khớp. */
function exactRank(e: Entry, q: string, words: string[]): number | null {
  if (e.codes.includes(q)) return 0;
  if (e.names.includes(q)) return 1;
  if (e.codes.some((c) => c.startsWith(q))) return 2;
  if (e.names.some((n) => n.startsWith(q))) return 3;
  // Từ dài gõ liền ("khungnhom") tìm trên chữ đã bỏ khoảng trắng.
  return words.every((w) => e.hay.includes(w) || (w.length >= 6 && e.compact.includes(w))) ? 4 : null;
}

/** Tổng số lỗi gõ của các từ; null = có từ không giống từ nào. */
function fuzzyRank(e: Entry, words: string[]): number | null {
  let sum = 0;
  for (const w of words) {
    if (e.hay.includes(w)) continue;
    if (/\d/.test(w) || w.length < 3) return null;
    const max = w.length >= 6 ? 2 : 1;
    const best = Math.min(...e.words.map((x) => (/\d/.test(x) ? max + 1 : typos(w, x, max))));
    if (best > max) return null;
    sum += best;
  }
  return sum;
}

/** Các mặt hàng khớp, khớp sát nhất trước; cùng mức thì giữ thứ tự của `products`. Ô tìm trống thì trả nguyên danh sách. */
export function searchProducts<T extends Searchable>(products: readonly T[], query: string): T[] {
  const q = searchText(query);
  if (!q) return query.trim() ? [] : [...products];
  const words = q.split(' ');
  const pick = (rank: (e: Entry) => number | null) =>
    products.map((p) => ({ p, r: rank(entryOf(p)) })).filter((x): x is { p: T; r: number } => x.r !== null).sort((a, b) => a.r - b.r).map((x) => x.p);
  const exact = pick((e) => exactRank(e, q, words));
  return exact.length ? exact : pick((e) => fuzzyRank(e, words));
}

/** Dùng cho bảng có thứ tự riêng: tập id khớp, null khi ô tìm trống. */
export function matchingProductIds(products: readonly Product[], query: string): Set<string> | null {
  return query.trim() ? new Set(searchProducts(products, query).map((p) => p.id)) : null;
}
