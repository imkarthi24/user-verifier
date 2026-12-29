import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Check } from '../domain/decision/checks/check';
import { defaultChecks } from '../domain/decision/checks/default-checks';
import { DecisionEngine } from '../domain/decision/decision-engine';
import { Orchestrator } from '../domain/orchestrator/orchestrator';
import { FakeVerifier } from '../domain/providers/fake/fake-verifier';
import { VerifierRegistry } from '../domain/verifier/verifier-registry';
import type { RateLimiter } from '../domain/ratelimit/rate-limiter';
import type { CompletedVerification, ProviderPlan, NewVerification, VerificationInput } from '../domain/types';
import { FakeClock } from '../shared/clock';
import { silentLogger } from '../logging/logger';
import { aPlan, aPolicy, aRequester, anInput } from '../testing/builders';
import { VerificationService } from './verification-service';

/**
 * End-to-end through the real pipeline (Orchestrator, VerifierRegistry, DecisionEngine) with fakes at the edges:
 * policy, rate limiter, repository, providers. Proves the wiring for build step 1.
 */

// A stand-in SCORE check (the real ScoreCheck is build step 2a): passes when score ≥ params.min.
const minScoreCheck: Check<{ min: number }> = {
  type: 'SCORE',
  paramsSchema: z.object({ min: z.number() }),
  run: (result, _input, params) =>
    result.score === undefined
      ? { type: 'SCORE', passed: true, skipped: true }
      : { type: 'SCORE', passed: result.score >= params.min, skipped: false, reason: 'SCORE_BELOW_THRESHOLD' },
};
const minScore = (min: number) => [{ type: 'SCORE' as const, params: { min } }];

function setup(opts: {
  plans: ProviderPlan[];
  verifiers: FakeVerifier[];
  rateLimitAllows?: boolean;
  createFails?: boolean;
  completeFails?: boolean;
  noKeysFor?: string;
}) {
  const registry = new VerifierRegistry();
  opts.verifiers.forEach((v) => registry.register(v));
  const created: NewVerification[] = [];
  const saved: CompletedVerification[] = [];
  const rateLimiter: RateLimiter = {
    tryConsume: vi.fn(async () => opts.rateLimitAllows ?? true),
    isOver: vi.fn(async () => false),
  };
  const service = new VerificationService({
    policy: { resolve: vi.fn(async () => aPolicy(opts.plans)) },
    credentials: { get: async (provider, req) => (provider === opts.noKeysFor ? null : { key: `${provider}-${req}` }) },
    rateLimiter,
    orchestrator: new Orchestrator(registry, silentLogger),
    engine: new DecisionEngine({ ...defaultChecks, SCORE: minScoreCheck }),
    repo: {
      create: vi.fn(async (row: NewVerification) => {
        if (opts.createFails) throw new Error('db down');
        created.push(row);
      }),
      claim: vi.fn(async () => ({ id: '42', requester: aRequester(), input: created[0]!.input })),
      complete: vi.fn(async (id: string, row: CompletedVerification) => {
        expect(id).toBe('42');
        if (opts.completeFails) throw new Error('db down');
        saved.push(row);
      }),
      findByPublicId: vi.fn(async () => null),
    },
    ids: { ulid: () => '01TESTULID0000000000000000' },
    clock: new FakeClock(),
    log: silentLogger,
  });
  return { service, created, saved, rateLimiter };
}

describe('VerificationService (pipeline wiring)', () => {
  it('returns VALID when the ENFORCE provider passes, and saves the request', async () => {
    const verisoul = new FakeVerifier('verisoul', { score: 80, country: 'IN' });
    const { service, created, saved } = setup({ plans: [aPlan({ checks: minScore(60) })], verifiers: [verisoul] });

    const res = await service.verify(aRequester(), anInput());

    expect(res).toMatchObject({
      verificationId: '01TESTULID0000000000000000',
      decision: 'VALID',
      reasons: [],
      country: 'IN',
      providers: [{ provider: 'verisoul', mode: 'ENFORCE', status: 'OK', decision: 'VALID', score: 80 }],
    });
    expect(created).toEqual([
      {
        publicId: '01TESTULID0000000000000000',
        requesterId: 1,
        input: { market: 'IN', platform: 'WEB', geoLock: false }, // no tokens, ip or user agent
        createdAt: new Date('2026-01-01T00:00:00Z'),
        expiresAt: new Date('2026-01-01T00:05:00Z'),
      },
    ]);
    expect(saved).toMatchObject([{ outcome: { decision: 'VALID' }, policySnapshot: [{ provider: 'verisoul' }] }]);
    expect(verisoul.calls[0]?.ctx.clientData).toEqual({ sessionId: 'ses-v' });
    expect(verisoul.calls[0]?.ctx).toMatchObject({ requesterCode: 'TPSWEB', credentials: { key: 'verisoul-TPSWEB' } });
  });

  it('returns INVALID with a provider-prefixed reason when an ENFORCE provider fails a check', async () => {
    const { service } = setup({
      plans: [aPlan({ checks: minScore(60) })],
      verifiers: [new FakeVerifier('verisoul', { score: 52 })],
    });

    const res = await service.verify(aRequester(), anInput());

    expect(res.decision).toBe('INVALID');
    expect(res.reasons).toEqual(['verisoul:SCORE_BELOW_THRESHOLD']);
  });

  it('ignores a failing SHADOW provider for the final decision', async () => {
    const { service } = setup({
      plans: [
        aPlan({ code: 'research_defender', mode: 'ENFORCE' }),
        aPlan({ code: 'verisoul', mode: 'SHADOW', checks: minScore(60) }),
      ],
      verifiers: [new FakeVerifier('research_defender'), new FakeVerifier('verisoul', { score: 10 })],
    });

    const res = await service.verify(aRequester(), anInput());

    expect(res.decision).toBe('VALID');
    expect(res.reasons).toEqual([]);
    expect(res.providers.find((p) => p.provider === 'verisoul')).toMatchObject({ mode: 'SHADOW', decision: 'INVALID' });
  });

  it('fails open when the ENFORCE provider errors', async () => {
    const { service } = setup({
      plans: [aPlan({ checks: minScore(60) })],
      verifiers: [new FakeVerifier('verisoul', { status: 'TIMEOUT' })],
    });

    const res = await service.verify(aRequester(), anInput());

    expect(res.decision).toBe('VALID');
    expect(res.providers[0]).toMatchObject({ status: 'TIMEOUT', decision: 'VALID' });
  });

  it('fails open when a verifier throws (a bug), recording it as ERROR', async () => {
    const broken = new FakeVerifier('verisoul', () => {
      throw new Error('boom');
    });
    const { service } = setup({ plans: [aPlan({ checks: minScore(60) })], verifiers: [broken] });

    const res = await service.verify(aRequester(), anInput());

    expect(res.decision).toBe('VALID');
    expect(res.providers[0]?.status).toBe('ERROR');
  });

  it.each<{ name: string; tokens: VerificationInput['tokens'] }>([
    { name: 'no token', tokens: {} },
    { name: 'an empty token object', tokens: { verisoul: {} } },
  ])('skips a provider with $name without spending rate-limit quota', async ({ tokens }) => {
    const verisoul = new FakeVerifier('verisoul', { score: 10 });
    const limited = aPlan({ checks: minScore(60), rateLimits: [{ id: 1, limitMax: 10, windowSeconds: 60 }] });
    const { service, rateLimiter } = setup({ plans: [limited], verifiers: [verisoul] });

    const res = await service.verify(aRequester(), anInput({ tokens }));

    expect(res.decision).toBe('VALID');
    expect(res.providers[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_TOKEN' });
    expect(verisoul.calls).toHaveLength(0);
    expect(rateLimiter.tryConsume).not.toHaveBeenCalled();
  });

  it('skips a provider whose keys this requester does not have, without spending quota', async () => {
    const verisoul = new FakeVerifier('verisoul', { score: 10 });
    const limited = aPlan({ checks: minScore(60), rateLimits: [{ id: 1, limitMax: 10, windowSeconds: 60 }] });
    const { service, rateLimiter } = setup({ plans: [limited], verifiers: [verisoul], noKeysFor: 'verisoul' });

    const res = await service.verify(aRequester(), anInput());

    expect(res.decision).toBe('VALID');
    expect(res.providers[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_CREDENTIALS' });
    expect(verisoul.calls).toHaveLength(0);
    expect(rateLimiter.tryConsume).not.toHaveBeenCalled();
  });

  it('skips a rate-limited provider without calling it', async () => {
    const verisoul = new FakeVerifier('verisoul', { score: 10 });
    const limited = aPlan({ checks: minScore(60), rateLimits: [{ id: 1, limitMax: 10, windowSeconds: 60 }] });
    const { service } = setup({ plans: [limited], verifiers: [verisoul], rateLimitAllows: false });

    const res = await service.verify(aRequester(), anInput());

    expect(res.decision).toBe('VALID');
    expect(res.providers[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'RATE_LIMITED' });
    expect(verisoul.calls).toHaveLength(0);
  });

  it('does not consult the rate limiter for providers without a limit', async () => {
    const { service, rateLimiter } = setup({ plans: [aPlan()], verifiers: [new FakeVerifier('verisoul')] });

    await service.verify(aRequester(), anInput());

    expect(rateLimiter.tryConsume).not.toHaveBeenCalled();
  });

  it.each([{ createFails: true }, { completeFails: true }])('still returns the decision when saving fails: %o', async (failure) => {
    const { service } = setup({
      plans: [aPlan({ checks: minScore(60) })],
      verifiers: [new FakeVerifier('verisoul', { score: 52 })],
      ...failure,
    });

    const res = await service.verify(aRequester(), anInput());

    expect(res.decision).toBe('INVALID');
  });

  it('calls providers in parallel', async () => {
    const { service } = setup({
      plans: [aPlan({ code: 'verisoul' }), aPlan({ code: 'research_defender', mode: 'SHADOW' })],
      verifiers: [new FakeVerifier('verisoul', {}, 100), new FakeVerifier('research_defender', {}, 100)],
    });

    const started = Date.now();
    await service.verify(aRequester(), anInput());

    expect(Date.now() - started).toBeLessThan(180);
  });

  it('returns providers in policy order regardless of which were skipped', async () => {
    const { service } = setup({
      plans: [aPlan({ code: 'research_defender' }), aPlan({ code: 'verisoul', mode: 'SHADOW' })],
      verifiers: [new FakeVerifier('research_defender'), new FakeVerifier('verisoul')],
    });

    const res = await service.verify(aRequester(), anInput({ tokens: { verisoul: { sessionId: 's' } } }));

    expect(res.providers.map((p) => p.provider)).toEqual(['research_defender', 'verisoul']);
  });
});
