import { Prisma } from '@prisma/client';
import { toDay } from '../../common/text.js';
import type { DebtCharge, DebtSettlement } from '../../common/debt-rows.js';

type Difference = Pick<Prisma.FxDifferenceGetPayload<object>, 'id' | 'code' | 'date' | 'ref' | 'currency' | 'rate' | 'amount' | 'voucherId'>;

/**
 * Chênh lệch tỷ giá trong sổ công nợ của một đối tác: phần làm tăng nợ là một khoản cùng nhóm với đơn (Chọn tay vào đơn thì trừ luôn khoản
 * này) và cùng hạn với đơn; phần làm giảm nợ trừ thẳng vào đơn.
 */
export function fxEntries(rows: Difference[], charges: DebtCharge[]): { charges: DebtCharge[]; payments: DebtSettlement[] } {
  const out = { charges: [] as DebtCharge[], payments: [] as DebtSettlement[] };
  for (const x of rows) {
    const date = toDay(x.date)!, amount = x.amount.toNumber();
    const text = { typeLabel: 'Chênh lệch tỷ giá', description: `${x.voucherId ? 'Chênh lệch tỷ giá khi thanh toán' : 'Đánh giá lại ngoại tệ'} đơn ${x.ref} (${x.currency}, tỷ giá ${x.rate.toNumber().toLocaleString('vi-VN')})` };
    if (amount > 0) {
      const due = charges.filter((c) => c.ref === x.ref || c.group === x.ref).at(-1)?.dueDate ?? date;
      out.charges.push({ ref: `${x.ref}·${x.code}`, group: x.ref, date, dueDate: due, amount, ...text });
    } else if (amount < 0) {
      out.payments.push({ id: x.id, code: x.code, date, amount: -amount, ...text, allocations: [{ ref: x.ref, amount: -amount }] });
    }
  }
  return out;
}
