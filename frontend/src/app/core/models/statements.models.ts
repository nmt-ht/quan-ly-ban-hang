// Shapes of /api/accounting/statements and /api/accounting/books/journal (backend statements.ts, books.ts).
import { CostingMethod } from './costing.models';

export interface StatementLineView {
  code: string;
  label: string;
  /** Cấp thụt vào: 0 = mục lớn, 1 = I, II…, 2 = 1., 2.… */
  level: number;
  bold?: boolean;
  /** Số kỳ này (vắng = chỉ tiêu không có số, ví dụ "Trong đó: chi phí lãi vay"). */
  amount?: number;
  prior?: number;
}

export interface FinancialPositionView {
  date: string;
  openingDate: string;
  lines: StatementLineView[];
  balanced: boolean;
  /** TK còn số dư nhưng báo cáo chưa có chỉ tiêu cho nó. */
  unmapped: string[];
}

export interface IncomeStatementTt133View {
  from: string;
  to: string;
  priorFrom: string;
  priorTo: string;
  lines: StatementLineView[];
  /** TK doanh thu, chi phí có phát sinh trong kỳ nhưng báo cáo chưa có chỉ tiêu. */
  unmapped: string[];
}

/** Một bảng số liệu của B09-DNN: mỗi dòng có một số cho mỗi cột trong `heads`. */
export interface NoteTableView {
  no: string;
  title: string;
  heads: string[];
  rows: { label: string; values: (number | null)[]; bold?: boolean }[];
}

/** B09-DNN: mục V (Báo cáo tình hình tài chính) và VI (Báo cáo kết quả hoạt động kinh doanh). */
export interface FinancialNotesView {
  date: string;
  yearStart: string;
  ledgerStartDate: string | null;
  costingMethod: CostingMethod;
  balance: NoteTableView[];
  income: NoteTableView[];
}

export interface JournalBookView {
  from: string;
  to: string;
  truncated: boolean;
  rows: { id: string; code: string; date: string; description?: string; lines: { accountCode: string; debit: number; credit: number }[] }[];
}
