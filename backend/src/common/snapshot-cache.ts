import type { PrismaService } from '../prisma/prisma.service.js';
import { tenantStore } from '../platform/tenant.context.js';

/**
 * Keeps a computed answer for as long as nothing in the database changed. Postgres's own snapshot id is the test: it moves
 * with every committed write, whoever made it, so an answer is never older than the data — công nợ and Tổng quan read
 * every chứng từ, and the same figures are asked for by each open screen's bell every few minutes.
 *
 * Answers are shared between requests: callers must not change them.
 */
export class SnapshotCache<T> {
  private readonly answers = new WeakMap<object, Map<string, { version: string; value: Promise<T> }>>();

  /** `keep`: how many different questions (kỳ, quyền…) are remembered per database. */
  constructor(private readonly keep = 1) {}

  async get(prisma: PrismaService, key: string, compute: () => Promise<T>): Promise<T> {
    // Read before computing: a write landing meanwhile gives the next request another version.
    const [{ version }] = await prisma.$queryRaw<{ version: string }[]>`SELECT pg_current_snapshot()::text AS version`;
    const database = tenantStore()?.client ?? prisma;
    let mine = this.answers.get(database);
    if (!mine) this.answers.set(database, (mine = new Map()));
    const hit = mine.get(key);
    if (hit?.version === version) return hit.value;
    const value = compute();
    mine.delete(key);
    mine.set(key, { version, value });
    if (mine.size > this.keep) mine.delete(mine.keys().next().value!);
    value.catch(() => { if (mine.get(key)?.value === value) mine.delete(key); });
    return value;
  }
}
