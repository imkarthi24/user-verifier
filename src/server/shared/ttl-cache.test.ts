import { describe, expect, it, vi } from 'vitest';
import { FakeClock } from './clock';
import { TtlCache } from './ttl-cache';

describe('TtlCache', () => {
  it('returns values until the TTL passes', () => {
    const clock = new FakeClock();
    const cache = new TtlCache<string>(1000, clock);
    cache.set('k', 'v');

    clock.advance(999);
    expect(cache.get('k')).toBe('v');
    clock.advance(1);
    expect(cache.get('k')).toBeUndefined();
  });

  it('getOrLoad loads once per TTL', async () => {
    const clock = new FakeClock();
    const cache = new TtlCache<number>(1000, clock);
    const load = vi.fn(async () => 42);

    expect(await cache.getOrLoad('k', load)).toBe(42);
    expect(await cache.getOrLoad('k', load)).toBe(42);
    expect(load).toHaveBeenCalledTimes(1);

    clock.advance(1000);
    await cache.getOrLoad('k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('caches null (used for rejected API keys)', async () => {
    const cache = new TtlCache<string | null>(1000, new FakeClock());
    const load = vi.fn(async () => null);

    await cache.getOrLoad('k', load);
    await cache.getOrLoad('k', load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('drops the oldest entry when full; setting a key again makes it the newest', () => {
    const cache = new TtlCache<number>(1000, new FakeClock(), 2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 3); // no eviction: the key was already there
    cache.set('c', 4);
    expect([cache.get('a'), cache.get('b'), cache.get('c')]).toEqual([3, undefined, 4]);
  });
});
