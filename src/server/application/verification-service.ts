import type { DecisionEngine } from '../domain/decision/decision-engine';
import type { Orchestrator } from '../domain/orchestrator/orchestrator';
import type { PolicyService } from '../domain/policy/policy-service';
import { skippedResult } from '../domain/providers/results';
import type { RateLimiter } from '../domain/ratelimit/rate-limiter';
import type {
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
  rateLimiter: RateLimiter;
  orchestrator: Pick<Orchestrator, 'run'>;
  engine: Pick<DecisionEngine, 'decide'>;
  repo: Pick<VerificationRepository, 'save' | 'findByPublicId'>;
  ids: IdGenerator;
  clock: Clock;
  log: Logger;
}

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

    // 2. Gate: which providers to call, which to skip
    const { skipped, callable } = await this.fetchPlans(policy.plans, input.tokens, log);

    // 3. Call the rest in parallel
    const called = await this.deps.orchestrator.run(callable, (plan) => this.contextFor(plan, publicId, input));

    // 4. Decide (keep policy order so responses are stable)
    const order = new Map(policy.plans.map((p, i) => [p.code, i]));
    const executions = [...called, ...skipped].sort((a, b) => order.get(a.plan.code)! - order.get(b.plan.code)!);
    
    const outcome = this.deps.engine.decide(executions, {
      dfpScore: input.dfpScore,
      expectedCountry: input.expectedCountry,
      geoLock: input.geoLock,
    });
    const latencyMs = clock.nowMs() - startedMs;

    // 5. Save. A DB failure must not block the respondent: log it and still answer.
    try {
      await this.deps.repo.save({
        publicId,
        requester,
        countryId: policy.countryId,
        input,
        outcome,
        policySnapshot: policy.snapshot,
        latencyMs,
        createdAt,
      });
    } catch (err) {
      log.error({ err }, 'failed to save verification; returning the decision anyway');
    }

    log.info(
      { decision: outcome.decision, reasons: outcome.reasons, latencyMs, providers: outcome.providers.map((p) => `${p.plan.code}:${p.result.status}`) },
      'verification decided',
    );
    return toResponse(publicId, outcome);
  }

  async getById(publicId: string, requester: Requester): Promise<VerificationRecord | null> {
    return this.deps.repo.findByPublicId(publicId, requester.id);
  }

  /**
   * Splits the policy's plans into providers to call and providers to skip.
   * Token first (so no quota is spent without one), then the rate limit. Runs one plan at a time,
   * so quota is only consumed for providers that will really be called.
   */
  private async fetchPlans(
    plans: ProviderPlan[],
    tokens: Record<string, string>,
    log: Logger,
  ): Promise<{ skipped: ProviderExecution[]; callable: ProviderPlan[] }> {
    const skipped: ProviderExecution[] = [];
    const callable: ProviderPlan[] = [];
    for (const plan of plans) {
      if (!tokens[plan.code]) {
        skipped.push({ plan, result: skippedResult('NO_TOKEN') });
      } else if (plan.rateLimits.length > 0 && !(await this.consume(plan, log))) {
        skipped.push({ plan, result: skippedResult('RATE_LIMITED') });
      } else {
        callable.push(plan);
      }
    }
    return { skipped, callable };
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

  private contextFor(plan: ProviderPlan, publicId: string, input: VerificationInput): VerifyContext {
    return {
      publicId,
      token: input.tokens[plan.code],
      ip: input.ip,
      userAgent: input.userAgent,
      expectedCountry: input.expectedCountry,
      projectId: input.projectId,
      respondentId: input.respondentId,
    };
  }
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
