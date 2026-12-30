import type { DecisionEngine } from '../domain/decision/decision-engine';
import type { Orchestrator } from '../domain/orchestrator/orchestrator';
import type { PolicyService } from '../domain/policy/policy-service';
import { skippedResult } from '../domain/verifier/results';
import type { VendorCredentials } from '../domain/verifier/vendor-credentials';
import type { RateLimiter } from '../domain/ratelimit/rate-limiter';
import type {
  CallerInput,
  ClaimedVerification,
  ClientInfo,
  CreatedVerification,
  Credentials,
  ProviderExecution,
  ProviderPlan,
  Requester,
  VerificationRecord,
  VerifyContext,
  VerifyRequest,
} from '../domain/types';
import type { VerificationRepository } from '../repositories/verification-repository';
import type { Clock } from '../shared/clock';
import { ConflictError, NotFoundError } from '../shared/errors';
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
  publicBaseUrl: string;
  clock: Clock;
  log: Logger;
}

/** How long a verification can be used after it was created. */
const TTL_MS = 5 * 60_000;

/**
 * One verification: create() for the caller's server, complete() for the visitor's browser, getById() for the
 * caller's server again. Spec: docs/CLASS-ARCHITECTURE.md §4.2.
 * Never fails because of a provider: provider problems become SKIPPED / ERROR / TIMEOUT results (fail-open).
 */
export class VerificationService {
  constructor(private readonly deps: VerificationServiceDeps) {}

  /** Any error here means that this visitor can't be verified; the caller then lets them through. */
  async create(requester: Requester, input: CallerInput): Promise<CreatedVerification> {
    const { clock, ids, policy, repo, publicBaseUrl } = this.deps;
    const publicId = ids.ulid();
    const log = this.deps.log.child({ verificationId: publicId, requester: requester.code, market: input.market });

    await policy.resolve(requester, input.market); // refuses a deactivated market now, not when the page is open
    if (requester.flow === 'SURVEY' && input.dfpScore === undefined) {
      log.warn({}, 'no dfpScore: score checks without a cap of their own are skipped');
    }

    const createdAt = clock.now();
    const expiresAt = new Date(createdAt.getTime() + TTL_MS);
    await repo.create({ publicId, requesterId: requester.id, input, createdAt, expiresAt });

    const query = new URLSearchParams({ requester: requester.code, market: input.market });
    return { verificationId: publicId, expiresAt: expiresAt.toISOString(), sdkUrl: `${publicBaseUrl}/v1/sdk.js?${query}` };
  }

  /**
   * Runs the checks and saves the result. Returns nothing: the browser must not learn the decision.
   * If the result can't be saved this throws, and the caller, finding no result, lets the visitor through.
   */
  async complete(request: VerifyRequest, client: Omit<ClientInfo, 'retryCount'>): Promise<void> {
    const { clock } = this.deps;
    const startedMs = clock.nowMs();

    // 1. Use up the id. From here on nobody else can use it.
    const { id, requester, input } = await this.claim(request, client);
    const publicId = request.verificationId;
    const log = this.deps.log.child({ verificationId: publicId, requester: requester.code, market: input.market });

    // 2. Which providers run here, and how
    const policy = await this.deps.policy.resolve(requester, input.market);

    // 3. Gate: which providers to call, which to skip
    const { skipped, callable, credentials } = await this.fetchPlans(policy.plans, requester, request.tokens, log);

    // 4. Call the rest in parallel
    const called = await this.deps.orchestrator.run(callable, (plan) => ({
      ...contextFor(input),
      publicId,
      clientData: request.tokens[plan.code],
      ip: client.ip,
      userAgent: client.userAgent,
      requesterCode: requester.code,
      credentials: credentials.get(plan.code)!,
    }));

    // 5. Decide (keep policy order so results are stable)
    const order = new Map(policy.plans.map((p, i) => [p.code, i]));
    const executions = [...called, ...skipped].sort((a, b) => order.get(a.plan.code)! - order.get(b.plan.code)!);
    const outcome = this.deps.engine.decide(executions, {
      dfpScore: input.dfpScore,
      expectedCountry: input.expectedCountry,
      geoLock: input.geoLock,
    });
    const latencyMs = clock.nowMs() - startedMs;
    log.info(
      { decision: outcome.decision, reasons: outcome.reasons, latencyMs, providers: outcome.providers.map((p) => `${p.plan.code}:${p.result.status}`) },
      'verification decided',
    );

    // 6. Save the result
    await this.deps.repo.complete(id, { outcome, policySnapshot: policy.snapshot, latencyMs, completedAt: clock.now() });
  }

  async getById(publicId: string, requester: Requester): Promise<VerificationRecord | null> {
    return this.deps.repo.findByPublicId(publicId, requester.id, this.deps.clock.now());
  }

  private async claim(
    { verificationId, clientRetryCount }: VerifyRequest,
    client: Omit<ClientInfo, 'retryCount'>,
  ): Promise<ClaimedVerification> {
    const claim = await this.deps.repo.claim(verificationId, { ...client, retryCount: clientRetryCount }, this.deps.clock.now());
    if (claim === 'ALREADY_USED') throw new ConflictError('This verification was already used');
    if (typeof claim === 'string') throw new NotFoundError('Verification not found or expired');
    return claim;
  }

  /**
   * Splits the policy's plans into providers to call and providers to skip.
   * The requester's vendor keys, then the token, then the rate limit (last, so no quota is spent without the others).
   * Keys come first because /v1/sdk.js leaves out a provider without keys: its missing token isn't the browser's doing.
   * Runs one plan at a time, so quota is only consumed for providers that will really be called.
   */
  private async fetchPlans(
    plans: ProviderPlan[],
    requester: Requester,
    tokens: VerifyRequest['tokens'],
    log: Logger,
  ): Promise<{ skipped: ProviderExecution[]; callable: ProviderPlan[]; credentials: Map<string, Credentials> }> {
    const skipped: ProviderExecution[] = [];
    const callable: ProviderPlan[] = [];
    const credentials = new Map<string, Credentials>();
    for (const plan of plans) {
      const keys = await this.deps.credentials.get(plan.code, requester.code);
      if (!keys) {
        skipped.push({ plan, result: skippedResult('NO_CREDENTIALS') });
      } else if (Object.keys(tokens[plan.code] ?? {}).length === 0) {
        skipped.push({ plan, result: skippedResult('NO_TOKEN') });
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

/** The caller's fields that vendors need. */
function contextFor(input: CallerInput): Partial<VerifyContext> {
  const { expectedCountry, projectId, campaignId, panelistId, sampleId, uniqueId } = input;
  return { expectedCountry, projectId, campaignId, panelistId, sampleId, uniqueId };
}
