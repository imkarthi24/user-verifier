import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ query: vi.fn(), error: vi.fn() }));
vi.mock('@/server/db/pool', () => ({ getPool: () => ({ query: fake.query }) }));
vi.mock('@/server/logging/pino-logger', () => ({ getRootLogger: () => ({ error: fake.error }) }));

import { GET } from '@/app/health/route';

const get = () => GET(new Request('http://localhost/health'), undefined);

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
});
afterEach(() => void vi.useRealTimers());

describe('GET /health', () => {
  it('200 when the database answers', async () => {
    fake.query.mockResolvedValue([]);
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('503 when the database is unreachable; the reason is in the log, not in the answer', async () => {
    const err = new Error('connect ECONNREFUSED 10.0.0.5');
    fake.query.mockRejectedValue(err);
    const res = await get();
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain('10.0.0.5');
    expect(fake.error).toHaveBeenCalledWith({ err }, expect.any(String));
  });

  it('503 after 2 s when the database never answers', async () => {
    fake.query.mockReturnValue(new Promise(() => {}));
    const res = get();
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await res).status).toBe(503);
  });
});
