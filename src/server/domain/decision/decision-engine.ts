import type { CheckInput, DecisionOutcome, ProviderDecision, ProviderExecution } from '../types';
import type { CheckRegistry } from './check-registry';

/**
 * Turns provider results into VALID / INVALID. PURE: no I/O, no clock.
 * Spec: docs/CLASS-ARCHITECTURE.md §4.3.
 *
 * Per provider:
 *   status ≠ OK → no checks; decision = plan.onError (VALID = fail-open)
 *   status = OK → run plan.checks; any check that ran and failed → INVALID
 * Final: INVALID if ANY ENFORCE provider is INVALID. SHADOW providers never change the answer.
 */
export class DecisionEngine {
  constructor(private readonly checks: Pick<CheckRegistry, 'get'>) {}

  decide(executions: ProviderExecution[], input: Omit<CheckInput, 'scoreThresholdCap'>): DecisionOutcome {
    const providers = executions.map((execution) => this.decideProvider(execution, input));
    const enforced = providers.filter((p) => p.plan.mode === 'ENFORCE');
    const failedEnforced = enforced.filter((p) => p.decision === 'INVALID');

    return {
      decision: failedEnforced.length > 0 ? 'INVALID' : 'VALID',
      reasons: failedEnforced.flatMap((p) => p.reasons),
      providers,
      resolvedCountry: enforced.find((p) => p.result.status === 'OK' && p.result.country)?.result.country,
    };
  }

  private decideProvider(
    { plan, result }: ProviderExecution,
    input: Omit<CheckInput, 'scoreThresholdCap'>,
  ): ProviderDecision {
    if (result.status !== 'OK') {
      return {
        plan,
        result,
        checks: [],
        decision: plan.onError,
        reasons: [`${plan.code}:${result.skipReason ?? result.status}`],
      };
    }

    const checkInput: CheckInput = { ...input, scoreThresholdCap: plan.scoreThresholdCap };
    const checks = plan.checks.map((config) => this.checks.get(config.type).run(result, checkInput, config.params));
    const failed = checks.filter((c) => !c.skipped && !c.passed);

    return {
      plan,
      result,
      checks,
      decision: failed.length > 0 ? 'INVALID' : 'VALID',
      reasons: failed.map((c) => `${plan.code}:${c.reason ?? c.type}`),
    };
  }
}
