import { type HttpClient, HttpError } from '../../clients/http-client';
import type { Clock } from '../../shared/clock';
import type { Logger } from '../../logging/logger';
import type { z } from 'zod';
import type { Credentials, NormalizedResult, VerifyContext } from '../types';
import type { CircuitBreakers } from './circuit-breaker';
import { describeError, isVendorFailure, ProviderTimeoutError } from './failures';
import { errorResult, skippedResult } from './results';
import type { BrowserLoader, Verifier, VerifyOptions } from './verifier';
import { withTimeout } from './with-timeout';

const RETRY_DELAY_MS = 300;

export interface BaseVerifierDeps {
  http: HttpClient;
  breakers: Pick<CircuitBreakers, 'for'>; // this provider's own, one per requester
  clock: Clock;
  log: Logger; // a child logger that already carries { provider }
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

/** One attempt. attemptCount and latencyMs in `result` are placeholders: verify() sets them. */
interface AttemptOutcome {
  result: NormalizedResult;
  retryable: boolean;
  vendorHealthy: boolean;
}

/**
 * Template method: shared provider plumbing, written once. Spec: docs/CLASS-ARCHITECTURE.md §4.3.
 * Adapters implement ONLY callApi, mapResponse and browserLoader (and may override isRetryable).
 */
export abstract class BaseVerifier implements Verifier {
  abstract readonly code: string;
  abstract readonly credentialsSchema: z.ZodType<Credentials>;

  constructor(protected readonly deps: BaseVerifierDeps) {}

  /**
   * Do not override. Steps:
   *  1. !breaker.canCall()                    → return SKIPPED / CIRCUIT_OPEN
   *  2. attempt loop (1 + maxRetries):         AbortController with timeoutMs → callApi(ctx, signal)
   *       retryable error (isRetryable)        → wait 300 ms, try again
   *  3. success                                → mapResponse(body) → status OK
   *       mapResponse throws (unexpected shape) → status ERROR, keep body in raw.response
   *  4. failure                                → TIMEOUT if our timeout fired, else ERROR (+ httpStatus, errorMessage)
   *  5. breaker.record(vendorHealthy), once per verify(); one log line: status, latencyMs, attempts
   *  6. NEVER throws
   */
  async verify(ctx: VerifyContext, { timeoutMs, maxRetries }: VerifyOptions): Promise<NormalizedResult> {
    const { breakers, clock } = this.deps;
    const breaker = breakers.for(ctx.requesterCode);
    if (!breaker.canCall()) return this.logged(ctx, skippedResult('CIRCUIT_OPEN'));

    const startedAt = clock.nowMs();
    for (let attemptCount = 1; ; attemptCount++) {
      const { result, retryable, vendorHealthy } = await this.attempt(ctx, timeoutMs);
      if (retryable && attemptCount <= maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        continue;
      }

      breaker.record(vendorHealthy);
      // Covers all attempts and waits. Never negative (the column is unsigned), even if the clock is adjusted.
      const latencyMs = Math.max(0, clock.nowMs() - startedAt);
      return this.logged(ctx, { ...result, attemptCount, latencyMs });
    }
  }

  abstract browserLoader(credentials: Credentials): BrowserLoader;

  /** Call the vendor. Pass the response through assertOk() so a non-2xx becomes an HttpError. */
  protected abstract callApi(ctx: VerifyContext, signal: AbortSignal): Promise<ApiCallResult>;

  /** Translate the vendor body into the common fields. Throw if the shape is unexpected. Map 'WW'/'' country to undefined. */
  protected abstract mapResponse(body: unknown): MappedFields;

  /** Default: network errors, timeouts, HTTP 5xx and 429 are retryable; anything else is not. */
  protected isRetryable(err: unknown): boolean {
    return isVendorFailure(err);
  }

  /** Never throws: whatever goes wrong becomes a result. */
  private async attempt(ctx: VerifyContext, timeoutMs: number): Promise<AttemptOutcome> {
    let response: ApiCallResult;
    try {
      response = await withTimeout(timeoutMs, (signal) => this.callApi(ctx, signal));
    } catch (err) {
      return this.failedAttempt(err);
    }

    const answered = {
      httpStatus: response.httpStatus,
      raw: { request: response.sent, response: response.body },
    };
    try {
      const fields = this.mapResponse(response.body);
      return {
        result: { ...fields, ...answered, status: 'OK', attemptCount: 0, latencyMs: 0 },
        retryable: false,
        vendorHealthy: true,
      };
    } catch (err) {
      const message = `Unexpected response: ${describeError(err)}`;
      return { result: { ...errorResult(message), ...answered }, retryable: false, vendorHealthy: true };
    }
  }

  private failedAttempt(err: unknown): AttemptOutcome {
    const result = errorResult(describeError(err));
    if (err instanceof ProviderTimeoutError) result.status = 'TIMEOUT';
    if (err instanceof HttpError) {
      result.httpStatus = err.status;
      result.raw = { response: err.body };
    }

    let retryable = false;
    try {
      retryable = this.isRetryable(err);
    } catch (bug) {
      this.deps.log.error({ errorMessage: describeError(bug) }, 'isRetryable threw (it must never throw)');
    }
    return { result, retryable, vendorHealthy: !isVendorFailure(err) };
  }

  /** Logs chosen fields only: raw may contain personal data. */
  private logged({ requesterCode }: VerifyContext, result: NormalizedResult): NormalizedResult {
    const { status, skipReason, httpStatus, latencyMs, attemptCount, errorMessage } = result;
    const line = { requester: requesterCode, status, skipReason, httpStatus, latencyMs, attempts: attemptCount, errorMessage };
    if (status === 'OK') this.deps.log.info(line, 'provider call');
    else this.deps.log.warn(line, 'provider call');
    return result;
  }
}
