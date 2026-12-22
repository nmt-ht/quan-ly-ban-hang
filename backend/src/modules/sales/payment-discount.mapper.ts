import type { PaymentDiscount } from '@prisma/client';
import { toDay } from '../../common/text.js';

/** The frontend's PaymentDiscount: day-only date, amount as a number. */
export const paymentDiscountToApi = ({ createdById: _c, createdByName, date, amount, ...d }: PaymentDiscount) => ({
  ...d, createdBy: createdByName, date: toDay(date)!, amount: amount.toNumber(),
});
