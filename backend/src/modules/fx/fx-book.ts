import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { dmy } from '../../common/period-lock.js';
import { fromDay, toDay } from '../../common/text.js';
import { bookBalance } from '../cash/cash-balance.js';
import type { LedgerService } from '../accounting/ledger.service.js';
import { roundFx } from './fx.rules.js';

type Tx = Prisma.TransactionClient;
export interface FxAccount { id: string; name: string; currency: string | null; openingBalance: Prisma.Decimal; fxOpening: Prisma.Decimal }

/** Số dư một quỹ ngoại tệ đến hết ngày `until` (bỏ trống = đến nay): nguyên tệ và giá trị VND ghi sổ. */
export async function fxBalance(db: Pick<Tx, 'cashVoucher'>, account: FxAccount, until?: string): Promise<{ fx: number; vnd: number }> {
  const [vnd, sums] = await Promise.all([
    bookBalance(db, account, until),
    db.cashVoucher.groupBy({ by: ['kind'], where: { accountId: account.id, isCancelled: false, ...(until ? { date: { lte: fromDay(until)! } } : {}) }, _sum: { fxAmount: true } }),
  ]);
  const fx = sums.reduce((s, x) => s + (x.kind === 'THU' ? 1 : -1) * (x._sum.fxAmount?.toNumber() ?? 0), account.fxOpening.toNumber());
  return { fx: roundFx(fx, account.currency ?? 'USD'), vnd };
}

/** Không chi (hay huỷ phiếu thu) quá số nguyên tệ đang có, tính cả ở ngày chứng từ lẫn hiện tại. */
export async function assertFxCovers(tx: Tx, account: FxAccount, day: string, fx: number): Promise<void> {
  const left = Math.min((await fxBalance(tx, account, day)).fx, (await fxBalance(tx, account)).fx);
  if (left < fx) throw new BadRequestException(`${account.name} chỉ còn ${left.toLocaleString('vi-VN')} ${account.currency}, không đủ ${fx.toLocaleString('vi-VN')} ${account.currency}.`);
}

/** Số dư ngoại tệ đã đánh giá lại đến một ngày thì chứng từ ngoại tệ từ ngày đó trở về trước không thêm, không huỷ được nữa. */
export async function assertAfterRevaluation(tx: Tx, day: string, what: string): Promise<void> {
  const last = await tx.fxRevaluation.findFirst({ where: { reversedAt: null, date: { gte: fromDay(day)! } }, orderBy: { date: 'desc' }, select: { date: true } });
  if (last) throw new BadRequestException(`${what}: đã đánh giá lại ngoại tệ đến ngày ${dmy(toDay(last.date)!)}. Huỷ đánh giá lại trước.`);
}

/** Huỷ các dòng chênh lệch tỷ giá còn hiệu lực khớp `where` và đảo bút toán của chúng. */
export async function cancelDifferences(tx: Tx, ledger: LedgerService, where: Prisma.FxDifferenceWhereInput, userId: string, description: string): Promise<void> {
  const rows = await tx.fxDifference.findMany({ where: { ...where, isCancelled: false } });
  for (const x of rows) {
    await tx.fxDifference.update({ where: { id: x.id }, data: { isCancelled: true } });
    await ledger.reverseEntriesFor(tx, 'FxDifference', x.id, { date: toDay(x.date)!, createdById: userId, description });
  }
}
