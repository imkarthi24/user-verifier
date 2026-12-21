import type { RateLimitConfig } from '../types';

/**
 * Per-provider call limits. Only called for providers that have at least one active limit.
 * Implementation: repositories/mysql-rate-limiter.ts. A Redis one could replace it without other changes.
 */
export interface RateLimiter {
  /** Reserves one call against EVERY limit. false = over at least one limit, so skip the provider. */
  tryConsume(limits: RateLimitConfig[]): Promise<boolean>;

  /** Read-only: is the provider currently over any limit? Used by /client/config. Never consumes. */
  isOver(limits: RateLimitConfig[]): Promise<boolean>;
}
