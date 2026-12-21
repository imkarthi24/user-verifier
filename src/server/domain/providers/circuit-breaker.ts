import type { Clock } from '../../shared/clock';
import { NotImplementedError } from '../../shared/errors';

export interface CircuitBreakerOptions {
  windowMs: number; // rolling window for counting calls
  failureRatio: number; // open when failures / calls ≥ this
  minCalls: number; // ...and at least this many calls in the window
  openMs: number; // stay open this long, then allow one trial call
}

export const DEFAULT_BREAKER_OPTIONS: CircuitBreakerOptions = {
  windowMs: 30_000,
  failureRatio: 0.5,
  minCalls: 20,
  openMs: 30_000,
};

/**
 * One instance PER PROVIDER, created once at startup (container.ts), shared by all requests.
 * Spec: docs/CLASS-ARCHITECTURE.md §4.3.
 *
 *   CLOSED ──(≥ minCalls in window and ≥ failureRatio failed)──► OPEN
 *   OPEN ──(openMs passed)──► HALF_OPEN: exactly one trial call allowed
 *   HALF_OPEN ──trial succeeds──► CLOSED (window cleared) | ──trial fails──► OPEN again
 */
export class CircuitBreaker {
  constructor(
    private readonly options: CircuitBreakerOptions,
    private readonly clock: Clock,
  ) {}

  /** May the next call go to the provider? false = BaseVerifier returns SKIPPED / CIRCUIT_OPEN. */
  canCall(): boolean {
    void this.options;
    void this.clock;
    // TODO(2b)
    throw new NotImplementedError('CircuitBreaker.canCall', '2b');
  }

  /** Report the outcome of a call that canCall() allowed. */
  record(_success: boolean): void {
    // TODO(2b)
    throw new NotImplementedError('CircuitBreaker.record', '2b');
  }
}
