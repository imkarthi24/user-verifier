import type { DecisionEngine } from '../domain/decision/decision-engine';
import type { Orchestrator } from '../domain/orchestrator/orchestrator';
import type { PolicyService } from '../domain/policy/policy-service';
import { skippedResult } from '../domain/verifier/results';
import type { VendorCredentials } from '../domain/verifier/vendor-credentials';
import type { RateLimiter } from '../domain/ratelimit/rate-limiter';
import type {
  Credentials,
  DecisionOutcome,
  ProviderExecution,
  ProviderPlan,
  Requester,
  VerificationInput,
  VerificationRecord,
  VerificationResponse,
  VerifyContext,
} from '../domain/types';
import type { VerificationRepository } from '../repositories/verification-repository';
import type { Clock } from '../shared/clock';
import type { IdGenerator } from '../shared/id-generator';
import type { Logger } from '../logging/logger';

export interface VerificationServiceDeps {
  policy: Pick<PolicyService, 'resolve'>;
  credentials: Pick<VendorCredentials, 'get'>;
  rateLimiter: RateLimiter;
  orchestrator: Pick<Orchestrator, 'run'>;
  engine: Pick<DecisionEngine, 'decide'>;
  repo: Pick<VerificationRepository, 'create' | 'claim' | 'complete' | 'findByPublicId'>;
  ids: IdGenerator;
  clock: Clock;
  log: Logger;
}

/** How long a verification can be used after it was created. */
const TTL_MS = 5 * 60_000;

/**
 * Runs one verification, step by step. Spec: docs/CLASS-ARCHITECTURE.md §4.2.
 * Never fails because of a provider: provider problems become SKIPPED / ERROR / TIMEOUT results (fail-open).
 */
export class VerificationService {
  constructor(private readonly deps: VerificationServiceDeps) {}

  async verify(requester: Requester, input: VerificationInput): Promise<VerificationResponse> {
    const { clock, ids } = this.deps;
    const startedMs = clock.nowMs();
    const createdAt = clock.now();
    const publicId = ids.ulid();
    const log = this.deps.log.child({ verificationId: publicId, requester: requester.code, market: input.market });

    // 1. Which providers run here, and how
    const policy = await this.deps.policy.resolve(requester, input.market);

    // 2. Save it as PENDING and claim it. Two separate requests once 4a splits this method.
    const rowId = await this.open(publicId, requester, input, createdAt, log);

    // 3. Gate: which providers to call, which to skip
    const { skipped, callable, credentials } = await this.fetchPlans(policy.plans, requester, input.tokens, log);

    // 4. Call the rest in parallel
    const called = await this.deps.orchestrator.run(callable, (plan) => ({
      ...contextFor(plan, publicId, input),
      requesterCode: requester.code,
      credentials: credentials.get(plan.code)!,
    }));

    // 5. Decide (keep policy order so responses are stable)
    const order = new Map(policy.plans.map((p, i) => [p.code, i]));
    const executions = [...called, ...skipped].sort((a, b) => order.get(a.plan.code)! - order.get(b.plan.code)!);

    const outcome = this.deps.engine.decide(executions, {
      dfpScore: input.dfpScore,
      expectedCountry: input.expectedCountry,
      geoLock: input.geoLock,
    });
    const latencyMs = clock.nowMs() - startedMs;

    // 6. Save the result. A DB failure must not block the respondent: log it and still answer.
    if (rowId) {
      try {
        await this.deps.repo.complete(rowId, { outcome, policySnapshot: policy.snapshot, latencyMs, completedAt: clock.now() });
      } catch (err) {
        log.error({ err }, 'failed to save the result; returning the decision anyway');
      }
    }

    log.info(
      { decision: outcome.decision, reasons: outcome.reasons, latencyMs, providers: outcome.providers.map((p) => `${p.plan.code}:${p.result.status}`) },
      'verification decided',
    );
    return toResponse(publicId, outcome);
  }

  async getById(publicId: string, requester: Requester): Promise<VerificationRecord | null> {
    return this.deps.repo.findByPublicId(publicId, requester.id, this.deps.clock.now());
  }

  /** The claimed row's id, or undefined when it can't be saved: the verification then runs without a record. */
  private async open(
    publicId: string,
    requester: Requester,
    { tokens: _tokens, ip, userAgent, retryCount, ...callerInput }: VerificationInput,
    createdAt: Date,
    log: Logger,
  ): Promise<string | undefined> {
    const { repo, clock } = this.deps;
    try {
      const expiresAt = new Date(createdAt.getTime() + TTL_MS);
      await repo.create({ publicId, requesterId: requester.id, input: callerInput, createdAt, expiresAt });
      const claim = await repo.claim(publicId, { ip, userAgent, retryCount }, clock.now());
      if (typeof claim === 'string') throw new Error(`A new verification could not be claimed: ${claim}`);
      return claim.id;
    } catch (err) {
      log.error({ err }, 'failed to save the verification; continuing without a record');
      return undefined;
    }
  }

  /**
   * Splits the policy's plans into providers to call and providers to skip.
   * Token, then the requester's vendor keys, then the rate limit (last, so no quota is spent without the others). Runs one plan at a time,
   * so quota is only consumed for providers that will really be called.
   */
  private async fetchPlans(
    plans: ProviderPlan[],
    requester: Requester,
    tokens: VerificationInput['tokens'],
    log: Logger,
  ): Promise<{ skipped: ProviderExecution[]; callable: ProviderPlan[]; credentials: Map<string, Credentials> }> {
    const skipped: ProviderExecution[] = [];
    const callable: ProviderPlan[] = [];
    const credentials = new Map<string, Credentials>();
    for (const plan of plans) {
      if (Object.keys(tokens[plan.code] ?? {}).length === 0) {
        skipped.push({ plan, result: skippedResult('NO_TOKEN') });
        continue;
      }
      const keys = await this.deps.credentials.get(plan.code, requester.code);
      if (!keys) {
        skipped.push({ plan, result: skippedResult('NO_CREDENTIALS') });
      } else if (plan.rateLimits.length > 0 && !(await this.consume(plan, log))) {
        skipped.push({ plan, result: skippedResult('RATE_LIMITED') });
      } else {
        callable.push(plan);
        credentials.set(plan.code, keys);
      }
    }
    return { skipped, callable, credentials };
  }

  /** A rate-limiter failure skips the provider rather than failing the request. */
  private async consume(plan: ProviderPlan, log: Logger): Promise<boolean> {
    try {
      return await this.deps.rateLimiter.tryConsume(plan.rateLimits);
    } catch (err) {
      log.error({ err, provider: plan.code }, 'rate limiter failed; skipping provider');
      return false;
    }
  }
}

function contextFor(
  plan: ProviderPlan,
  publicId: string,
  input: VerificationInput,
): Omit<VerifyContext, 'requesterCode' | 'credentials'> {
  return {
    publicId,
    clientData: input.tokens[plan.code],
    ip: input.ip,
    userAgent: input.userAgent,
    expectedCountry: input.expectedCountry,
    projectId: input.projectId,
    campaignId: input.campaignId,
    panelistId: input.panelistId,
    sampleId: input.sampleId,
    uniqueId: input.uniqueId,
  };
}

function toResponse(publicId: string, outcome: DecisionOutcome): VerificationResponse {
  return {
    verificationId: publicId,
    decision: outcome.decision,
    reasons: outcome.reasons,
    country: outcome.resolvedCountry ?? null,
    providers: outcome.providers.map((p) => ({
      provider: p.plan.code,
      mode: p.plan.mode,
      policyVersion: p.plan.policyVersion,
      status: p.result.status,
      skipReason: p.result.skipReason ?? null,
      decision: p.decision,
      score: p.result.score ?? null,
      country: p.result.country ?? null,
      reasons: p.reasons,
    })),
  };
}
