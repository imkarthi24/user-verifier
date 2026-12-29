import type { Pool, RowDataPacket } from 'mysql2/promise';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPool } from '@/server/db/pool';
import { silentLogger } from '@/server/logging/logger';
import { MySqlRateLimiter } from '@/server/repositories/mysql-rate-limiter';
import { FakeClock } from '@/server/shared/clock';
import type { RateLimitConfig } from '@/server/domain/types';
import { cleanUp, insertProvider, insertRow } from './test-rows';

describe('MySqlRateLimiter', () => {
  let clock: FakeClock;
  let limiter: MySqlRateLimiter;
  let providerId: number;

  beforeEach(async () => {
    await cleanUp();
    providerId = await insertProvider('it_vr_p');
    clock = new FakeClock();
    limiter = new MySqlRateLimiter(getPool(), clock, silentLogger);
  });
  afterAll(async () => {
    await cleanUp();
    await getPool().end();
  });

  async function aLimit(limitMax: number, windowSeconds = 60): Promise<RateLimitConfig> {
    const id = await insertRow('provider_rate_limits', { provider_id: providerId, limit_max: limitMax, window_seconds: windowSeconds });
    return { id, limitMax, windowSeconds };
  }
  async function counters(limit: RateLimitConfig) {
    const [rows] = await getPool().query<RowDataPacket[]>(
      'SELECT window_start, request_count FROM rate_limit_counters WHERE provider_rate_limit_id = ? ORDER BY window_start',
      [limit.id],
    );
    return rows.map((r) => [r.window_start.toISOString(), r.request_count]);
  }
  const allowed = async (calls: number, limits: RateLimitConfig[]) =>
    (await Promise.all(Array.from({ length: calls }, () => limiter.tryConsume(limits)))).filter(Boolean).length;

  it('100 parallel calls with a limit of 50 → exactly 50 allowed', async () => {
    const limit = await aLimit(50);
    expect(await allowed(100, [limit])).toBe(50);
    expect(await counters(limit)).toEqual([['2026-01-01T00:00:00.000Z', 50]]);
  });

  it('two limits in parallel: the stricter one wins, and refused calls count against neither', async () => {
    const [day, minute] = [await aLimit(500, 86_400), await aLimit(20)];
    expect(await allowed(60, [minute, day])).toBe(20);
    expect(await counters(day)).toEqual([['2026-01-01T00:00:00.000Z', 20]]);
    expect(await counters(minute)).toEqual([['2026-01-01T00:00:00.000Z', 20]]);
  });

  it('a new window starts at zero, aligned to the clock', async () => {
    const limit = await aLimit(1, 86_400);
    clock.advance(23 * 3_600_000);
    expect(await limiter.tryConsume([limit])).toBe(true);
    expect(await limiter.tryConsume([limit])).toBe(false);
    clock.advance(3_600_000); // midnight UTC
    expect(await limiter.tryConsume([limit])).toBe(true);
    expect(await counters(limit)).toEqual([['2026-01-01T00:00:00.000Z', 1], ['2026-01-02T00:00:00.000Z', 1]]);
  });

  it('isOver only looks', async () => {
    const [a, b] = [await aLimit(2), await aLimit(1)];
    expect(await limiter.isOver([a, b])).toBe(false);
    expect(await counters(a)).toEqual([]);
    await limiter.tryConsume([a, b]);
    expect(await limiter.isOver([a])).toBe(false);
    expect(await limiter.isOver([a, b])).toBe(true);
    clock.advance(60_000);
    expect(await limiter.isOver([a, b])).toBe(false);
  });

  it('no limits → always allowed', async () => {
    expect(await limiter.tryConsume([])).toBe(true);
    expect(await limiter.isOver([])).toBe(false);
  });

  it('a database error → not allowed, and logged', async () => {
    const log = { ...silentLogger, error: vi.fn() };
    const broken = { execute: vi.fn().mockRejectedValue(new Error('db down')) } as unknown as Pool;
    const limit = { id: 1, limitMax: 5, windowSeconds: 60 };
    expect(await new MySqlRateLimiter(broken, clock, log).tryConsume([limit])).toBe(false);
    expect(log.error).toHaveBeenCalledTimes(1);
  });
});
