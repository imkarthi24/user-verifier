/** Test data builders. Only imported by *.test.ts files. */
import type {
  CallerInput,
  NormalizedResult,
  ProviderPlan,
  Requester,
  ResolvedPolicy,
} from '../domain/types';

export function aRequester(overrides: Partial<Requester> = {}): Requester {
  return { id: 1, code: 'TPSWEB', flow: 'SURVEY', ...overrides };
}

export function aPlan(overrides: Partial<ProviderPlan> = {}): ProviderPlan {
  return {
    providerId: 1,
    code: 'verisoul',
    mode: 'ENFORCE',
    timeoutMs: 1000,
    maxRetries: 0,
    onError: 'VALID',
    checks: [],
    rateLimits: [],
    policyVersion: 1,
    ...overrides,
  };
}

export function aPolicy(plans: ProviderPlan[]): ResolvedPolicy {
  return {
    plans,
    snapshot: plans.map((p) => ({ provider: p.code, mode: p.mode, version: p.policyVersion })),
  };
}

export function anInput(overrides: Partial<CallerInput> = {}): CallerInput {
  return { market: 'IN', platform: 'WEB', geoLock: false, ...overrides };
}

export function anOkResult(overrides: Partial<NormalizedResult> = {}): NormalizedResult {
  return { status: 'OK', flags: [], attemptCount: 1, latencyMs: 10, ...overrides };
}
