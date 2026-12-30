import { describe, expect, it, vi } from 'vitest';
import { ResearchDefenderVerifier } from '../domain/providers/research-defender/research-defender-verifier';
import { VerisoulVerifier } from '../domain/providers/verisoul/verisoul-verifier';
import type { Credentials, ProviderPlan } from '../domain/types';
import { VerifierRegistry } from '../domain/verifier/verifier-registry';
import { silentLogger } from '../logging/logger';
import { FakeClock } from '../shared/clock';
import { UnknownMarketError } from '../shared/errors';
import { adapterDeps } from '../testing/adapter-setup';
import { aPlan, aPolicy, aRequester } from '../testing/builders';
import { SdkScriptService } from './sdk-script-service';

const KEYS: Record<string, Credentials> = {
  verisoul: { apiKey: 'SECRET-V', projectId: 'project-1' },
  research_defender: { publishableKey: 'publishable-1', privateKey: 'SECRET-RD' },
};
const both = [aPlan({ code: 'research_defender' }), aPlan({ code: 'verisoul', mode: 'SHADOW' })];

function setup(plans: ProviderPlan[] = both) {
  const { deps } = adapterDeps({ status: 200, body: '{}' });
  const registry = new VerifierRegistry(); // the real adapters: what they expose is what gets published
  registry.register(new VerisoulVerifier({ apiUrl: 'https://api.verisoul.test', sdkHost: 'js.verisoul.test' }, deps));
  registry.register(new ResearchDefenderVerifier({ env: 'staging' }, deps));

  const configRepo = { findRequesterByCode: vi.fn(async (code: string) => ({ ...aRequester({ code }), isActive: true })) };
  const policy = { resolve: vi.fn(async () => aPolicy(plans)) };
  const credentials = { get: vi.fn(async (code: string): Promise<Credentials | null> => KEYS[code] ?? null) };
  const clock = new FakeClock();
  const log = { ...silentLogger, warn: vi.fn(), error: vi.fn(), child: () => log };
  const service = new SdkScriptService({ configRepo, policy, credentials, registry, publicBaseUrl: 'https://verify.example.test', clock, log });
  return { service, configRepo, policy, credentials, clock, log };
}

/** The script must always parse, and always define UserVerifier. */
function providersIn(source: string): string[] {
  const window = new EventTarget() as EventTarget & { UserVerifier?: { run: unknown } };
  new Function('window', source)(window);
  expect(window.UserVerifier?.run).toBeTypeOf('function');
  return Object.keys(KEYS).filter((code) => source.includes(`"${code}": {`));
}

describe('SdkScriptService', () => {
  it('contains ENFORCE and SHADOW providers with their public values, and no secret', async () => {
    const { service, policy } = setup();
    const { source, cacheable } = await service.getScript('TPSWEB', 'IN');
    expect(providersIn(source)).toEqual(['verisoul', 'research_defender']);
    for (const value of ['https://verify.example.test/v1/verify', 'project-1', 'publishable-1']) expect(source).toContain(value);
    expect(source).not.toContain('SECRET');
    expect(cacheable).toBe(true);
    expect(policy.resolve).toHaveBeenCalledWith(expect.objectContaining({ code: 'TPSWEB' }), 'IN');
  });

  it('leaves out providers the policy does not run, and those without vendor keys', async () => {
    expect(providersIn((await setup([both[1]!]).service.getScript('TPSWEB', 'IN')).source)).toEqual(['verisoul']);

    const { service, credentials } = setup();
    credentials.get.mockImplementation(async (code) => (code === 'verisoul' ? null : KEYS[code]!));
    expect(providersIn((await service.getScript('TPSWEB', 'IN')).source)).toEqual(['research_defender']);
  });

  it('works without providers for an unknown or inactive requester and a deactivated market, with a warning', async () => {
    const unknown = setup();
    unknown.configRepo.findRequesterByCode.mockResolvedValue(null as never);
    const inactive = setup();
    inactive.configRepo.findRequesterByCode.mockResolvedValue({ ...aRequester(), isActive: false });
    const deactivated = setup();
    deactivated.policy.resolve.mockRejectedValue(new UnknownMarketError('Market "IN" is not active'));

    for (const { service, log } of [unknown, inactive, deactivated]) {
      const { source, cacheable } = await service.getScript('TPSWEB', 'IN');
      expect(providersIn(source)).toEqual([]);
      expect(cacheable).toBe(true);
      expect(log.warn).toHaveBeenCalledOnce();
      expect(log.error).not.toHaveBeenCalled();
    }
  });

  it.each([['', ''], ['TPSWEB', 'INDIA'], ["x'); alert(1); ('", 'IN'], ['A'.repeat(51), 'IN']])(
    'malformed input (%s, %s) gets a working script without a database read', async (requester, market) => {
      const { service, configRepo } = setup();
      expect(providersIn((await service.getScript(requester, market)).source)).toEqual([]);
      expect(configRepo.findRequesterByCode).not.toHaveBeenCalled();
    });

  it('builds once for parallel requests, and again after 30 s', async () => {
    const { service, configRepo, clock } = setup();
    const scripts = await Promise.all(Array.from({ length: 20 }, () => service.getScript('TPSWEB', 'IN')));
    expect(new Set(scripts.map((s) => s.etag)).size).toBe(1);
    clock.advance(29_999);
    await service.getScript('TPSWEB', 'IN');
    expect(configRepo.findRequesterByCode).toHaveBeenCalledTimes(1);
    clock.advance(1);
    await service.getScript('TPSWEB', 'IN');
    expect(configRepo.findRequesterByCode).toHaveBeenCalledTimes(2);
  });

  it('the ETag changes only when the script does', async () => {
    const { service, policy, clock } = setup();
    const first = await service.getScript('TPSWEB', 'IN');
    clock.advance(30_000);
    expect((await service.getScript('TPSWEB', 'IN')).etag).toBe(first.etag);
    clock.advance(30_000);
    policy.resolve.mockResolvedValue(aPolicy([both[1]!]));
    expect((await service.getScript('TPSWEB', 'IN')).etag).not.toBe(first.etag);
  });

  it('keeps the last good script while the database is down', async () => {
    const { service, configRepo, clock, log } = setup();
    const good = await service.getScript('TPSWEB', 'IN');
    configRepo.findRequesterByCode.mockRejectedValue(new Error('db down'));
    clock.advance(30_000);
    expect(await service.getScript('TPSWEB', 'IN')).toEqual(good);
    expect(log.error).toHaveBeenCalledOnce();
  });

  it('a database that never answers counts as down after 3 s', async () => {
    const { service, configRepo } = setup();
    configRepo.findRequesterByCode.mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers();
    try {
      const script = service.getScript('TPSWEB', 'IN');
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await script).toMatchObject({ cacheable: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it('with no good script yet, sends one without providers that nobody caches, and retries after 5 s', async () => {
    const { service, configRepo, clock } = setup();
    configRepo.findRequesterByCode.mockRejectedValueOnce(new Error('db down'));
    const { source, cacheable } = await service.getScript('TPSWEB', 'IN');
    expect(providersIn(source)).toEqual([]);
    expect(cacheable).toBe(false);
    clock.advance(5_000);
    expect(providersIn((await service.getScript('TPSWEB', 'IN')).source)).toHaveLength(2);
  });
});
