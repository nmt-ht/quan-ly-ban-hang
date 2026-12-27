// Sổ kế toán hộ kinh doanh theo Thông tư 152/2025/TT-BTC: phần tính thuần (household.rules.spec.ts).
// Mẫu sổ và cách ghi lấy từ Thông tư. Tỷ lệ, thuế suất, ngưỡng dưới đây chỉ là số điền sẵn: mỗi năm một bản lưu riêng, kế toán sửa được.

export const TAX_GROUP_KEYS = ['PHAN_PHOI', 'SAN_XUAT', 'DICH_VU', 'CHO_THUE', 'KHAC'] as const;
export type TaxGroupKey = (typeof TAX_GROUP_KEYS)[number];
export interface TaxGroup { key: TaxGroupKey; vat: number; pit: number }

export const TAX_GROUP_LABEL: Record<TaxGroupKey, string> = {
  PHAN_PHOI: 'Phân phối, cung cấp hàng hoá',
  SAN_XUAT: 'Sản xuất, vận tải, dịch vụ có gắn với hàng hoá',
  DICH_VU: 'Dịch vụ không gắn với hàng hoá',
  CHO_THUE: 'Cho thuê tài sản',
  KHAC: 'Hoạt động kinh doanh khác',
};
export const DEFAULT_GROUPS: TaxGroup[] = [
  { key: 'PHAN_PHOI', vat: 1, pit: 0.5 }, { key: 'SAN_XUAT', vat: 3, pit: 1.5 }, { key: 'DICH_VU', vat: 5, pit: 2 }, { key: 'CHO_THUE', vat: 5, pit: 5 }, { key: 'KHAC', vat: 2, pit: 1 },
];
export const isTaxGroup = (x: unknown): x is TaxGroupKey => TAX_GROUP_KEYS.includes(x as TaxGroupKey);

/** Ngành nghề của một mặt hàng: chọn riêng trên mặt hàng, không thì theo loại hàng. */
export const taxGroupOf = (p: { type: string; taxGroup: string | null }): TaxGroupKey =>
  isTaxGroup(p.taxGroup) ? p.taxGroup : p.type === 'DICH_VU' ? 'DICH_VU' : p.type === 'THANH_PHAM' ? 'SAN_XUAT' : 'PHAN_PHOI';

// ---------- mức doanh thu năm ----------

export const REVENUE_BANDS = ['MIEN', 'DEN_3_TY', 'DEN_50_TY', 'TREN_50_TY'] as const;
export type RevenueBand = (typeof REVENUE_BANDS)[number];
export type TaxMethod = 'DOANH_THU' | 'THU_NHAP';
export const DEFAULT_EXEMPT = 1_000_000_000;
const BAND_CEILING = { DEN_3_TY: 3_000_000_000, DEN_50_TY: 50_000_000_000 };
/** Thuế suất TNCN trên thu nhập điền sẵn theo mức doanh thu. */
export const DEFAULT_INCOME_RATE: Record<RevenueBand, number> = { MIEN: 0, DEN_3_TY: 15, DEN_50_TY: 17, TREN_50_TY: 20 };

export const suggestedBand = (revenue: number, exempt: number): RevenueBand =>
  revenue <= exempt ? 'MIEN' : revenue <= BAND_CEILING.DEN_3_TY ? 'DEN_3_TY' : revenue <= BAND_CEILING.DEN_50_TY ? 'DEN_50_TY' : 'TREN_50_TY';

/** Doanh thu luỹ kế của năm đã sang mức cao hơn mức đang chọn. */
export const overBand = (band: RevenueBand, revenue: number, exempt: number): RevenueBand | null => {
  const now = suggestedBand(revenue, exempt);
  return REVENUE_BANDS.indexOf(now) > REVENUE_BANDS.indexOf(band) ? now : null;
};

/** Trên 3 tỷ chỉ còn cách tính theo thu nhập; mức miễn thuế không có cách tính. */
export const methodOf = (band: RevenueBand, chosen: TaxMethod | null): TaxMethod | null =>
  band === 'MIEN' ? null : band === 'DEN_3_TY' ? (chosen ?? 'DOANH_THU') : 'THU_NHAP';

export interface TaxSetup {
  band: RevenueBand;
  method: TaxMethod | null;
  exemptRevenue: number;
  /** Ngành nghề được trừ mức miễn thuế trước; null = ngành có tỷ lệ TNCN cao nhất. */
  exemptGroup: TaxGroupKey | null;
  groups: TaxGroup[];
  incomeRate: number;
  /** % thuế TNCN được giảm. */
  pitReduction: number;
}

// ---------- thuế theo tỷ lệ trên doanh thu ----------

export type ByGroup = Partial<Record<TaxGroupKey, number>>;

/** Doanh thu tính thuế TNCN của từng ngành sau khi trừ một lần mức miễn thuế của cả năm. */
export function pitBases(setup: Pick<TaxSetup, 'exemptRevenue' | 'exemptGroup' | 'groups'>, revenue: ByGroup): ByGroup {
  const order = [...setup.groups].sort((a, b) => Number(b.key === setup.exemptGroup) - Number(a.key === setup.exemptGroup) || b.pit - a.pit);
  let left = setup.exemptRevenue;
  const out: ByGroup = {};
  for (const g of order) {
    const own = Math.max(0, revenue[g.key] ?? 0);
    const cut = Math.min(own, left);
    left -= cut;
    out[g.key] = own - cut;
  }
  return out;
}

const pct = (base: number, rate: number) => Math.round((base * rate) / 100);
export const reduced = (tax: number, reduction: number) => tax - pct(tax, reduction);

export interface GroupTax { key: TaxGroupKey; revenue: number; vatRate: number; vat: number; pitRate: number; pitBase: number; pit: number }

/**
 * Thuế của một kỳ = thuế luỹ kế đến cuối kỳ − thuế luỹ kế đến trước kỳ: bốn quý cộng lại đúng bằng cả năm, và mức miễn thuế TNCN chỉ trừ
 * một lần từ đầu năm. GTGT tính trên toàn bộ doanh thu. TNCN (chưa trừ phần được giảm) chỉ có khi nộp theo doanh thu.
 */
export function revenueTaxes(setup: TaxSetup, before: ByGroup, until: ByGroup): GroupTax[] {
  const taxed = setup.band !== 'MIEN';
  const onRevenue = taxed && methodOf(setup.band, setup.method) === 'DOANH_THU';
  const b0 = pitBases(setup, before), b1 = pitBases(setup, until);
  return setup.groups.flatMap((g) => {
    const from = before[g.key] ?? 0, to = until[g.key] ?? 0;
    const row: GroupTax = {
      key: g.key, revenue: to - from, vatRate: taxed ? g.vat : 0, vat: taxed ? pct(to, g.vat) - pct(from, g.vat) : 0,
      pitRate: onRevenue ? g.pit : 0, pitBase: onRevenue ? b1[g.key]! - b0[g.key]! : 0, pit: onRevenue ? pct(b1[g.key]!, g.pit) - pct(b0[g.key]!, g.pit) : 0,
    };
    return row.revenue || row.vat || row.pit ? [row] : [];
  });
}

// ---------- thuế theo thu nhập ----------

/** Các dòng chi phí hợp lý của mẫu S2c-HKD, và phần không đưa vào chi phí hợp lý. */
export const EXPENSE_KEYS = ['a', 'b', 'c', 'd', 'dd', 'e'] as const;
export type ExpenseKey = (typeof EXPENSE_KEYS)[number] | 'KHONG_TRU';
export const EXPENSE_LABEL: Record<ExpenseKey, string> = {
  a: 'a) Chi phí nguyên liệu, vật liệu, nhiên liệu, năng lượng, hàng hoá sử dụng vào sản xuất, kinh doanh',
  b: 'b) Chi phí tiền lương, tiền công, các khoản phụ cấp, bảo hiểm bắt buộc và các khoản chi trả cho người lao động',
  c: 'c) Chi phí khấu hao tài sản cố định phục vụ cho hoạt động sản xuất, kinh doanh',
  d: 'd) Chi phí dịch vụ mua ngoài như điện, nước, điện thoại, internet, vận chuyển, thuê tài sản, sửa chữa, bảo dưỡng',
  dd: 'đ) Chi phí trả lãi tiền vay vốn sản xuất, kinh doanh',
  e: 'e) Các khoản chi khác phục vụ trực tiếp hoạt động sản xuất, kinh doanh',
  KHONG_TRU: 'Không tính vào chi phí hợp lý',
};
export const isExpenseKey = (x: unknown): x is ExpenseKey => x === 'KHONG_TRU' || EXPENSE_KEYS.includes(x as (typeof EXPENSE_KEYS)[number]);

const OUTSIDE = ['PurchaseBill', 'PurchaseOrderReceipt', 'CashVoucher', 'AdvanceSettlement'];

/** Dòng của mẫu S2c mà một khoản chi thuộc về. `chosen` = tài khoản kế toán đã chọn riêng (tài khoản con không chọn thì theo tài khoản mẹ). */
export function expenseKeyOf(line: { accountCode: string; refType: string | null }, chosen: Record<string, ExpenseKey> = {}): ExpenseKey {
  for (let n = line.accountCode.length; n >= 3; n--) {
    const own = chosen[line.accountCode.slice(0, n)];
    if (own) return own;
  }
  const { accountCode: code, refType } = line;
  if (code.startsWith('632')) return 'a';
  if (code.startsWith('811')) return 'KHONG_TRU';
  if (refType === 'PayrollRun') return 'b';
  if (refType === 'Depreciation') return 'c';
  if (code.startsWith('635')) return refType === 'LoanEntry' || refType === 'LoanAccrual' || refType === 'CashVoucher' ? 'dd' : 'e';
  return refType && OUTSIDE.includes(refType) ? 'd' : 'e';
}

/** Thuế TNCN theo thu nhập (chưa trừ phần được giảm): lỗ thì không có thuế. */
export const incomeTax = (income: number, rate: number) => pct(Math.max(0, income), rate);

/** Chia số tiền của một đợt giao theo ngành nghề; phần lệch làm tròn (hay đợt cũ chưa lưu dòng hàng) dồn vào ngành lớn nhất. */
export function splitDelivery(amount: number, parts: { group: TaxGroupKey; total: number }[], fallback: TaxGroupKey): { group: TaxGroupKey; amount: number }[] {
  const by = new Map<TaxGroupKey, number>();
  for (const p of parts) by.set(p.group, (by.get(p.group) ?? 0) + p.total);
  const out = [...by].map(([group, sum]) => ({ group, amount: sum })).sort((a, b) => b.amount - a.amount);
  const diff = amount - out.reduce((s, x) => s + x.amount, 0);
  if (diff) {
    if (out.length) out[0].amount += diff;
    else out.push({ group: fallback, amount: diff });
  }
  return out.filter((x) => x.amount !== 0);
}
