/** Small functions used around a vendor call. */
import { HttpError, NetworkError } from '../../clients/http-client';
import type { NormalizedResult, SkipReason } from '../types';

/** A provider that was not called. */
export function skippedResult(reason: SkipReason): NormalizedResult {
  return { status: 'SKIPPED', skipReason: reason, flags: [], attemptCount: 0, latencyMs: 0 };
}

/** A provider call that failed in an unexpected way (a bug, not a vendor error). */
export function errorResult(message: string, latencyMs = 0): NormalizedResult {
  return { status: 'ERROR', errorMessage: message.slice(0, 500), flags: [], attemptCount: 0, latencyMs };
}

/** Our own timeout fired. */
export class ProviderTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`No response within ${timeoutMs} ms`);
    this.name = 'ProviderTimeoutError';
  }
}

/**
 * The vendor is down, slow or overloaded. Only these count against the circuit breaker, whatever
 * isRetryable() says. A 4xx or an unexpected body means the vendor is up: if those counted, users
 * sending bad tokens could open the breaker, and fail-open would then let everyone through.
 */
export function isVendorFailure(err: unknown): boolean {
  if (err instanceof HttpError) return err.status >= 500 || err.status === 429;
  return err instanceof ProviderTimeoutError || err instanceof NetworkError;
}

/** Works for anything that can be thrown, including values String() can't convert. */
export function describeError(err: unknown): string {
  try {
    return err instanceof Error ? err.message : String(err);
  } catch {
    return 'Unknown error';
  }
}

/**
 * Runs `call` and rejects with ProviderTimeoutError after timeoutMs, aborting the signal it was given.
 * The race also covers an adapter that forgets to pass the signal on: we still return in time.
 */
export async function withTimeout<T>(timeoutMs: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const err = new ProviderTimeoutError(timeoutMs);
      reject(err); // before abort(), so the race always ends with this error
      controller.abort(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([call(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** ISO-2 in upper case. Vendors use '' or 'WW' (worldwide) for "unknown" → undefined. */
export function normalizeCountry(code: string | null | undefined): string | undefined {
  const iso = code?.trim().toUpperCase();
  return iso && iso !== 'WW' && /^[A-Z]{2}$/.test(iso) ? iso : undefined;
}
