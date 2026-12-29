import type { Clock } from '../../shared/clock';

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

type State = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

/**
 * One instance per provider AND requester (see CircuitBreakers), shared by all requests.
 *
 *   CLOSED ──(≥ minCalls in window and ≥ failureRatio failed)──► OPEN
 *   OPEN ──(openMs passed)──► HALF_OPEN: exactly one trial call allowed
 *   HALF_OPEN ──trial succeeds──► CLOSED (window cleared) | ──trial fails──► OPEN again
 *
 * Every canCall() that returns true MUST be followed by one record(). A trial that is never
 * recorded would leave the breaker half-open, refusing every call.
 */
export class CircuitBreaker {
  private state: State = 'CLOSED';
  private openedAt = 0;
  private calls: { at: number; success: boolean }[] = []; // oldest first
  private failures = 0; // failed entries in `calls`

  constructor(
    private readonly options: CircuitBreakerOptions,
    private readonly clock: Clock,
  ) {}

  /** May the next call go to the provider? false = BaseVerifier returns SKIPPED / CIRCUIT_OPEN. */
  canCall(): boolean {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'HALF_OPEN') return false; // the trial call is still running
    if (this.clock.nowMs() - this.openedAt < this.options.openMs) return false;

    this.state = 'HALF_OPEN'; // this caller makes the trial call
    return true;
  }

  /** Report the outcome of a call that canCall() allowed. */
  record(success: boolean): void {
    if (this.state === 'OPEN') return; // a call that started before the breaker opened

    if (this.state === 'HALF_OPEN') {
      if (success) this.close();
      else this.open();
      return;
    }

    const now = this.clock.nowMs();
    this.calls.push({ at: now, success });
    if (!success) this.failures++;
    this.dropCallsBefore(now - this.options.windowMs);

    const { minCalls, failureRatio } = this.options;
    if (this.calls.length >= minCalls && this.failures / this.calls.length >= failureRatio) this.open();
  }

  private open(): void {
    this.state = 'OPEN';
    this.openedAt = this.clock.nowMs();
    this.clearWindow();
  }

  private close(): void {
    this.state = 'CLOSED';
    this.clearWindow();
  }

  private clearWindow(): void {
    this.calls = [];
    this.failures = 0;
  }

  private dropCallsBefore(cutoff: number): void {
    while (this.calls.length > 0 && this.calls[0]!.at < cutoff) {
      if (!this.calls.shift()!.success) this.failures--;
    }
  }
}

/**
 * One provider's breakers, one per requester. Each requester has its own vendor account, so one that
 * is over its vendor's limit (429) must not switch the provider off for the others.
 */
export class CircuitBreakers {
  private readonly breakers = new Map<string, CircuitBreaker>();

  constructor(private readonly create: () => CircuitBreaker) {}

  for(requesterCode: string): CircuitBreaker {
    let breaker = this.breakers.get(requesterCode);
    if (!breaker) {
      breaker = this.create();
      this.breakers.set(requesterCode, breaker);
    }
    return breaker;
  }
}
