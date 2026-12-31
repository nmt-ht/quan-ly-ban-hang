// Sổ tài sản cố định (S09-DNN) và sổ theo dõi tại nơi sử dụng (S10-DNN): phần tính không cần cơ sở dữ liệu.
// Bản ghi tài sản chỉ giữ giá trị hiện tại; số của một ngày đã qua tính lùi theo các lần điều chỉnh và khấu hao sau ngày đó.

export interface ValueChange { date: string; fromCost: number; toCost: number; fromAccumulated: number; toAccumulated: number }
export interface MonthCharge { period: string; amount: number }

/** Ngày cuối của tháng `YYYY-MM`: khấu hao, phân bổ hạch toán vào ngày này. */
export function lastDay(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return `${period}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
}

/** Nguyên giá và hao mòn vào cuối ngày `day`. */
export function valueOn(now: { cost: number; accumulated: number }, changes: ValueChange[], charges: MonthCharge[], day: string): { cost: number; accumulated: number } {
  let { cost, accumulated } = now;
  for (const c of changes) {
    if (c.date <= day) continue;
    cost -= c.toCost - c.fromCost;
    accumulated -= c.toAccumulated - c.fromAccumulated;
  }
  for (const d of charges) if (lastDay(d.period) > day) accumulated -= d.amount;
  return { cost, accumulated };
}

export interface PlaceMove { type: 'move'; date: string; at: number; code: string; from: string | null; to: string; reason: string | null }
/** Giá trị hoặc số lượng đổi tại chỗ: nâng cấp, đánh giá lại, ghi giảm một phần. */
export interface PlaceChange { type: 'change'; date: string; at: number; code: string; quantity: number; amount: number; reason: string }
export interface PlaceItem {
  code: string;
  name: string;
  /** Bộ phận, giá trị, số lượng hiện tại (hoặc lúc rời sổ). */
  department: string | null;
  cost: number;
  quantity: number;
  start: string;
  end: { date: string; reason: string } | null;
  events: (PlaceMove | PlaceChange)[];
}

export interface PlaceRow { kind: 'open' | 'in' | 'out'; date: string; docCode: string; code: string; name: string; quantity: number; amount: number; reason: string }
export interface PlaceBook { department: string; rows: PlaceRow[]; closingQuantity: number; closingAmount: number }

export const NO_PLACE = 'Chưa ghi bộ phận';

/** Mỗi bộ phận một sổ: đang giữ đầu kỳ, nhận thêm và giảm đi trong kỳ [from, to], còn giữ cuối kỳ. */
export function placeBooks(items: PlaceItem[], from: string, to: string): PlaceBook[] {
  const books = new Map<string, PlaceBook>();
  const bookOf = (d: string | null) => {
    const department = d?.trim() || NO_PLACE;
    let b = books.get(department);
    if (!b) books.set(department, b = { department, rows: [], closingQuantity: 0, closingAmount: 0 });
    return b;
  };
  for (const i of items) {
    if (i.start > to || (i.end && i.end.date < from)) continue;
    const events = [...i.events].sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at);
    const changes = events.filter((e) => e.type === 'change');
    let place = events.find((e) => e.type === 'move')?.from ?? null;
    if (!events.some((e) => e.type === 'move')) place = i.department;
    let cost = i.cost - changes.reduce((s, e) => s + e.amount, 0), quantity = i.quantity - changes.reduce((s, e) => s + e.quantity, 0);
    const put = (department: string | null, kind: PlaceRow['kind'], date: string, docCode: string, q: number, amount: number, reason: string) =>
      bookOf(department).rows.push({ kind, date, docCode, code: i.code, name: i.name, quantity: q, amount, reason });
    let opened = i.start >= from;
    if (opened) put(place, 'in', i.start, '', quantity, cost, 'Đưa vào sử dụng');
    const open = () => {
      if (!opened) put(place, 'open', from, '', quantity, cost, '');
      opened = true;
    };
    for (const e of events) {
      if (e.date > to) break;
      if (e.date >= from) open();
      if (e.type === 'move') {
        if (e.date >= from && (e.from?.trim() || NO_PLACE) !== e.to.trim()) {
          const why = e.reason ? `: ${e.reason}` : '';
          put(place, 'out', e.date, e.code, quantity, cost, `Chuyển sang ${e.to}${why}`);
          put(e.to, 'in', e.date, e.code, quantity, cost, `Nhận từ ${e.from ?? NO_PLACE.toLowerCase()}${why}`);
        }
        place = e.to;
      } else {
        const down = e.quantity < 0 || e.amount < 0;
        if (e.date >= from && (e.quantity || e.amount)) put(place, down ? 'out' : 'in', e.date, e.code, Math.abs(e.quantity), Math.abs(e.amount), e.reason);
        cost += e.amount;
        quantity += e.quantity;
      }
    }
    open();
    if (i.end && i.end.date <= to) put(place, 'out', i.end.date, '', quantity, cost, i.end.reason);
    else {
      const b = bookOf(place);
      b.closingQuantity += quantity;
      b.closingAmount += cost;
    }
  }
  const order = { open: 0, in: 1, out: 2 };
  for (const b of books.values()) {
    b.rows.sort((x, y) => Number(x.kind !== 'open') - Number(y.kind !== 'open') || x.date.localeCompare(y.date) || order[x.kind] - order[y.kind] || x.code.localeCompare(y.code));
  }
  return [...books.values()].sort((a, b) => Number(a.department === NO_PLACE) - Number(b.department === NO_PLACE) || a.department.localeCompare(b.department, 'vi'));
}
