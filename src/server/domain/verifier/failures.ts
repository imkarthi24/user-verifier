import { HttpError, NetworkError } from '../../clients/http-client';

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
