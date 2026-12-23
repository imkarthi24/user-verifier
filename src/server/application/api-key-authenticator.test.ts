import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Requester } from '../domain/types';
import { silentLogger } from '../logging/logger';
import type { ApiKeyRow, RequesterRow } from '../repositories/config-repository';
import { FakeClock } from '../shared/clock';
import { UnauthorizedError } from '../shared/errors';
import { TtlCache } from '../shared/ttl-cache';
import { aRequester } from '../testing/builders';
import { ApiKeyAuthenticator } from './api-key-authenticator';

const KEY = 'abcdefgh-the-secret-part';
const HASH = createHash('sha256').update(KEY).digest('hex');

describe('ApiKeyAuthenticator', () => {
  const log = { ...silentLogger, warn: vi.fn(), error: vi.fn() };
  const repo = {
    findApiKey: vi.fn<(hash: string) => Promise<{ key: ApiKeyRow; requester: RequesterRow } | null>>(),
    touchApiKey: vi.fn<(id: number, at: Date) => Promise<void>>(),
  };
  let clock: FakeClock;
  let auth: ApiKeyAuthenticator;

  /** What the database holds for KEY. */
  function stored(key: Partial<ApiKeyRow> = {}, requester: Partial<RequesterRow> = {}): void {
    const row = {
      key: { id: 5, isActive: true, expiresAt: null, lastUsedAt: null, ...key },
      requester: { ...aRequester(), isActive: true, ...requester },
    };
    repo.findApiKey.mockImplementation(async (hash) => (hash === HASH ? row : null));
  }
  const inMs = (ms: number) => new Date(clock.nowMs() + ms);

  beforeEach(() => {
    vi.resetAllMocks();
    repo.touchApiKey.mockResolvedValue();
    clock = new FakeClock();
    auth = new ApiKeyAuthenticator({ repo, cache: new TtlCache<Requester | null>(60_000, clock), clock, log });
    stored();
  });

  it('returns the requester for a valid key', async () => {
    expect(await auth.authenticate(`Bearer ${KEY}`)).toEqual(aRequester());
  });

  it.each([null, '', KEY, `Basic ${KEY}`, 'Bearer', 'Bearer ', 'Bearer two words'])(
    'rejects the header %j without a lookup',
    async (header) => {
      await expect(auth.authenticate(header)).rejects.toBeInstanceOf(UnauthorizedError);
      expect(repo.findApiKey).not.toHaveBeenCalled();
    },
  );

  it.each([
    { reason: 'unknown key', arrange: () => repo.findApiKey.mockResolvedValue(null) },
    { reason: 'key inactive', arrange: () => stored({ isActive: false }) },
    { reason: 'key expired', arrange: () => stored({ expiresAt: inMs(0) }) },
    { reason: 'requester inactive', arrange: () => stored({}, { isActive: false }) },
  ])('rejects: $reason. Same answer for all; the reason is only logged', async ({ reason, arrange }) => {
    arrange();
    const err = await auth.authenticate(`Bearer ${KEY}`).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(UnauthorizedError);
    expect((err as Error).message).toBe('Invalid API key');
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ reason, keyPrefix: 'abcdefgh' }), expect.any(String));
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('secret-part');
    expect(repo.touchApiKey).not.toHaveBeenCalled();
  });

  it('accepts a key that has not expired yet', async () => {
    stored({ expiresAt: inMs(1) });
    await expect(auth.authenticate(`Bearer ${KEY}`)).resolves.toBeDefined();
  });

  it('caches for 60 s, so a revoked key stops working after at most that long', async () => {
    await auth.authenticate(`Bearer ${KEY}`);
    stored({ isActive: false });

    clock.advance(59_999);
    await expect(auth.authenticate(`Bearer ${KEY}`)).resolves.toBeDefined();
    expect(repo.findApiKey).toHaveBeenCalledTimes(1);

    clock.advance(1);
    await expect(auth.authenticate(`Bearer ${KEY}`)).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('caches rejections too', async () => {
    for (let i = 0; i < 3; i++) await auth.authenticate('Bearer wrong').catch(() => {});
    expect(repo.findApiKey).toHaveBeenCalledTimes(1);
  });

  it('a database error is not a rejection, and is not cached', async () => {
    repo.findApiKey.mockRejectedValueOnce(new Error('db down'));
    await expect(auth.authenticate(`Bearer ${KEY}`)).rejects.toThrow('db down');
    await expect(auth.authenticate(`Bearer ${KEY}`)).resolves.toBeDefined();
  });

  describe('last_used_at', () => {
    it('is updated at most once a minute', async () => {
      await auth.authenticate(`Bearer ${KEY}`);
      await auth.authenticate(`Bearer ${KEY}`);
      expect(repo.touchApiKey.mock.calls).toEqual([[5, clock.now()]]);

      clock.advance(60_000);
      await auth.authenticate(`Bearer ${KEY}`);
      expect(repo.touchApiKey).toHaveBeenCalledTimes(2);
    });

    it('is not updated when another instance did so less than a minute ago', async () => {
      stored({ lastUsedAt: inMs(-59_999) });
      await auth.authenticate(`Bearer ${KEY}`);
      expect(repo.touchApiKey).not.toHaveBeenCalled();
    });

    it('does not delay or fail the request', async () => {
      repo.touchApiKey.mockRejectedValue(new Error('db down'));
      await expect(auth.authenticate(`Bearer ${KEY}`)).resolves.toBeDefined();
      await vi.waitFor(() => expect(log.error).toHaveBeenCalledTimes(1));

      clock.advance(60_000);
      repo.touchApiKey.mockReturnValue(new Promise(() => {})); // never finishes
      await expect(auth.authenticate(`Bearer ${KEY}`)).resolves.toBeDefined();
    });
  });
});
