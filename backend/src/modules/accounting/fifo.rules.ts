// Giá xuất kho nhập trước xuất trước, tính một lần cho cả tháng: phần tính thuần, không đụng database (fifo.rules.spec.ts).
//
// Mỗi mặt hàng là một hàng đợi các lần nhập, lần nhập trước ra trước. Trong một ngày, hàng mua về được coi là vào kho trước khi xuất. Xuất
// trước rồi mới lập phiếu nhập thì phần xuất thiếu lấy giá của lần nhập kế tiếp trong tháng; đến cuối tháng vẫn thiếu thì mặt hàng đó không
// tính được và giữ giá tạm tính. Giá thành phẩm và hàng lắp ráp suy từ giá vật tư nên tính lặp như bình quân cuối kỳ.
import { CostInput, CostLine, CostResult, MAX_PASSES, producedCosts } from './costing.rules.js';

/** Phần còn lại của một lần nhập: số lượng, giá trị, và đơn mua nếu có. */
export interface Layer { q: number; v: number; po?: string }

export interface FifoInput extends Omit<CostInput, 'extras'> {
  /** Các lần nhập còn tồn đầu tháng, cũ trước; mặt hàng không có thì lấy `openings` làm một lần nhập. */
  layers: Map<string, Layer[]>;
  extras: { productId: string; value: number; po?: string }[];
}

export interface FifoResult extends CostResult {
  /** Các lần nhập còn tồn cuối tháng của mặt hàng tính được. */
  layers: Map<string, Layer[]>;
}

export const SHORT = 'Xuất nhiều hơn số tồn đầu tháng cộng số nhập trong tháng';

const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
const EPS = 0.00005;
const sum = <T>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);

interface Need { id: string | null; left: number; value: number; quantity: number; fixed?: number; po?: string }

/** Lần nhập đầu tháng khớp với số tồn và giá trị trên sổ; không khớp số lượng thì gộp thành một lần nhập theo giá bình quân. */
export function openingLayers(open: { quantity: number; value: number } | undefined, saved: Layer[] | undefined): Layer[] {
  if (!open || open.quantity <= EPS) return [];
  if (!saved?.length || Math.abs(sum(saved, (l) => l.q) - open.quantity) > 0.001) return [{ q: open.quantity, v: Math.max(0, open.value) }];
  const out = saved.map((l) => ({ ...l }));
  out[out.length - 1].v += open.value - sum(out, (l) => l.v); // phần lẻ do phiếu kho làm tròn từng dòng
  return out[out.length - 1].v < 0 ? [{ q: open.quantity, v: Math.max(0, open.value) }] : out;
}

export function fifoCosts(input: FifoInput): FifoResult {
  const byProduct = new Map<string, CostLine[]>();
  for (const l of input.lines) byProduct.set(l.productId, [...(byProduct.get(l.productId) ?? []), l]);
  const bought = (l: CostLine) => (l.purchaseId && l.quantity > 0 ? 0 : 1);
  for (const lines of byProduct.values()) lines.sort((a, b) => (a.day ?? '').localeCompare(b.day ?? '') || bought(a) - bought(b));
  const products = new Set([...byProduct.keys(), ...input.extras.map((e) => e.productId)]);
  const costs = new Map(input.lines.map((l) => [l.id, l.mode === 'FIXED' ? r4(l.fixedCost ?? l.cost) : l.cost]));
  const lineOf = new Map(input.lines.map((l) => [l.id, l]));

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let changed = false;
    const set = (id: string, cost: number) => { if (costs.get(id) !== cost) { costs.set(id, cost); changed = true; } };
    producedCosts(input, lineOf, costs, set);

    const averages = new Map<string, number>(), skipped = new Map<string, string>(), layers = new Map<string, Layer[]>();
    for (const productId of products) {
      const lines = byProduct.get(productId) ?? [];
      const done = input.blocked.has(productId) ? input.blocked.get(productId)! : replay(input, productId, lines, costs, set);
      if (typeof done === 'string') {
        if (input.blocked.has(productId) || lines.some((l) => l.mode === 'FLOAT')) skipped.set(productId, done);
        for (const l of lines) if (l.mode === 'FLOAT') set(l.id, l.cost);
      } else {
        averages.set(productId, done.average);
        layers.set(productId, done.layers);
      }
    }
    if (!changed) return { averages, costs, skipped, layers };
  }
  throw new Error('Các lệnh sản xuất hoặc phiếu lắp ráp, tháo dỡ dùng hàng của nhau thành vòng lặp, không tính được giá nhập trước xuất trước.');
}

/** Đi qua các phiếu của một mặt hàng theo thứ tự; trả về lý do khi không tính được. */
function replay(input: FifoInput, productId: string, lines: CostLine[], costs: Map<string, number>, set: (id: string, cost: number) => void): string | { average: number; layers: Layer[] } {
  const open = input.openings.get(productId);
  let queue = openingLayers(open, input.layers.get(productId));
  const extra = spreadExtras(input.extras.filter((e) => e.productId === productId), queue, lines);
  if (!extra) return SHORT;
  const waiting: Need[] = [];
  const issues: Need[] = [];
  let last = queue.length ? queue[queue.length - 1].v / queue[queue.length - 1].q : null;
  /** Giá trị lệch khi hàng trả NCC đi với giá mua của nó thay vì giá của lần nhập bị lấy: phần hàng còn lại gánh. */
  let residual = 0;

  const settle = (n: Need) => {
    if (n.fixed !== undefined) residual += n.value - n.quantity * n.fixed;
    else issues.push(n);
  };
  const absorb = (po?: string) => {
    if (!residual || !queue.length) return;
    const layer = queue.find((l) => po && l.po === po) ?? queue[0];
    const moved = Math.max(-layer.v, residual);
    layer.v += moved;
    residual -= moved;
  };
  const take = (n: Need) => {
    const from = n.fixed !== undefined ? [...queue.filter((l) => n.po && l.po === n.po), ...queue.filter((l) => !n.po || l.po !== n.po).reverse()] : queue;
    for (const layer of from) {
      if (n.left <= EPS) break;
      const q = Math.min(layer.q, n.left);
      const v = q >= layer.q - EPS ? layer.v : (layer.v * q) / layer.q;
      layer.q -= q; layer.v -= v; n.left -= q; n.value += v;
    }
    queue = queue.filter((l) => l.q > EPS);
    return n.left <= EPS;
  };

  if (open && open.quantity < -EPS) waiting.push({ id: null, left: -open.quantity, quantity: -open.quantity, value: 0, fixed: open.value / open.quantity });
  for (const l of lines) {
    if (l.quantity > 0) {
      let cost = costs.get(l.id)!;
      if (l.mode === 'FLOAT') {
        // Khách trả hàng của chính tháng này: về kho theo giá đã xuất. Kiểm kê thừa, nhập không giá: theo lần nhập gần nhất.
        const back = (l.issueIds ?? []).map((id) => ({ q: Math.abs(lines.find((x) => x.id === id)?.quantity ?? 0), cost: costs.get(id) ?? 0 })).filter((x) => x.q > 0);
        cost = r4(back.length ? sum(back, (b) => b.q * b.cost) / sum(back, (b) => b.q) : last ?? l.cost);
        set(l.id, cost);
      }
      const layer: Layer = { q: l.quantity, v: l.quantity * cost + (extra.get(l.id) ?? 0), ...(l.purchaseId ? { po: l.purchaseId } : {}) };
      last = layer.v / layer.q;
      queue.push(layer);
      while (waiting.length && take(waiting[0])) settle(waiting.shift()!);
      absorb(l.purchaseId);
    } else if (l.quantity < 0) {
      const need: Need = { id: l.id, left: -l.quantity, quantity: -l.quantity, value: 0, ...(l.mode === 'FIXED' ? { fixed: costs.get(l.id)!, po: l.purchaseId } : {}) };
      if (!waiting.length && take(need)) settle(need); else waiting.push(need);
      absorb(l.purchaseId);
    }
  }
  if (waiting.length) return SHORT;
  // Hết hàng mà còn giá trị lệch thì lần xuất cuối gánh, để tồn bằng 0 thì giá trị cũng bằng 0.
  if (residual && issues.length) issues[issues.length - 1].value = Math.max(0, issues[issues.length - 1].value + residual);
  for (const n of issues) set(n.id!, r4(n.value / n.quantity));
  const q = sum(queue, (l) => l.q);
  return { average: r4(q > EPS ? sum(queue, (l) => l.v) / q : last ?? 0), layers: queue.map((l) => ({ ...l, q: r4(l.q), v: r4(l.v) })) };
}

/** Chi phí mua hàng cộng vào đúng hàng của đơn mua đó: nhập trong tháng, rồi tồn đầu tháng, rồi mọi hàng đang có. null = không có hàng nào nhận. */
function spreadExtras(extras: { value: number; po?: string }[], queue: Layer[], lines: CostLine[]): Map<string, number> | null {
  const out = new Map<string, number>();
  const ins = lines.filter((l) => l.quantity > 0 && l.mode === 'FIXED');
  for (const e of extras) {
    if (!e.value) continue;
    const mine = ins.filter((l) => e.po && l.purchaseId === e.po);
    const kept = mine.length ? [] : queue.filter((l) => e.po && l.po === e.po);
    const layers = mine.length || kept.length ? kept : queue;
    const targets = mine.length ? mine : layers.length ? [] : ins;
    const total = sum(targets, (l) => l.quantity) + sum(layers, (l) => l.q);
    if (total <= EPS) return null;
    for (const l of targets) out.set(l.id, (out.get(l.id) ?? 0) + (e.value * l.quantity) / total);
    for (const l of layers) l.v += (e.value * l.q) / total;
  }
  return out;
}
