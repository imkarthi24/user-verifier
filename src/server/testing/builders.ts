/** Test data builders. Only imported by *.test.ts files. */
import type {
  NormalizedResult,
  ProviderPlan,
  Requester,
  ResolvedPolicy,
  VerificationInput,
} from '../domain/types';

export function aRequester(overrides: Partial<Requester> = {}): Requester {
  return { id: 1, code: 'TPSWEB', flow: 'SURVEY', allowedOrigins: [], ...overrides };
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

export function aPolicy(plans: ProviderPlan[], countryId = 1): ResolvedPolicy {
  return {
    countryId,
    plans,
    snapshot: plans.map((p) => ({ provider: p.code, mode: p.mode, version: p.policyVersion })),
  };
}

export function anInput(overrides: Partial<VerificationInput> = {}): VerificationInput {
  return {
    market: 'IN',
    platform: 'WEB',
    geoLock: false,
    retryCount: 0,
    tokens: { verisoul: { sessionId: 'ses-v' }, research_defender: { token: 'tok-rd', pass: 'pass-rd' } },
    ...overrides,
  };
}

export function anOkResult(overrides: Partial<NormalizedResult> = {}): NormalizedResult {
  return { status: 'OK', flags: [], attemptCount: 1, latencyMs: 10, ...overrides };
}
