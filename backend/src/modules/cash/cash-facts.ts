// Phiếu thu chi chưa huỷ as công nợ and báo cáo compute from them: plain numbers and days.
import { PartnerType, Prisma, VoucherKind } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { groupBy } from '../../common/group-by.js';
import { jsonRows } from '../../common/json-rows.js';

export interface CashFacts {
  id: string;
  code: string;
  date: string;
  kind: VoucherKind;
  category: string;
  partnerType: PartnerType;
  partnerId: string | null;
  accountId: string;
  amount: number;
  description: string | null;
  allocations: { ref: string; amount: number }[];
}

export async function cashFacts(db: Prisma.TransactionClient | PrismaService, pick: { partnerType?: PartnerType; partnerId?: string } = {}): Promise<CashFacts[]> {
  const where = Prisma.sql`NOT v."isCancelled"
    ${pick.partnerType ? Prisma.sql`AND v."partnerType" = ${pick.partnerType}::"PartnerType"` : Prisma.empty}
    ${pick.partnerId ? Prisma.sql`AND ${pick.partnerId} IN (v."customerId", v."supplierId")` : Prisma.empty}`;
  const [vouchers, allocations] = await Promise.all([
    jsonRows<Omit<CashFacts, 'allocations'>>(db, Prisma.sql`
      SELECT v."id", v."code", to_char(v."date", 'YYYY-MM-DD') AS "date", v."kind", v."category", v."partnerType", coalesce(v."customerId", v."supplierId") AS "partnerId",
        v."accountId", v."amount", v."description"
      FROM "CashVoucher" v WHERE ${where} ORDER BY v."date" DESC, v."code" DESC`),
    jsonRows<{ voucherId: string; ref: string; amount: number }>(db, Prisma.sql`
      SELECT a."voucherId", a."ref", a."amount" FROM "CashAllocation" a JOIN "CashVoucher" v ON v."id" = a."voucherId" WHERE ${where}`),
  ]);
  const of = groupBy(allocations, (a) => a.voucherId);
  return vouchers.map((v) => ({ ...v, allocations: of.get(v.id) ?? [] }));
}
