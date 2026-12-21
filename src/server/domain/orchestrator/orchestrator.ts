import type { Logger } from '../../logging/logger';
import { errorResult } from '../providers/results';
import type { VerifierRegistry } from '../providers/verifier-registry';
import type { ProviderExecution, ProviderPlan, VerifyContext } from '../types';

/** Calls the allowed providers in parallel. The wait is the slowest provider, not the sum. */
export class Orchestrator {
  constructor(
    private readonly registry: Pick<VerifierRegistry, 'get'>,
    private readonly log: Logger,
  ) {}

  async run(plans: ProviderPlan[], contextFor: (plan: ProviderPlan) => VerifyContext): Promise<ProviderExecution[]> {
    const settled = await Promise.allSettled(
      // Promise.resolve().then(...) turns a synchronous throw (e.g. unknown code) into a rejection.
      plans.map((plan) =>
        Promise.resolve().then(() =>
          this.registry.get(plan.code).verify(contextFor(plan), {
            timeoutMs: plan.timeoutMs,
            maxRetries: plan.maxRetries,
          }),
        ),
      ),
    );

    return settled.map((outcome, i) => {
      const plan = plans[i]!;
      if (outcome.status === 'fulfilled') return { plan, result: outcome.value };

      // Verifiers must never throw, so this is a bug. Fail open, but make it loud.
      const message = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
      this.log.error({ provider: plan.code, err: outcome.reason }, 'verifier threw (it must never throw)');
      return { plan, result: errorResult(message) };
    });
  }
}
