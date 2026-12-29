import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { silentLogger } from '../../logging/logger';
import { FakeClock } from '../../shared/clock';
import { FakeVerifier } from '../providers/fake/fake-verifier';
import { secretName, VendorCredentials } from './vendor-credentials';

const MINUTE = 60_000;
const good = { apiKey: 'S3CRET-A' };

describe('VendorCredentials', () => {
  const read = vi.fn<(name: string) => Promise<string | null>>();
  const log = { ...silentLogger, error: vi.fn() };
  let clock: FakeClock;
  let credentials: VendorCredentials;

  beforeEach(() => {
    vi.resetAllMocks();
    clock = new FakeClock();
    const verifier = Object.assign(new FakeVerifier('verisoul'), { credentialsSchema: z.object({ apiKey: z.string().min(1) }) });
    credentials = new VendorCredentials({ secrets: { get: read }, registry: { get: () => verifier }, clock, log });
  });

  const get = (requester = 'TPSWEB') => credentials.get('verisoul', requester);

  it('reads each requester its own secret', async () => {
    read.mockImplementation(async (name) => JSON.stringify({ apiKey: name }));
    expect(await get('TPSWEB')).toEqual({ apiKey: 'vendor-verisoul-tpsweb' });
    expect(await get('MDFLSS')).toEqual({ apiKey: 'vendor-verisoul-mdflss' });
  });

  it('secret names use only what Key Vault allows', () => {
    expect(secretName('research_defender', 'TPS_REG')).toBe('vendor-research-defender-tps-reg');
  });

  it('caches for 5 minutes, then picks up a changed key', async () => {
    read.mockResolvedValue(JSON.stringify(good));
    await get();
    read.mockResolvedValue('{"apiKey":"new"}');
    clock.advance(5 * MINUTE - 1);
    expect(await get()).toEqual(good);
    expect(read).toHaveBeenCalledTimes(1);
    clock.advance(1);
    expect(await get()).toEqual({ apiKey: 'new' });
  });

  it('parallel requests share one read', async () => {
    read.mockResolvedValue(JSON.stringify(good));
    expect(await Promise.all([get(), get(), get()])).toEqual([good, good, good]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('a missing secret → null and an error log; looked up again after 30 s', async () => {
    read.mockResolvedValue(null);
    expect(await get()).toBeNull();
    expect(await get()).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledTimes(1);

    read.mockResolvedValue(JSON.stringify(good));
    clock.advance(30_000);
    expect(await get()).toEqual(good);
  });

  it('a deleted secret stops being used at the next read', async () => {
    read.mockResolvedValueOnce(JSON.stringify(good)).mockResolvedValue(null);
    await get();
    clock.advance(5 * MINUTE);
    expect(await get()).toBeNull();
  });

  it.each([
    { name: 'the store is down', then: () => Promise.reject(new Error('vault down')) },
    { name: 'the new value is not JSON', then: async () => 'S3CRET-B' },
    { name: 'the new value misses a field', then: async () => '{"apikey":"S3CRET-B"}' },
  ])('$name → uses the last good keys for up to an hour, then none', async ({ then }) => {
    read.mockResolvedValueOnce(JSON.stringify(good)).mockImplementation(then);
    await get();
    clock.advance(59 * MINUTE);
    expect(await get()).toEqual(good);
    clock.advance(MINUTE);
    expect(await get()).toBeNull();
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('S3CRET');
  });

  it('never throws when the first read fails', async () => {
    read.mockRejectedValue(new Error('vault down'));
    expect(await get()).toBeNull();
  });
});
