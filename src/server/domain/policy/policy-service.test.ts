import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PolicyRow, RateLimitRow } from '../../repositories/config-repository';
import { silentLogger } from '../../logging/logger';
import { FakeClock } from '../../shared/clock';
import { UnknownMarketError } from '../../shared/errors';
import { TtlCache } from '../../shared/ttl-cache';
import { aRequester } from '../../testing/builders';
import { defaultChecks } from '../decision/checks/default-checks';
import type { ResolvedPolicy } from '../types';
import { PolicyService } from './policy-service';

const VERISOUL = 1;
const RD = 2;
const countries: Record<string, { id: number; isActive: boolean }> = {
  ZZ: { id: 1, isActive: true },
  IN: { id: 3, isActive: true },
  US: { id: 2, isActive: true },
  FR: { id: 9, isActive: false },
};

function aRow(overrides: Partial<PolicyRow> = {}): PolicyRow {
  const countryIso = overrides.countryIso ?? 'ZZ';
  return {
    countryIso,
    countryId: countries[countryIso]!.id,
    providerId: VERISOUL,
    providerCode: overrides.providerId === RD ? 'research_defender' : 'verisoul',
    providerIsActive: true,
    mode: 'ENFORCE',
    checks: [{ type: 'DUPLICATE', params: {} }],
    version: 1,
    timeoutMs: 5000,
    maxRetries: 1,
    onError: 'VALID',
    ...overrides,
  };
}

describe('PolicyService.resolve', () => {
  const requester = aRequester();
  const log = { ...silentLogger, warn: vi.fn(), error: vi.fn() };
  let clock: FakeClock;
  let policies: PolicyRow[];
  let limits: RateLimitRow[];

  // Filters like the SQL does, so passing the wrong arguments fails the test.
  const repo = {
    findCountry: vi.fn(async (iso: string) => countries[iso] ?? null),
    loadPolicyRows: vi.fn(async (_requesterId: number, isoCodes: string[]) =>
      policies.filter((p) => isoCodes.includes(p.countryIso)),
    ),
    loadRateLimits: vi.fn(async (ids: number[]) => limits.filter((l) => ids.includes(l.providerId))),
  };
  let service: PolicyService;

  beforeEach(() => {
    vi.clearAllMocks();
    clock = new FakeClock();
    policies = [aRow()];
    limits = [];
    service = new PolicyService({ repo, checks: defaultChecks, cache: new TtlCache<ResolvedPolicy>(30_000, clock), log });
  });

  it('builds the full plan: settings, checks in order, and rate limits', async () => {
    const checks = [
      { type: 'SCORE', params: { direction: 'AT_LEAST', cap: 75 } },
      { type: 'DUPLICATE', params: {} },
    ];
    policies = [aRow({ checks, version: 4 })];
    limits = [
      { id: 7, providerId: VERISOUL, limitMax: 100, windowSeconds: 60 },
      { id: 8, providerId: RD, limitMax: 5, windowSeconds: 60 },
    ];

    expect(await service.resolve(requester, 'IN')).toEqual({
      countryId: countries.IN!.id,
      plans: [
        {
          providerId: VERISOUL,
          code: 'verisoul',
          mode: 'ENFORCE',
          timeoutMs: 5000,
          maxRetries: 1,
          onError: 'VALID',
          checks,
          rateLimits: [{ id: 7, limitMax: 100, windowSeconds: 60 }],
          policyVersion: 4,
        },
      ],
      snapshot: [{ provider: 'verisoul', mode: 'ENFORCE', version: 4 }],
    });
  });

  describe('market row vs ZZ row', () => {
    const zz = aRow({ mode: 'SHADOW' });
    const own = aRow({ countryIso: 'IN', mode: 'ENFORCE', version: 5 });

    it.each([
      { name: 'ZZ row first', rows: [zz, own] },
      { name: 'market row first', rows: [own, zz] },
    ])('the market row wins ($name)', async ({ rows }) => {
      policies = rows;
      const { plans } = await service.resolve(requester, 'IN');
      expect(plans).toMatchObject([{ mode: 'ENFORCE', policyVersion: 5 }]);
    });

    it('is decided per provider: one can come from the market and another from ZZ', async () => {
      policies = [zz, own, aRow({ providerId: RD, mode: 'SHADOW', version: 2 })];
      const { snapshot } = await service.resolve(requester, 'IN');
      expect(snapshot).toEqual([
        { provider: 'verisoul', mode: 'ENFORCE', version: 5 },
        { provider: 'research_defender', mode: 'SHADOW', version: 2 },
      ]);
    });

    it('a market can switch off a provider that ZZ enforces', async () => {
      policies = [aRow(), aRow({ countryIso: 'IN', mode: 'OFF', version: 2 })];
      const { plans, snapshot } = await service.resolve(requester, 'IN');
      expect(plans).toEqual([]);
      expect(snapshot).toEqual([{ provider: 'verisoul', mode: 'OFF', version: 2 }]);
    });

    it('ZZ applies when the market has no row of its own', async () => {
      policies = [zz, own];
      const policy = await service.resolve(requester, 'US');
      expect(policy.countryId).toBe(countries.US!.id);
      expect(policy.plans).toMatchObject([{ mode: 'SHADOW' }]);
    });
  });

  it('checks come from the policy that applies, so they can differ per market', async () => {
    const score = (cap: number) => [{ type: 'SCORE', params: { direction: 'AT_LEAST', cap } }];
    policies = [aRow({ checks: score(75) }), aRow({ countryIso: 'IN', checks: score(25) })];
    expect((await service.resolve(requester, 'IN')).plans[0]!.checks).toEqual(score(25));
    expect((await service.resolve(requester, 'US')).plans[0]!.checks).toEqual(score(75));
  });

  it('a market we do not have uses the ZZ policies, and is logged', async () => {
    policies = [aRow({ mode: 'ENFORCE' })];
    const policy = await service.resolve(requester, 'BR');
    expect(policy.countryId).toBe(countries.ZZ!.id);
    expect(policy.plans).toMatchObject([{ code: 'verisoul', mode: 'ENFORCE' }]);
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ market: 'BR' }), expect.any(String));
  });

  it('a deactivated market throws UnknownMarketError', async () => {
    await expect(service.resolve(requester, 'FR')).rejects.toBeInstanceOf(UnknownMarketError);
  });

  it('no policy rows → nothing to run', async () => {
    policies = [];
    expect(await service.resolve(requester, 'IN')).toEqual({ countryId: countries.IN!.id, plans: [], snapshot: [] });
  });

  it('leaves out an inactive provider completely', async () => {
    policies = [aRow({ providerIsActive: false })];
    expect(await service.resolve(requester, 'IN')).toMatchObject({ plans: [], snapshot: [] });
  });

  const duplicate = { type: 'DUPLICATE', params: {} };
  it.each([
    { name: 'invalid params', checks: [duplicate, { type: 'SCORE', params: { direction: 'UP', cap: 75 } }] },
    { name: 'missing params', checks: [duplicate, { type: 'SCORE' }] },
    { name: 'an unknown check type', checks: [duplicate, { type: 'MAGIC', params: {} }] },
    { name: 'a check type that is an Object.prototype name', checks: [{ type: 'constructor', params: {} }] },
    { name: 'a misspelled key', checks: [{ type: 'DUPLICATE', param: {} }] },
    { name: 'no checks', checks: [] },
    { name: 'not a list', checks: duplicate },
  ])('$name → that provider is treated as OFF and logged; others still run', async ({ checks }) => {
    policies = [aRow({ checks }), aRow({ providerId: RD })];

    const { plans, snapshot } = await service.resolve(requester, 'IN');

    expect(plans.map((p) => p.code)).toEqual(['research_defender']);
    expect(snapshot).toEqual([
      { provider: 'verisoul', mode: 'OFF', version: 1 },
      { provider: 'research_defender', mode: 'ENFORCE', version: 1 },
    ]);
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  describe('cache', () => {
    it('is used for 30 s, then the policy is loaded again', async () => {
      await service.resolve(requester, 'IN');
      policies = [aRow({ mode: 'SHADOW' })];

      clock.advance(29_999);
      expect((await service.resolve(requester, 'IN')).plans[0]!.mode).toBe('ENFORCE');
      expect(repo.loadPolicyRows).toHaveBeenCalledTimes(1);

      clock.advance(1);
      expect((await service.resolve(requester, 'IN')).plans[0]!.mode).toBe('SHADOW');
    });

    it('is separate per requester and per market', async () => {
      await service.resolve(requester, 'IN');
      await service.resolve(requester, 'US');
      await service.resolve(aRequester({ id: 2 }), 'IN');
      expect(repo.loadPolicyRows.mock.calls).toEqual([
        [1, ['IN', 'ZZ']],
        [1, ['US', 'ZZ']],
        [2, ['IN', 'ZZ']],
      ]);
    });

    it('does not keep failures', async () => {
      repo.loadPolicyRows.mockRejectedValueOnce(new Error('db down'));
      await expect(service.resolve(requester, 'IN')).rejects.toThrow('db down');
      expect((await service.resolve(requester, 'IN')).plans).toHaveLength(1);
    });
  });
});
