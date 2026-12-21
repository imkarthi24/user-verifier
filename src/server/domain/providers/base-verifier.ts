import type { HttpClient } from '../../clients/http-client';
import type { Clock } from '../../shared/clock';
import { NotImplementedError } from '../../shared/errors';
import type { Logger } from '../../logging/logger';
import type { NormalizedResult, VerifyContext } from '../types';
import type { CircuitBreaker } from './circuit-breaker';
import type { ClientAsset, Verifier, VerifyOptions } from './verifier';

export interface BaseVerifierDeps {
  http: HttpClient;
  breaker: CircuitBreaker; // this provider's own instance
  clock: Clock;
  log: Logger;
}

/** What an adapter's callApi returns. `sent` is the request payload WITH SECRETS REMOVED (stored for debugging). */
export interface ApiCallResult {
  httpStatus: number;
  body: unknown;
  sent: unknown;
}

/** The provider-specific fields an adapter extracts. BaseVerifier adds status, timing and attempts. */
export type MappedFields = Pick<
  NormalizedResult,
  'providerReference' | 'score' | 'country' | 'isDuplicate' | 'verdict' | 'flags'
>;

/**
 * Template method: shared provider plumbing, written once. Spec: docs/CLASS-ARCHITECTURE.md §4.3.
 * Adapters implement ONLY callApi, mapResponse and clientAssets (and may override isRetryable).
 */
export abstract class BaseVerifier implements Verifier {
  abstract readonly code: string;

  constructor(protected readonly deps: BaseVerifierDeps) {}

  /**
   * Do not override. Steps:
   *  1. !breaker.canCall()                    → return SKIPPED / CIRCUIT_OPEN
   *  2. attempt loop (1 + maxRetries):         AbortController with timeoutMs → callApi(ctx, signal)
   *       retryable error (isRetryable)        → wait 300 ms, try again
   *  3. success                                → mapResponse(body) → status OK
   *       mapResponse throws (unexpected shape) → status ERROR, keep body in raw.response
   *  4. failure                                → TIMEOUT if aborted, else ERROR (+ httpStatus, errorMessage)
   *  5. breaker.record(success); one log line: provider, status, latencyMs, attempts
   *  6. NEVER throws
   */
  async verify(_ctx: VerifyContext, _opts: VerifyOptions): Promise<NormalizedResult> {
    // TODO(2b)
    throw new NotImplementedError('BaseVerifier.verify', '2b');
  }

  abstract clientAssets(): ClientAsset[];

  /** Call the vendor. Throw HttpError (clients/http-client) for a non-2xx response. */
  protected abstract callApi(ctx: VerifyContext, signal: AbortSignal): Promise<ApiCallResult>;

  /** Translate the vendor body into the common fields. Throw if the shape is unexpected. Map 'WW'/'' country to undefined. */
  protected abstract mapResponse(body: unknown): MappedFields;

  /** Default: network errors, timeouts, HTTP 5xx and 429 are retryable; anything else is not. */
  protected isRetryable(_err: unknown): boolean {
    // TODO(2b)
    throw new NotImplementedError('BaseVerifier.isRetryable', '2b');
  }
}
