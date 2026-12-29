import { z } from 'zod';
import type { NormalizedResult, VerifyContext } from '../../types';
import type { BrowserLoader, Verifier, VerifyOptions } from '../../verifier/verifier';

type Behaviour = Partial<NormalizedResult> | ((ctx: VerifyContext) => NormalizedResult | Promise<NormalizedResult>);

/**
 * A configurable provider for tests and local development.
 *   new FakeVerifier('verisoul', { score: 52, country: 'IN' })        → OK with those fields
 *   new FakeVerifier('verisoul', { status: 'TIMEOUT' }, 50)            → TIMEOUT after 50 ms
 *   new FakeVerifier('verisoul', () => { throw new Error('bug') })     → simulates a broken adapter
 * Records every call in .calls so tests can assert who was (not) called.
 */
export class FakeVerifier implements Verifier {
  readonly calls: { ctx: VerifyContext; opts: VerifyOptions }[] = [];

  readonly credentialsSchema = z.record(z.string(), z.string());

  constructor(
    readonly code: string,
    private readonly behaviour: Behaviour = {},
    private readonly delayMs = 0,
  ) {}

  async verify(ctx: VerifyContext, opts: VerifyOptions): Promise<NormalizedResult> {
    this.calls.push({ ctx, opts });
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (typeof this.behaviour === 'function') return this.behaviour(ctx);
    return { status: 'OK', flags: [], attemptCount: 1, latencyMs: this.delayMs, ...this.behaviour };
  }

  browserLoader(): BrowserLoader {
    return { source: "async function () { return { token: 'fake-token' }; }", config: {} };
  }
}
