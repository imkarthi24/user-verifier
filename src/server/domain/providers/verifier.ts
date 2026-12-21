import type { NormalizedResult, VerifyContext } from '../types';

export interface VerifyOptions {
  timeoutMs: number;
  maxRetries: number;
}

/** A browser script that verification.js loads for a provider. */
export interface ClientAsset {
  src: string;
  loadOrder: number;
  required: boolean;
  init: Record<string, unknown>; // non-secret SDK init options (public key, project id, env)
}

/**
 * The contract every provider follows. Real providers extend BaseVerifier rather than
 * implementing this directly, so they inherit timeout / retry / circuit breaker.
 */
export interface Verifier {
  /** Must equal providers.code in the database. */
  readonly code: string;

  /** Calls the provider and returns the common format. NEVER throws: failures come back as ERROR / TIMEOUT / SKIPPED. */
  verify(ctx: VerifyContext, opts: VerifyOptions): Promise<NormalizedResult>;

  /** Browser SDK scripts to load. Reads public settings from env config, never secrets. */
  clientAssets(): ClientAsset[];
}
