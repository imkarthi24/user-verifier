import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db/pool';
import type { RateLimiter } from '../domain/ratelimit/rate-limiter';
import type { RateLimitConfig } from '../domain/types';
import type { Logger } from '../logging/logger';
import type { Clock } from '../shared/clock';

const MAX_ATTEMPTS = 3; // MySQL may pick us as a deadlock victim; trying again is the documented remedy

/** Thrown inside the transaction to undo the counters that were already raised. */
class LimitReached extends Error {}

/**
 * Fixed-window counters in MySQL (rate_limit_counters), shared by all requesters. Spec: docs/DB-SCHEMA.md §3.C.
 * Windows are aligned to the clock: a daily limit resets at 00:00 UTC.
 */
export class MySqlRateLimiter implements RateLimiter {
  constructor(
    private readonly pool: Pool,
    private readonly clock: Clock,
    private readonly log: Logger,
  ) {}

  /** Counts against every limit or none. On a database error: logs it and returns false (the provider is skipped). */
  async tryConsume(limits: RateLimitConfig[]): Promise<boolean> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.consumeAll(limits);
      } catch (err) {
        if (attempt < MAX_ATTEMPTS && (err as { code?: string }).code === 'ER_LOCK_DEADLOCK') continue;
        this.log.error({ err }, 'rate limit counters could not be updated; provider skipped');
        return false;
      }
    }
  }

  /** Throws on a database error, so that the caller can keep what it had. */
  async isOver(limits: RateLimitConfig[]): Promise<boolean> {
    if (limits.length === 0) return false;
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT provider_rate_limit_id AS id, request_count
         FROM rate_limit_counters
        WHERE (provider_rate_limit_id, window_start) IN (?)`,
      [limits.map((limit) => [limit.id, this.windowStart(limit)])],
    );
    const counts = new Map(rows.map((row) => [row.id, row.request_count]));
    return limits.some((limit) => (counts.get(limit.id) ?? 0) >= limit.limitMax);
  }

  private async consumeAll(limits: RateLimitConfig[]): Promise<boolean> {
    const [first, ...rest] = limits;
    if (!first) return true;
    if (rest.length === 0) return this.increment(this.pool, first); // one statement, no transaction needed

    try {
      await withTransaction(this.pool, async (conn) => {
        // Always in the same order, so that parallel requests don't deadlock.
        for (const limit of [...limits].sort((a, b) => a.id - b.id)) {
          if (!(await this.increment(conn, limit))) throw new LimitReached();
        }
      });
      return true;
    } catch (err) {
      if (err instanceof LimitReached) return false;
      throw err;
    }
  }

  /**
   * Atomic: checks and raises the counter in one statement. LAST_INSERT_ID(x) makes x the statement's
   * insertId: the new count, or 0 when the limit was already reached and the counter is left as it is.
   */
  private async increment(db: Pick<Pool | PoolConnection, 'execute'>, limit: RateLimitConfig): Promise<boolean> {
    const [result] = await db.execute<ResultSetHeader>(
      `INSERT INTO rate_limit_counters (provider_rate_limit_id, window_start, request_count)
       VALUES (?, ?, LAST_INSERT_ID(1))
       ON DUPLICATE KEY UPDATE request_count =
         IF(request_count < ?, LAST_INSERT_ID(request_count + 1), request_count + LAST_INSERT_ID(0))`,
      [limit.id, this.windowStart(limit), limit.limitMax],
    );
    return result.insertId > 0;
  }

  private windowStart({ windowSeconds }: RateLimitConfig): Date {
    const windowMs = windowSeconds * 1000;
    return new Date(Math.floor(this.clock.nowMs() / windowMs) * windowMs);
  }
}
