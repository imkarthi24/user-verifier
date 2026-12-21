import { z } from 'zod';

/**
 * THE ONLY FILE THAT READS process.env.
 * Everything is validated once; a bad or missing value stops the app at startup (see startup.ts).
 * Variable list: docs/DB-SCHEMA.md "Provider connection settings".
 */

const optional = z.string().trim().min(1).optional();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  VERISOUL_API_URL: z.url().optional(),
  VERISOUL_API_KEY: optional,
  VERISOUL_PUBLIC_KEY: optional,
  VERISOUL_PROJECT_ID: optional,
  VERISOUL_ENV: z.enum(['sandbox', 'prod']).optional(),

  RESEARCH_DEFENDER_API_URL: z.url().optional(),
  RESEARCH_DEFENDER_API_KEY: optional,
  RESEARCH_DEFENDER_PUBLIC_KEY: optional,
});

export type Env = z.infer<typeof EnvSchema>;

export interface VerisoulConfig {
  apiUrl: string;
  apiKey: string;
  publicKey: string;
  projectId: string;
  env: 'sandbox' | 'prod';
}

export interface ResearchDefenderConfig {
  apiUrl: string;
  apiKey: string;
  publicKey: string;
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
        apiKey: e.VERISOUL_API_KEY,
        publicKey: e.VERISOUL_PUBLIC_KEY,
        projectId: e.VERISOUL_PROJECT_ID,
        env: e.VERISOUL_ENV,
      }),
      research_defender: allOrNothing('RESEARCH_DEFENDER', {
        apiUrl: e.RESEARCH_DEFENDER_API_URL,
        apiKey: e.RESEARCH_DEFENDER_API_KEY,
        publicKey: e.RESEARCH_DEFENDER_PUBLIC_KEY,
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

/** For tests only. */
export function resetEnvCache(): void {
  cachedEnv = undefined;
  cachedProviders = undefined;
}
