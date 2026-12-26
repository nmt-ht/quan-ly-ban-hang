import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Rows of a query that reads a whole table (danh sách, công nợ, báo cáo), put together as JSON by Postgres. Decoding tens of
 * thousands of Decimal and Date objects row by row keeps the server from answering anyone else for seconds; one JSON.parse
 * takes a few dozen milliseconds. numeric arrives as a number, a `date` column as YYYY-MM-DD.
 */
export async function jsonRows<T>(db: Prisma.TransactionClient | PrismaService, query: Prisma.Sql): Promise<T[]> {
  const [{ rows }] = await db.$queryRaw<{ rows: string }[]>`SELECT coalesce(json_agg(t), '[]')::text AS rows FROM (${query}) t`;
  return JSON.parse(rows) as T[];
}
