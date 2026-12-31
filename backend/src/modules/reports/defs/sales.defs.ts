// Ported from the frontend's features/reports/defs — same figures as the screens computed before.
import { lineDiscount, orderTotals } from '../../sales/sales-order.rules.js';
import { formatVnd, inRange, RevenueLine, revenueLines } from '../report.rules.js';
import { ReportCol, ReportDef, ReportEnv, ReportResult } from '../report.types.js';

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const days = (a: string, b: string) => Math.round((new Date(b + 'T00:00:00').getTime() - new Date(a + 'T00:00:00').getTime()) / 86_400_000);

interface Ctx {
  lines: RevenueLine[];
  customer: (id: string) => { name: string; code?: string; link?: unknown[] };
  product: (id: string) => { name: string; code?: string; link?: unknown[]; category: string };
  rep: (email: string) => string;
}

function ctxOf(env: ReportEnv): Ctx {
  const customers = new Map(env.data.customers().map((c) => [c.id, c]));
  const products = new Map(env.data.products().map((p) => [p.id, p]));
  const cats = new Map(env.data.categories().map((c) => [c.id, c.name]));
  const users = new Map(env.data.users().map((u) => [u.email, u.name]));
  return {
    lines: revenueLines(env.data.salesOrders()),
    customer: (id) => {
      const c = customers.get(id);
      return { name: c?.name ?? 'Khách đã xoá', code: c?.code, link: c ? ['/khach-hang', c.id] : undefined };
    },
    product: (id) => {
      const p = products.get(id);
      return { name: p?.name ?? 'Hàng đã xoá', code: p?.code, link: p ? ['/hang-hoa', p.id] : undefined, category: cats.get(p?.categoryId ?? '') ?? '(Chưa phân nhóm)' };
    },
    rep: (email) => users.get(email) ?? (email || '(Chưa gán nhân viên)'),
  };
}

// ---------------------------------------------------------------- Chiết khấu đã cấp
const discount: ReportDef = {
  slug: 'chiet-khau',
  uses: ['salesOrders'],
  group: 'sell',
  groups: ['customer', 'product', 'rep', 'order'],
  run(env, { range, group }): ReportResult {
    const cx = ctxOf(env);
    const lines = cx.lines.filter((l) => inRange(l.date, range) && l.discount > 0);
    const key = (l: RevenueLine) => (group === 'product' ? l.productId : group === 'rep' ? l.salesRep : group === 'order' ? l.orderId : l.customerId);
    const by = new Map<string, RevenueLine[]>();
    for (const l of lines) by.set(key(l), [...(by.get(key(l)) ?? []), l]);
    const rows = [...by].map(([k, ls]) => {
      const gross = ls.reduce((s, x) => s + x.gross, 0);
      const disc = ls.reduce((s, x) => s + x.discount, 0);
      const first = ls[0];
      const meta = group === 'product' ? cx.product(k) : group === 'customer' ? cx.customer(k) : null;
      return {
        id: k,
        name: group === 'rep' ? cx.rep(k) : group === 'order' ? first.orderCode : meta!.name,
        code: group === 'order' ? '' : meta?.code ?? '',
        link: group === 'order' ? ['/don-hang', k] : meta?.link ?? null,
        orders: new Set(ls.map((x) => x.orderId)).size,
        gross, discount: disc, rate: pct(disc, gross), net: ls.reduce((s, x) => s + x.net, 0),
      };
    }).sort((a, b) => b.discount - a.discount);
    const gross = rows.reduce((s, r) => s + r.gross, 0);
    const disc = rows.reduce((s, r) => s + r.discount, 0);
    return {
      kpis: [
        { label: 'Tổng chiết khấu đã cấp', value: formatVnd(disc), sub: `${pct(disc, gross).toLocaleString('vi-VN')}% trên tiền hàng ${formatVnd(gross)}` },
        { label: group === 'order' ? 'Số đơn có chiết khấu' : 'Số đối tượng được chiết khấu', value: String(rows.length) },
        { label: 'Cao nhất', value: rows[0] ? formatVnd(rows[0].discount) : '—', sub: rows[0]?.name },
      ],
      columns: ([
        { key: 'code', label: group === 'customer' ? 'Mã KH' : group === 'product' ? 'Mã hàng' : '' },
        { key: 'name', label: { customer: 'Khách hàng', product: 'Mặt hàng', rep: 'Nhân viên bán hàng', order: 'Đơn hàng' }[group] ?? 'Đối tượng', link: 'link' },
        { key: 'orders', label: 'Số đơn', kind: 'int' },
        { key: 'gross', label: 'Tiền hàng', kind: 'money' },
        { key: 'discount', label: 'Chiết khấu', kind: 'money' },
        { key: 'rate', label: 'Tỷ lệ', kind: 'pct' },
        { key: 'net', label: 'Doanh thu thuần', kind: 'money' },
      ] as ReportCol[]).filter((c) => c.label),
      rows,
      totals: { name: 'TỔNG CỘNG', orders: new Set(lines.map((l) => l.orderId)).size, gross, discount: disc, rate: pct(disc, gross), net: rows.reduce((s, r) => s + r.net, 0) },
      chart: { title: 'Top chiết khấu', items: rows.slice(0, 10).map((r) => ({ label: r.name, value: r.discount })) },
      emptyHint: 'Không có chiết khấu nào trong kỳ này.',
    };
  },
};

// ---------------------------------------------------------------- Khách ngừng mua
const lostCustomers: ReportDef = {
  slug: 'khach-ngung-mua',
  uses: ['salesOrders'],
  group: 'sell',
  run(env, { range }): ReportResult {
    const cx = ctxOf(env);
    // A trả hàng is not a purchase: only sale lines say a customer bought (returns still lower their doanh thu cũ).
    const active = new Set(cx.lines.filter((l) => !l.returnCode && inRange(l.date, range)).map((l) => l.customerId));
    const before = new Map<string, RevenueLine[]>();
    for (const l of cx.lines) if (l.date < range.from) before.set(l.customerId, [...(before.get(l.customerId) ?? []), l]);
    const customers = new Map(env.data.customers().map((c) => [c.id, c]));
    const rows = [...before]
      .filter(([id]) => !active.has(id) && customers.get(id)?.isActive)
      .map(([id, ls]) => {
        const c = customers.get(id)!;
        const last = ls.filter((l) => !l.returnCode).map((l) => l.date).sort().at(-1) ?? ls[0].date;
        return {
          id, code: c.code, name: c.name, link: ['/khach-hang', id], phone: c.phone ?? '', last, since: days(last, range.to),
          orders: new Set(ls.map((l) => l.orderId)).size, revenue: ls.reduce((s, l) => s + l.total, 0),
        };
      })
      .sort((a, b) => b.revenue - a.revenue);
    return {
      kpis: [
        { label: 'Khách ngừng mua', value: String(rows.length), tone: rows.length ? 'neg' : undefined },
        { label: 'Doanh thu trước kỳ của nhóm này', value: formatVnd(rows.reduce((s, r) => s + r.revenue, 0)) },
        { label: 'Lâu nhất', value: rows.length ? `${Math.max(...rows.map((r) => r.since))} ngày` : '—' },
      ],
      columns: [
        { key: 'code', label: 'Mã KH' },
        { key: 'name', label: 'Khách hàng', link: 'link' },
        { key: 'phone', label: 'Điện thoại' },
        { key: 'last', label: 'Lần mua cuối', kind: 'date' },
        { key: 'since', label: 'Số ngày chưa mua', kind: 'int' },
        { key: 'orders', label: 'Số đơn trước kỳ', kind: 'int' },
        { key: 'revenue', label: 'Doanh thu trước kỳ', kind: 'money' },
      ],
      rows,
      totals: { name: 'TỔNG CỘNG', orders: rows.reduce((s, r) => s + r.orders, 0), revenue: rows.reduce((s, r) => s + r.revenue, 0) },
      emptyHint: 'Mọi khách từng mua đều đã nhận hàng trong kỳ này.',
    };
  },
};

// ---------------------------------------------------------------- Lãi gộp
const grossProfit: ReportDef = {
  slug: 'loi-nhuan',
  uses: ['salesOrders', 'issueCosts'],
  group: 'profit',
  groups: ['product', 'customer', 'category'],
  run(env, { range, group }): ReportResult {
    const cx = ctxOf(env);
    const lines = cx.lines.filter((l) => inRange(l.date, range));
    const keyOf = (l: RevenueLine) => (group === 'customer' ? l.customerId : group === 'category' ? cx.product(l.productId).category : l.productId);
    const by = new Map<string, RevenueLine[]>();
    for (const l of lines) by.set(keyOf(l), [...(by.get(keyOf(l)) ?? []), l]);
    // Giá vốn hàng bán: what the phiếu xuất froze for this order (a return counts back at the same cost).
    const cost = (l: RevenueLine) => Math.round(l.baseQty * env.cost.issued(l.orderId, l.productId));
    const rows = [...by].map(([k, ls]) => {
      const net = ls.reduce((s, l) => s + l.net, 0);
      const c = ls.reduce((s, l) => s + cost(l), 0);
      const meta = group === 'product' ? cx.product(k) : group === 'customer' ? cx.customer(k) : null;
      return {
        id: k, code: meta?.code ?? '', name: group === 'category' ? k : meta!.name, link: meta?.link ?? null,
        qty: group === 'product' ? Math.round(ls.reduce((s, l) => s + l.baseQty, 0) * 10000) / 10000 : undefined,
        net, cost: c, profit: net - c, margin: pct(net - c, net),
        zero: ls.filter((l) => env.cost.issued(l.orderId, l.productId) === 0).length,
      };
    }).sort((a, b) => b.profit - a.profit);
    const net = rows.reduce((s, r) => s + r.net, 0);
    const c = rows.reduce((s, r) => s + r.cost, 0);
    return {
      kpis: [
        { label: 'Doanh thu thuần', value: formatVnd(net) },
        { label: 'Giá vốn hàng bán', value: formatVnd(c) },
        { label: 'Lãi gộp', value: formatVnd(net - c), tone: net - c < 0 ? 'neg' : 'pos', sub: `Tỷ suất ${pct(net - c, net).toLocaleString('vi-VN')}%` },
      ],
      columns: ([
        { key: 'code', label: group === 'customer' ? 'Mã KH' : group === 'product' ? 'Mã hàng' : '' },
        { key: 'name', label: { product: 'Mặt hàng', customer: 'Khách hàng', category: 'Nhóm hàng' }[group] ?? 'Đối tượng', link: 'link' },
        ...(group === 'product' ? [{ key: 'qty', label: 'SL bán (ĐVT chính)', kind: 'qty' as const }] : []),
        { key: 'net', label: 'Doanh thu thuần', kind: 'money' as const },
        { key: 'cost', label: 'Giá vốn', kind: 'money' as const },
        { key: 'profit', label: 'Lãi gộp', kind: 'money' as const, tone: true },
        { key: 'margin', label: 'Tỷ suất', kind: 'pct' as const },
        { key: 'zero', label: 'Dòng giá vốn 0', kind: 'int' as const },
      ] as ReportCol[]).filter((col) => col.label),
      rows,
      totals: { name: 'TỔNG CỘNG', net, cost: c, profit: net - c, margin: pct(net - c, net), zero: rows.reduce((s, r) => s + r.zero, 0) },
      chart: { title: 'Top lãi gộp', items: rows.slice(0, 10).map((r) => ({ label: r.name, value: r.profit })) },
      emptyHint: 'Chưa có hàng giao trong kỳ này.',
    };
  },
};

// ---------------------------------------------------------------- Hàng bán dưới giá vốn
const belowCost: ReportDef = {
  slug: 'ban-duoi-gia-von',
  uses: ['salesOrders', 'issueCosts'],
  group: 'profit',
  run(env, { range }): ReportResult {
    const cx = ctxOf(env);
    const orders = new Map(env.data.salesOrders().map((o) => [o.id, o]));
    const rows = cx.lines
      .filter((l) => inRange(l.date, range) && l.baseQty > 0)
      .map((l) => {
        const cost = env.cost.issued(l.orderId, l.productId);
        const price = l.net / l.baseQty;
        const p = cx.product(l.productId);
        return {
          id: l.orderId + ':' + l.productId, date: l.date, order: l.orderCode, orderLink: ['/don-hang', l.orderId],
          customer: cx.customer(l.customerId).name, code: p.code ?? '', name: p.name, link: p.link ?? null,
          qty: l.baseQty, price: Math.round(price), cost: Math.round(cost), loss: Math.round((cost - price) * l.baseQty),
          paid: orders.get(l.orderId)?.status,
        };
      })
      .filter((r) => r.cost > 0 && r.price < r.cost)
      .sort((a, b) => b.loss - a.loss);
    const loss = rows.reduce((s, r) => s + r.loss, 0);
    return {
      kpis: [
        { label: 'Số dòng bán dưới giá vốn', value: String(rows.length), tone: rows.length ? 'neg' : undefined },
        { label: 'Tổng lỗ ước tính', value: formatVnd(-loss), tone: loss ? 'neg' : undefined },
        { label: 'Lỗ lớn nhất', value: rows[0] ? formatVnd(-rows[0].loss) : '—', sub: rows[0]?.name },
      ],
      columns: [
        { key: 'date', label: 'Ngày giao', kind: 'date' },
        { key: 'order', label: 'Đơn hàng', link: 'orderLink' },
        { key: 'customer', label: 'Khách hàng' },
        { key: 'code', label: 'Mã hàng' },
        { key: 'name', label: 'Mặt hàng', link: 'link' },
        { key: 'qty', label: 'SL (ĐVT chính)', kind: 'qty' },
        { key: 'price', label: 'Giá bán thực', kind: 'money' },
        { key: 'cost', label: 'Giá vốn', kind: 'money' },
        { key: 'loss', label: 'Lỗ', kind: 'money' },
      ],
      rows,
      totals: { order: 'TỔNG CỘNG', loss },
      emptyHint: 'Không có dòng nào bán dưới giá vốn trong kỳ này.',
    };
  },
};

// ---------------------------------------------------------------- Hiệu quả khuyến mãi
const promotions: ReportDef = {
  slug: 'khuyen-mai',
  uses: ['salesOrders', 'issueCosts'],
  group: 'profit',
  run(env, { range }): ReportResult {
    const cx = ctxOf(env);
    const orders = new Map(env.data.salesOrders().map((o) => [o.id, { o, lines: new Map(o.lines.map((l) => [l.id, l])), off: o.lines.reduce((s, l) => s + lineDiscount(l), 0) }]));
    const products = new Map(env.data.products().map((p) => [p.id, p]));
    const lines = cx.lines.filter((l) => inRange(l.date, range));
    const byOrder = new Map<string, RevenueLine[]>();
    for (const l of lines) byOrder.set(l.orderId, [...(byOrder.get(l.orderId) ?? []), l]);
    const cost = (l: RevenueLine) => Math.round(l.baseQty * env.cost.issued(l.orderId, l.productId));
    // Chiết khấu của dòng gồm phần nhập trên dòng và phần chia từ chiết khấu cả đơn: mỗi phần thuộc khuyến mãi riêng của nó.
    const split = (l: RevenueLine) => {
      const x = orders.get(l.orderId)!, line = x.lines.get(l.lineId)!, all = orderTotals(x.o.lines, x.o.discountAmount).lines[x.o.lines.indexOf(line)];
      const own = all.lineDiscount + all.orderDiscount ? Math.round((l.discount * all.lineDiscount) / (all.lineDiscount + all.orderDiscount)) : 0;
      return { own, order: l.discount - own };
    };
    const touched = new Set<string>(), sold = new Set<RevenueLine>();
    const rows = env.data.promotions().flatMap((p) => {
      const covers = (id: string) => (!p.productIds.length && !p.categoryIds.length) || p.productIds.includes(id) || p.categoryIds.includes(products.get(id)?.categoryId ?? '');
      const used = new Set<string>(), customers = new Set<string>();
      let net = 0, goods = 0, off = 0, gifts = 0, zero = 0;
      for (const [orderId, ls] of byOrder) {
        const { o, lines: own } = orders.get(orderId)!;
        const whole = o.promotionId === p.id, gives = o.lines.some((l) => l.isGift && l.promotionId === p.id);
        for (const l of ls) {
          const line = own.get(l.lineId)!, mine = line.promotionId === p.id;
          if (line.isGift) {
            if (!mine) continue;
            gifts += cost(l);
          } else {
            // Khuyến mãi cả đơn: mọi dòng bán. Tặng hàng: các dòng hàng mua để được tặng. Giảm theo hàng: đúng dòng đã giảm.
            if (!whole && !mine && !(gives && covers(l.productId))) continue;
            const d = split(l);
            off += (mine ? d.own : 0) + (whole ? d.order : 0);
            net += l.net;
            goods += cost(l);
            sold.add(l);
          }
          if (env.cost.issued(l.orderId, l.productId) === 0) zero++;
          used.add(orderId);
          customers.add(o.customerId);
        }
      }
      const running = p.isActive && p.startDate.slice(0, 10) <= range.to && (!p.endDate || p.endDate.slice(0, 10) >= range.from);
      if (!used.size && !running) return [];
      for (const id of used) touched.add(id);
      const given = off + gifts, profit = net - goods - gifts;
      return [{
        id: p.id, code: p.code, name: p.name, link: ['/khuyen-mai'], start: p.startDate.slice(0, 10), end: p.endDate?.slice(0, 10) ?? '',
        orders: used.size, customers: customers.size, net, off, gifts, given, rate: pct(given, net + off), cost: goods, profit, margin: pct(profit, net), zero,
      }];
    }).sort((a, b) => b.net - a.net || a.code.localeCompare(b.code));
    const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0);
    // Một dòng bán có thể vừa giảm theo hàng vừa giảm cả đơn: doanh thu tổng chỉ đếm một lần.
    const net = [...sold].reduce((s, l) => s + l.net, 0), goods = [...sold].reduce((s, l) => s + cost(l), 0);
    const all = lines.reduce((s, l) => s + l.net, 0), given = sum((r) => r.given), gifts = sum((r) => r.gifts), profit = net - goods - gifts;
    const count = new Set(lines.filter((l) => !l.returnCode).map((l) => l.orderId)).size;
    return {
      kpis: [
        { label: 'Doanh thu có khuyến mãi', value: formatVnd(net), sub: `${pct(net, all).toLocaleString('vi-VN')}% doanh thu thuần trong kỳ` },
        { label: 'Đã cho khách', value: formatVnd(given), sub: `Giảm giá ${formatVnd(given - gifts)}, hàng tặng ${formatVnd(gifts)}` },
        { label: 'Lãi gộp sau khuyến mãi', value: formatVnd(profit), tone: profit < 0 ? 'neg' : 'pos', sub: `Tỷ suất ${pct(profit, net).toLocaleString('vi-VN')}%` },
        { label: 'Đơn dùng khuyến mãi', value: `${touched.size} / ${count}` },
      ],
      columns: [
        { key: 'code', label: 'Mã' },
        { key: 'name', label: 'Chương trình', link: 'link' },
        { key: 'start', label: 'Từ ngày', kind: 'date' },
        { key: 'end', label: 'Đến ngày', kind: 'date' },
        { key: 'orders', label: 'Số đơn', kind: 'int' },
        { key: 'customers', label: 'Số khách', kind: 'int' },
        { key: 'net', label: 'Doanh thu thuần', kind: 'money' },
        { key: 'off', label: 'Giảm giá', kind: 'money' },
        { key: 'gifts', label: 'Giá vốn hàng tặng', kind: 'money' },
        { key: 'rate', label: 'Tỷ lệ cho khách', kind: 'pct' },
        { key: 'cost', label: 'Giá vốn hàng bán', kind: 'money' },
        { key: 'profit', label: 'Lãi gộp', kind: 'money', tone: true },
        { key: 'margin', label: 'Tỷ suất', kind: 'pct' },
        { key: 'zero', label: 'Dòng giá vốn 0', kind: 'int' },
      ],
      rows,
      totals: { name: 'TỔNG CỘNG', orders: touched.size, net, off: given - gifts, gifts, rate: pct(given, net + given - gifts), cost: goods, profit, margin: pct(profit, net) },
      chart: { title: 'Doanh thu theo chương trình', items: rows.filter((r) => r.net > 0).slice(0, 10).map((r) => ({ label: r.name, value: r.net })) },
      emptyHint: 'Không có chương trình khuyến mãi nào chạy hoặc được dùng trong kỳ này.',
    };
  },
};

export const SALES_DEFS: ReportDef[] = [discount, lostCustomers, grossProfit, belowCost, promotions];

