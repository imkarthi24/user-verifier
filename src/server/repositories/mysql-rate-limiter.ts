import type { Pool } from 'mysql2/promise';
import type { RateLimiter } from '../domain/ratelimit/rate-limiter';
import type { RateLimitConfig } from '../domain/types';
import type { Clock } from '../shared/clock';
import { NotImplementedError } from '../shared/errors';
import type { Logger } from '../logging/logger';

/**
 * Fixed-window counters in MySQL (rate_limit_counters). Spec: docs/DB-SCHEMA.md §3.C.
 *
 * Per limit, on ONE connection:
 *   INSERT INTO rate_limit_counters (provider_rate_limit_id, window_start, request_count)
 *   VALUES (?, ?, LAST_INSERT_ID(1))
 *   ON DUPLICATE KEY UPDATE request_count = LAST_INSERT_ID(request_count + 1);
 *   SELECT LAST_INSERT_ID();   → the new count; > limitMax means over the limit
 *
 * window_start = floor(clock.nowMs() / 1000 / windowSeconds) * windowSeconds  (UTC, as a DATETIME)
 * On ANY database error: log at ERROR level and return false (the provider is skipped).
 */
export class MySqlRateLimiter implements RateLimiter {
  constructor(
    private readonly pool: Pool,
    private readonly clock: Clock,
    private readonly log: Logger,
  ) {}

  async tryConsume(_limits: RateLimitConfig[]): Promise<boolean> {
    void this.pool;
    void this.clock;
    void this.log;
    // TODO(3c)
    throw new NotImplementedError('MySqlRateLimiter.tryConsume', '3c');
  }

  async isOver(_limits: RateLimitConfig[]): Promise<boolean> {
    // TODO(3c): read-only SELECT of the current windows; never increments.
    throw new NotImplementedError('MySqlRateLimiter.isOver', '3c');
  }
}
