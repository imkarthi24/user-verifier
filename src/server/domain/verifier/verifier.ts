import type { z } from 'zod';
import type { Credentials, NormalizedResult, VerifyContext } from '../types';

export interface VerifyOptions {
  timeoutMs: number;
  maxRetries: number;
}

/** How a provider gets its token data in the browser. Becomes part of /v1/sdk.js. */
export interface BrowserLoader {
  /**
   * Plain JavaScript: one async function expression that takes `config` and resolves to the provider's
   * clientData (an object of non-empty strings). It may reject; the runtime handles errors and time limits.
   */
  source: string;
  config: Record<string, string>; // PUBLIC values only: anyone can read them
}

/**
 * The contract every provider follows. Real providers extend BaseVerifier rather than
 * implementing this directly, so they inherit timeout / retry / circuit breaker.
 */
export interface Verifier {
  /** Must equal providers.code in the database. */
  readonly code: string;

  /** The keys each requester needs at this vendor (see VendorCredentials). */
  readonly credentialsSchema: z.ZodType<Credentials>;

  /** Calls the provider and returns the common format. NEVER throws: failures come back as ERROR / TIMEOUT / SKIPPED. */
  verify(ctx: VerifyContext, opts: VerifyOptions): Promise<NormalizedResult>;

  /** For one requester's vendor account. Must return the PUBLIC values only. */
  browserLoader(credentials: Credentials): BrowserLoader;
}
