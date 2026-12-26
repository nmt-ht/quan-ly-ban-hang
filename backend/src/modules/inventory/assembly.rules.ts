// Lắp ráp, tháo dỡ hàng không qua lệnh sản xuất: phần tính giá trị, không đụng database.

const r4 = (x: number) => Math.round(x * 10_000) / 10_000;

export interface AssemblyPart { productId: string; quantity: number; cost: number; percent?: number }

/** Chia `total` đồng theo tỷ trọng, làm tròn từng phần; phần cuối nhận phần lẻ nên tổng luôn đúng. */
export function splitByShare(total: number, shares: number[]): number[] {
  const all = shares.reduce((s, x) => s + x, 0);
  let left = total;
  return shares.map((x, i) => {
    const part = i === shares.length - 1 ? left : Math.round(all ? (total * x) / all : 0);
    left -= part;
    return part;
  });
}

/**
 * Tháo dỡ: phần giá trị của từng bộ phận (cộng lại bằng 1). Có nhập tỷ lệ % thì theo tỷ lệ; không thì theo giá trị của chính bộ phận đó (số lượng ×
 * giá bình quân hiện tại); chưa bộ phận nào có giá thì chia theo số lượng. Trả về thông báo lỗi khi tỷ lệ nhập không đủ hoặc không cộng thành 100.
 */
export function partShares(parts: AssemblyPart[]): number[] | string {
  const typed = parts.filter((p) => p.percent !== undefined);
  if (typed.length) {
    if (typed.length !== parts.length) return 'Nhập tỷ lệ giá trị cho mọi dòng, hoặc để trống hết để phần mềm tự chia.';
    if (Math.abs(typed.reduce((s, p) => s + p.percent!, 0) - 100) > 0.001) return 'Tỷ lệ giá trị của các dòng phải cộng lại bằng 100%.';
    return parts.map((p) => p.percent! / 100);
  }
  const values = parts.map((p) => p.quantity * p.cost);
  const weights = values.some((v) => v > 0) ? values : parts.map((p) => p.quantity);
  const all = weights.reduce((s, x) => s + x, 0);
  return weights.map((w) => w / all);
}

/** Giá nhập một đơn vị của phần được chia. */
export const partCost = (total: number, share: number, quantity: number) => r4((total * share) / quantity);

/** Bút toán: Nợ TK kho của hàng nhập / Có TK kho của hàng xuất, bỏ phần cùng TK. Trả về [] khi không có gì đổi TK. */
export function assemblyLines(received: { account: string; value: number }[], issued: { account: string; value: number }[]) {
  const net = new Map<string, number>();
  for (const r of received) net.set(r.account, (net.get(r.account) ?? 0) + r.value);
  for (const i of issued) net.set(i.account, (net.get(i.account) ?? 0) - i.value);
  return [...net].filter(([, v]) => v !== 0).sort(([, a], [, b]) => b - a).map(([accountCode, v]) => (v > 0 ? { accountCode, debit: v } : { accountCode, credit: -v }));
}
