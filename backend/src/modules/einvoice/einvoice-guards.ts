// A hoá đơn điện tử that was sent is a legal record: the đợt giao, số lượng and phiếu trả hàng it was made from may not
// change under it. The services that change them call these inside their own transaction. (FAILED attempts are not
// hoá đơn — they are removed with the đợt they were for.)
import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { toDay } from '../../common/text.js';
import { numberKey } from './einvoice.rules.js';

type Db = Pick<Prisma.TransactionClient, '$queryRaw'>;

const LIVE: { status: { notIn: string[] } } = { status: { notIn: ['FAILED', 'VOID'] } };

const label = (r: { templateCode: string; series: string; number: string | null; status: string }) =>
  r.number ? `${r.templateCode}${r.series} số ${r.number}` : `${r.templateCode}${r.series} (đang chờ phát hành)`;

/**
 * Before đợt giao of an đơn are removed (bỏ chốt giao): refused while one of them — or the đơn as a whole — has a hoá
 * đơn sent; FAILED attempts for them are deleted so the đợt can go.
 */
export async function releaseDeliveries(tx: Prisma.TransactionClient, orderId: string, deliveryIds: string[], orderCode: string): Promise<void> {
  if (!deliveryIds.length) return;
  const live = await tx.eInvoice.findFirst({
    where: { orderId, kind: 'ORIGINAL', ...LIVE, OR: [{ deliveryId: { in: deliveryIds } }, { deliveryId: null }] },
    select: { templateCode: true, series: true, number: true, status: true },
  });
  if (live) {
    throw new BadRequestException(
      `Đơn ${orderCode} đã xuất hoá đơn điện tử ${label(live)} cho hàng đã giao — không bỏ chốt giao được. Lập hoá đơn điều chỉnh / thay thế, hoặc ghi phiếu trả hàng.`,
    );
  }
  const batched = await tx.eInvoiceBatchItem.findFirst({ where: { deliveryId: { in: deliveryIds }, isLive: true }, select: { batch: { select: { templateCode: true, series: true, number: true } } } });
  if (batched) {
    const b = batched.batch;
    throw new BadRequestException(`Đơn ${orderCode} nằm trong hoá đơn gộp ${b.templateCode}${b.series} số ${b.number} — gỡ ghi nhận hoá đơn gộp trước khi bỏ chốt giao.`);
  }
  await tx.eInvoice.deleteMany({ where: { deliveryId: { in: deliveryIds }, status: { in: ['FAILED', 'VOID'] } } });
  await tx.eInvoiceBatchItem.deleteMany({ where: { deliveryId: { in: deliveryIds }, isLive: false } });
}

/** A hoá đơn lẻ for a đợt giao (or a whole đơn) is refused while that đợt — or any đợt of the đơn — is in a hoá đơn gộp còn hiệu lực. */
export async function assertNotBatched(db: Pick<Prisma.TransactionClient, 'eInvoiceBatchItem'>, orderId: string, deliveryId: string | null | undefined): Promise<void> {
  const hit = await db.eInvoiceBatchItem.findFirst({
    where: { isLive: true, ...(deliveryId ? { deliveryId } : { orderId }) }, select: { batch: { select: { templateCode: true, series: true, number: true } } },
  });
  if (hit) {
    const b = hit.batch;
    throw new BadRequestException(`Đã nằm trong hoá đơn gộp ${b.templateCode}${b.series} số ${b.number} — muốn xuất hoá đơn lẻ thì gỡ ghi nhận hoá đơn gộp trước.`);
  }
}

/** Before a phiếu trả hàng is huỷ: refused while its hoá đơn điều chỉnh is sent (a huỷ would need another điều chỉnh). */
export async function assertReturnNotInvoiced(tx: Prisma.TransactionClient, returnId: string, returnCode: string): Promise<void> {
  const live = await tx.eInvoice.findFirst({
    where: { returnId, ...LIVE }, select: { templateCode: true, series: true, number: true, status: true },
  });
  if (live) throw new BadRequestException(`${returnCode} đã có hoá đơn điều chỉnh ${label(live)} — không huỷ phiếu trả hàng được.`);
}

/** Như trên, cho phiếu giảm giá / chiết khấu thương mại sau bán. */
export async function assertAllowanceNotInvoiced(tx: Prisma.TransactionClient, allowanceId: string, allowanceCode: string): Promise<void> {
  const live = await tx.eInvoice.findFirst({ where: { allowanceId, ...LIVE }, select: { templateCode: true, series: true, number: true, status: true } });
  if (live) throw new BadRequestException(`${allowanceCode} đã có hoá đơn điều chỉnh ${label(live)} — gỡ ghi nhận hoá đơn điều chỉnh trước khi huỷ phiếu.`);
}

/** Trước khi gỡ hoặc thay thế một hoá đơn (lẻ hay gộp): không được khi đã có hoá đơn điều chỉnh cho nó. */
export async function assertNotAdjusted(tx: Prisma.TransactionClient, ref: { originalId: string } | { originalBatchId: string }, action: string): Promise<void> {
  const live = await tx.eInvoice.findFirst({ where: { ...ref, kind: 'ADJUST', ...LIVE }, select: { templateCode: true, series: true, number: true, status: true } });
  if (live) throw new BadRequestException(`Hoá đơn này đã có hoá đơn điều chỉnh ${label(live)} — không ${action} được.`);
}

/**
 * Serialises every ghi nhận of one số hoá đơn (lẻ or gộp) until the transaction ends: the two tables have their own unique index,
 * so the check across them only holds when both paths take this lock first.
 */
export async function lockInvoiceNumber(tx: Prisma.TransactionClient, templateCode: string, series: string, number: string): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`einvoice-number|${templateCode}|${series}|${numberKey(number)}`}))::text`;
}

/** What already holds this số hoá đơn (a hoá đơn lẻ of an đơn, or a hoá đơn gộp), or null. */
export async function invoiceNumberHolder(db: Db, templateCode: string, series: string, number: string): Promise<string | null> {
  const key = numberKey(number);
  const single = await db.$queryRaw<{ code: string }[]>`
    SELECT o."code" FROM "EInvoice" e JOIN "SalesOrder" o ON o."id" = e."orderId"
    WHERE e."templateCode" = ${templateCode} AND e."series" = ${series} AND ltrim(e."number", '0') = ${key} AND e."status" NOT IN ('FAILED', 'VOID') LIMIT 1`;
  if (single.length) return single[0].code;
  const batch = await db.$queryRaw<{ date: Date }[]>`
    SELECT "date" FROM "EInvoiceBatch" WHERE "templateCode" = ${templateCode} AND "series" = ${series} AND ltrim("number", '0') = ${key} AND "status" = 'ISSUED' LIMIT 1`;
  return batch.length ? `hoá đơn gộp ngày ${toDay(batch[0].date)!.split('-').reverse().join('/')}` : null;
}
