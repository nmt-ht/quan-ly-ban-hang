/** Một chỉ tiêu trên tờ khai thuế: mã số trong ngoặc vuông, tên, số tiền (null = để trống). */
export interface TaxReturnLine {
  /** Mã số chỉ tiêu, ví dụ "[22]"; vắng ở dòng tiêu đề mục. */
  code?: string;
  label: string;
  /** Số tiền; null/undefined để trống. */
  value?: number | null;
  /** Giá trị là thuế suất (%), không phải số tiền. */
  percent?: boolean;
  /** Dòng tiêu đề mục (I, II, A, B…) — không có mã số và số tiền. */
  head?: boolean;
  /** In đậm (dòng tổng cộng, nghĩa vụ). */
  bold?: boolean;
}
