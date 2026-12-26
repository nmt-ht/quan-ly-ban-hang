/**
 * How long a write may wait for a connection and then run. Prisma's own 2 s and 5 s are counted on the clock, not on the work done:
 * with twenty people on, a phiếu whose queries queued behind a báo cáo was refused half way.
 */
export const TRANSACTION = { maxWait: 10_000, timeout: 30_000 };

/** Postgres would compile (JIT) each long danh sách query again on every run, for longer than the query itself takes. */
export const PG_OPTIONS = '-c jit=off';
