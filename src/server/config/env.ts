import { z } from 'zod';
import type { SecretStore } from '../clients/secret-store';

/**
 * THE ONLY FILE THAT READS process.env.
 * Everything is validated once; a bad or missing value stops the app at startup (see startup.ts).
 * Variable list: docs/DB-SCHEMA.md "Provider connection settings".
 */

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // Where browsers reach this service (the Front Door host). Used to build sdkUrl.
  PUBLIC_BASE_URL: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),

  // Where the vendor keys are. Not set = local development: they are read from VENDOR_* variables.
  KEY_VAULT_URL: z.url({ protocol: /^https$/ }).optional(),

  VERISOUL_API_URL: z.url().optional(),
  // A host, optionally with a path; no https://
  VERISOUL_SDK_HOST: z.string().regex(/^[a-z0-9.-]+(\/[\w.-]+)*$/i, 'must be a host such as sandbox.js.verisoul.ai').optional(),

  RESEARCH_DEFENDER_ENV: z.enum(['staging', 'prod']).optional(),
});

export type Env = z.infer<typeof EnvSchema>;

/** Settings shared by all requesters. Each requester's own keys come from VendorCredentials. */
export interface VerisoulConfig {
  apiUrl: string;
  sdkHost: string;
}

export interface ResearchDefenderConfig {
  env: 'staging' | 'prod';
}

/** A provider is configured only when ALL of its variables are set. Unconfigured = no adapter registered. */
export interface ProviderConfig {
  verisoul?: VerisoulConfig;
  research_defender?: ResearchDefenderConfig;
}

let cachedEnv: Env | undefined;
let cachedProviders: ProviderConfig | undefined;

export function getEnv(): Env {
  if (!cachedEnv) {
    const parsed = EnvSchema.safeParse(process.env);
    if (!parsed.success) {
      throw new Error(`Invalid environment configuration:\n${z.prettifyError(parsed.error)}`);
    }
    cachedEnv = parsed.data;
  }
  return cachedEnv;
}

export function getProviderConfig(): ProviderConfig {
  if (!cachedProviders) {
    const e = getEnv();
    cachedProviders = {
      verisoul: allOrNothing('VERISOUL', {
        apiUrl: e.VERISOUL_API_URL,
        sdkHost: e.VERISOUL_SDK_HOST,
      }),
      research_defender: allOrNothing('RESEARCH_DEFENDER', {
        env: e.RESEARCH_DEFENDER_ENV,
      }),
    };
  }
  return cachedProviders;
}

/** Returns the config if every value is set, undefined if none are, and throws if only some are (a typo). */
function allOrNothing<T extends Record<string, string | undefined>>(
  prefix: string,
  values: T,
): { [K in keyof T]: NonNullable<T[K]> } | undefined {
  const missing = Object.entries(values).filter(([, v]) => v === undefined).map(([k]) => k);
  if (missing.length === Object.keys(values).length) return undefined;
  if (missing.length > 0) {
    throw new Error(`${prefix}_* is partially configured. Missing: ${missing.join(', ')}`);
  }
  return values as { [K in keyof T]: NonNullable<T[K]> };
}

/** Local development only: vendor-verisoul-tpsweb → VENDOR_VERISOUL_TPSWEB. */
export const envSecretStore: SecretStore = {
  get: async (name) => process.env[name.toUpperCase().replaceAll('-', '_')] || null,
};

/** For tests only. */
export function resetEnvCache(): void {
  cachedEnv = undefined;
  cachedProviders = undefined;
}
