import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Check } from '../domain/decision/checks/check';
import { defaultChecks } from '../domain/decision/checks/default-checks';
import { DecisionEngine } from '../domain/decision/decision-engine';
import { Orchestrator } from '../domain/orchestrator/orchestrator';
import { FakeVerifier } from '../domain/providers/fake/fake-verifier';
import { VerifierRegistry } from '../domain/verifier/verifier-registry';
import type { RateLimiter } from '../domain/ratelimit/rate-limiter';
import type { CompletedVerification, NewVerification, ProviderPlan, Requester, VerifyRequest } from '../domain/types';
import { FakeClock } from '../shared/clock';
import { ConflictError, NotFoundError, UnknownMarketError } from '../shared/errors';
import { silentLogger } from '../logging/logger';
import { aPlan, aPolicy, aRequester, anInput } from '../testing/builders';
import { VerificationService, type VerificationServiceDeps } from './verification-service';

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

const ID = '01TESTULID0000000000000000';

function setup(opts: {
  plans?: ProviderPlan[];
  verifiers?: FakeVerifier[];
  requester?: Requester;
  rateLimitAllows?: boolean;
  noKeysFor?: string;
}) {
  const registry = new VerifierRegistry();
  opts.verifiers?.forEach((v) => registry.register(v));
  const created: NewVerification[] = [];
  const saved: CompletedVerification[] = [];
  const rateLimiter: RateLimiter = {
    tryConsume: vi.fn(async () => opts.rateLimitAllows ?? true),
  };
  const input = anInput({ projectId: 22, panelistId: 11, uniqueId: 'u-1' });
  const repo = {
    create: vi.fn(async (row: NewVerification) => void created.push(row)),
    claim: vi.fn<VerificationServiceDeps['repo']['claim']>(async () => ({ id: '42', requester: opts.requester ?? aRequester(), input })),
    complete: vi.fn(async (_id: string, row: CompletedVerification) => void saved.push(row)),
    findByPublicId: vi.fn(async () => null),
  };
  const policy = { resolve: vi.fn(async () => aPolicy(opts.plans ?? [])) };
  const log = { ...silentLogger, warn: vi.fn(), child: () => log };
  const service = new VerificationService({
    policy,
    credentials: { get: async (provider, req) => (provider === opts.noKeysFor ? null : { key: `${provider}-${req}` }) },
    rateLimiter,
    orchestrator: new Orchestrator(registry, silentLogger),
    engine: new DecisionEngine({ ...defaultChecks, SCORE: minScoreCheck }),
    repo,
    ids: { ulid: () => ID },
    publicBaseUrl: 'https://verify.example.test',
    clock: new FakeClock(),
    log,
  });

  const allTokens = { verisoul: { sessionId: 'ses-v' }, research_defender: { token: 'tok-rd', pass: 'pass-rd' } };
  /** Completes a verification and returns what was saved, with each provider's result flattened. */
  async function complete(tokens: VerifyRequest['tokens'] = allTokens) {
    const reply = await service.complete({ verificationId: ID, tokens, clientRetryCount: 1 }, { ip: '203.0.113.7', userAgent: 'UA' });
    expect(reply).toBeUndefined(); // the browser never learns the decision
    const { outcome } = saved[0]!;
    return {
      ...outcome,
      providers: outcome.providers.map(({ plan, result, decision, reasons }) => ({ provider: plan.code, mode: plan.mode, ...result, decision, reasons })),
    };
  }
  return { service, complete, repo, policy, created, saved, rateLimiter, log };
}

describe('VerificationService.create', () => {
  it('saves a PENDING verification and returns its id, expiry and script URL', async () => {
    const { service, created } = setup({});
    const input = anInput({ dfpScore: 29 });

    expect(await service.create(aRequester(), input)).toEqual({
      verificationId: ID,
      expiresAt: '2026-01-01T00:05:00.000Z',
      sdkUrl: 'https://verify.example.test/v1/sdk.js?requester=TPSWEB&market=IN',
    });
    expect(created).toEqual([
      { publicId: ID, requesterId: 1, input, createdAt: new Date('2026-01-01T00:00:00Z'), expiresAt: new Date('2026-01-01T00:05:00Z') },
    ]);
  });

  it('refuses a deactivated market without saving', async () => {
    const { service, policy, created } = setup({});
    policy.resolve.mockRejectedValue(new UnknownMarketError('Market "FR" is not active'));
    await expect(service.create(aRequester(), anInput())).rejects.toBeInstanceOf(UnknownMarketError);
    expect(created).toEqual([]);
  });

  it('fails when it cannot be saved: nothing could be verified later', async () => {
    const { service, repo } = setup({});
    repo.create.mockRejectedValue(new Error('db down'));
    await expect(service.create(aRequester(), anInput())).rejects.toThrow('db down');
  });

  it.each([
    { flow: 'SURVEY' as const, dfpScore: undefined, warnings: 1 },
    { flow: 'SURVEY' as const, dfpScore: 0, warnings: 0 },
    { flow: 'REGISTRATION' as const, dfpScore: undefined, warnings: 0 },
  ])('$flow with dfpScore $dfpScore → $warnings warning(s)', async ({ flow, dfpScore, warnings }) => {
    const { service, log } = setup({});
    await service.create(aRequester({ flow }), anInput({ dfpScore }));
    expect(log.warn).toHaveBeenCalledTimes(warnings);
  });
});

describe('VerificationService.complete', () => {
  it.each([
    ['NOT_FOUND', NotFoundError],
    ['EXPIRED', NotFoundError],
    ['ALREADY_USED', ConflictError],
  ] as const)('%s → refused, and no vendor is called', async (claim, error) => {
    const verisoul = new FakeVerifier('verisoul');
    const { complete, repo, rateLimiter } = setup({ plans: [aPlan()], verifiers: [verisoul] });
    repo.claim.mockResolvedValue(claim);
    await expect(complete()).rejects.toBeInstanceOf(error);
    expect(verisoul.calls).toHaveLength(0);
    expect(rateLimiter.tryConsume).not.toHaveBeenCalled();
  });

  it('uses the saved input and requester, never anything about them from the browser', async () => {
    const verisoul = new FakeVerifier('verisoul', { score: 80, country: 'IN' });
    const { complete, repo, policy, saved } = setup({
      plans: [aPlan({ checks: minScore(60) })], verifiers: [verisoul], requester: aRequester({ code: 'MDFLSS' }),
    });

    expect(await complete()).toMatchObject({
      decision: 'VALID', reasons: [], resolvedCountry: 'IN',
      providers: [{ provider: 'verisoul', mode: 'ENFORCE', status: 'OK', decision: 'VALID', score: 80 }],
    });
    expect(repo.claim).toHaveBeenCalledWith(ID, { ip: '203.0.113.7', userAgent: 'UA', retryCount: 1 }, expect.any(Date));
    expect(policy.resolve).toHaveBeenCalledWith(expect.objectContaining({ code: 'MDFLSS' }), 'IN');
    expect(repo.complete).toHaveBeenCalledWith('42', expect.anything());
    expect(saved).toMatchObject([{ policySnapshot: [{ provider: 'verisoul' }] }]);
    expect(verisoul.calls[0]?.ctx).toMatchObject({
      publicId: ID, requesterCode: 'MDFLSS', credentials: { key: 'verisoul-MDFLSS' }, clientData: { sessionId: 'ses-v' },
      panelistId: 11, projectId: 22, uniqueId: 'u-1', ip: '203.0.113.7',
    });
  });

  it('INVALID with a provider-prefixed reason when an ENFORCE provider fails a check', async () => {
    const { complete } = setup({ plans: [aPlan({ checks: minScore(60) })], verifiers: [new FakeVerifier('verisoul', { score: 52 })] });
    expect(await complete()).toMatchObject({ decision: 'INVALID', reasons: ['verisoul:SCORE_BELOW_THRESHOLD'] });
  });

  it('ignores a failing SHADOW provider for the final decision', async () => {
    const { complete } = setup({
      plans: [
        aPlan({ code: 'research_defender', mode: 'ENFORCE' }),
        aPlan({ code: 'verisoul', mode: 'SHADOW', checks: minScore(60) }),
      ],
      verifiers: [new FakeVerifier('research_defender'), new FakeVerifier('verisoul', { score: 10 })],
    });
    const result = await complete();
    expect(result).toMatchObject({ decision: 'VALID', reasons: [] });
    expect(result.providers.find((p) => p.provider === 'verisoul')).toMatchObject({ mode: 'SHADOW', decision: 'INVALID' });
  });

  it('fails open when the ENFORCE provider errors', async () => {
    const { complete } = setup({ plans: [aPlan({ checks: minScore(60) })], verifiers: [new FakeVerifier('verisoul', { status: 'TIMEOUT' })] });
    expect(await complete()).toMatchObject({ decision: 'VALID', providers: [{ status: 'TIMEOUT', decision: 'VALID' }] });
  });

  it('fails open when a verifier throws (a bug), recording it as ERROR', async () => {
    const broken = new FakeVerifier('verisoul', () => {
      throw new Error('boom');
    });
    const { complete } = setup({ plans: [aPlan({ checks: minScore(60) })], verifiers: [broken] });
    expect(await complete()).toMatchObject({ decision: 'VALID', providers: [{ status: 'ERROR' }] });
  });

  const limited = aPlan({ checks: minScore(60), rateLimits: [{ id: 1, limitMax: 10, windowSeconds: 60 }] });

  it.each<{ name: string; tokens: VerifyRequest['tokens'] }>([
    { name: 'no token', tokens: {} },
    { name: 'an empty token object', tokens: { verisoul: {} } },
  ])('skips a provider with $name without spending rate-limit quota', async ({ tokens }) => {
    const verisoul = new FakeVerifier('verisoul', { score: 10 });
    const { complete, rateLimiter } = setup({ plans: [limited], verifiers: [verisoul] });
    expect(await complete(tokens)).toMatchObject({ decision: 'VALID', providers: [{ status: 'SKIPPED', skipReason: 'NO_TOKEN' }] });
    expect(verisoul.calls).toHaveLength(0);
    expect(rateLimiter.tryConsume).not.toHaveBeenCalled();
  });

  it('records missing vendor keys, not a missing token, when there is neither', async () => {
    const { complete } = setup({ plans: [limited], verifiers: [new FakeVerifier('verisoul')], noKeysFor: 'verisoul' });
    expect(await complete({})).toMatchObject({ providers: [{ status: 'SKIPPED', skipReason: 'NO_CREDENTIALS' }] });
  });

  it('skips a provider whose keys this requester does not have, without spending quota', async () => {
    const verisoul = new FakeVerifier('verisoul', { score: 10 });
    const { complete, rateLimiter } = setup({ plans: [limited], verifiers: [verisoul], noKeysFor: 'verisoul' });
    expect(await complete()).toMatchObject({ decision: 'VALID', providers: [{ status: 'SKIPPED', skipReason: 'NO_CREDENTIALS' }] });
    expect(verisoul.calls).toHaveLength(0);
    expect(rateLimiter.tryConsume).not.toHaveBeenCalled();
  });

  it('skips a rate-limited provider without calling it', async () => {
    const verisoul = new FakeVerifier('verisoul', { score: 10 });
    const { complete } = setup({ plans: [limited], verifiers: [verisoul], rateLimitAllows: false });
    expect(await complete()).toMatchObject({ decision: 'VALID', providers: [{ status: 'SKIPPED', skipReason: 'RATE_LIMITED' }] });
    expect(verisoul.calls).toHaveLength(0);
  });

  it('does not consult the rate limiter for providers without a limit', async () => {
    const { complete, rateLimiter } = setup({ plans: [aPlan()], verifiers: [new FakeVerifier('verisoul')] });
    await complete();
    expect(rateLimiter.tryConsume).not.toHaveBeenCalled();
  });

  it('fails when the result cannot be saved, so the browser is not told COMPLETED', async () => {
    const { complete, repo } = setup({ plans: [aPlan()], verifiers: [new FakeVerifier('verisoul')] });
    repo.complete.mockRejectedValue(new Error('db down'));
    await expect(complete()).rejects.toThrow('db down');
  });

  it('calls providers in parallel', async () => {
    const { complete } = setup({
      plans: [aPlan({ code: 'verisoul' }), aPlan({ code: 'research_defender', mode: 'SHADOW' })],
      verifiers: [new FakeVerifier('verisoul', {}, 100), new FakeVerifier('research_defender', {}, 100)],
    });
    const started = Date.now();
    await complete();
    expect(Date.now() - started).toBeLessThan(180);
  });

  it('keeps providers in policy order regardless of which were skipped', async () => {
    const { complete } = setup({
      plans: [aPlan({ code: 'research_defender' }), aPlan({ code: 'verisoul', mode: 'SHADOW' })],
      verifiers: [new FakeVerifier('research_defender'), new FakeVerifier('verisoul')],
    });
    const { providers } = await complete({ verisoul: { sessionId: 's' } });
    expect(providers.map((p) => p.provider)).toEqual(['research_defender', 'verisoul']);
  });
});
