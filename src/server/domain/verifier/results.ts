import type { NormalizedResult, SkipReason } from '../types';

/** A provider that was not called. */
export function skippedResult(reason: SkipReason): NormalizedResult {
  return { status: 'SKIPPED', skipReason: reason, flags: [], attemptCount: 0, latencyMs: 0 };
}

/** A provider call that failed in an unexpected way (a bug, not a vendor error). */
export function errorResult(message: string, latencyMs = 0): NormalizedResult {
  return { status: 'ERROR', errorMessage: message.slice(0, 500), flags: [], attemptCount: 0, latencyMs };
}
