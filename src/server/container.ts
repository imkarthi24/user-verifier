import { ApiKeyAuthenticator } from './application/api-key-authenticator';
import { SdkScriptService } from './application/sdk-script-service';
import { VerificationService } from './application/verification-service';
import { defaultChecks } from './domain/decision/checks/default-checks';
import { DecisionEngine } from './domain/decision/decision-engine';
import { Orchestrator } from './domain/orchestrator/orchestrator';
import { PolicyService } from './domain/policy/policy-service';
import { type BaseVerifierDeps } from './domain/verifier/base-verifier';
import { CircuitBreaker, CircuitBreakers, DEFAULT_BREAKER_OPTIONS } from './domain/verifier/circuit-breaker';
import { VendorCredentials } from './domain/verifier/vendor-credentials';
import { ResearchDefenderVerifier } from './domain/providers/research-defender/research-defender-verifier';
import { VerifierRegistry } from './domain/verifier/verifier-registry';
import { VerisoulVerifier } from './domain/providers/verisoul/verisoul-verifier';
import { ConfigRepository } from './repositories/config-repository';
import { getPool } from './db/pool';
import { envSecretStore, getEnv, getProviderConfig } from './config/env';
import { FetchHttpClient } from './clients/http-client';
import { KeyVaultSecretStore } from './clients/key-vault-secret-store';
import { getRootLogger } from './logging/pino-logger';
import { MySqlRateLimiter } from './repositories/mysql-rate-limiter';
import { VerificationRepository } from './repositories/verification-repository';
import { systemClock } from './shared/clock';
import { ulidGenerator } from './shared/id-generator';
import type { Logger } from './logging/logger';
import { TtlCache } from './shared/ttl-cache';

/**
 * Composition root: the ONLY place that creates the long-lived objects.
 * Everything is built once per process and shared by all requests.
 */
export interface Container {
  log: Logger;
  configRepo: ConfigRepository;
  registry: VerifierRegistry;
  authenticator: ApiKeyAuthenticator;
  verificationService: VerificationService;
  sdkScriptService: SdkScriptService;
}

export function buildContainer(): Container {
  const log = getRootLogger();
  const clock = systemClock;
  const pool = getPool();
  const http = new FetchHttpClient();

  // --- providers: one adapter each, with one circuit breaker per requester. A provider without env config is not registered;
  //     startup.ts then fails if the DB says that provider is active.
  const providerDeps = (code: string): BaseVerifierDeps => ({
    http,
    breakers: new CircuitBreakers(() => new CircuitBreaker(DEFAULT_BREAKER_OPTIONS, clock)),
    clock,
    log: log.child({ provider: code }),
  });
  
  const providerConfig = getProviderConfig();
  const registry = new VerifierRegistry();
  if (providerConfig.verisoul) {
    registry.register(new VerisoulVerifier(providerConfig.verisoul, providerDeps('verisoul')));
  }
  if (providerConfig.research_defender) {
    registry.register(new ResearchDefenderVerifier(providerConfig.research_defender, providerDeps('research_defender')));
  }
  // New provider: add its register(...) line here. Nothing else in this file changes.

  // --- each requester's vendor keys
  const { KEY_VAULT_URL, NODE_ENV, PUBLIC_BASE_URL } = getEnv();
  if (!KEY_VAULT_URL && NODE_ENV === 'production') {
    log.warn({}, 'KEY_VAULT_URL is not set: reading vendor keys from VENDOR_* variables');
  }
  const secrets = KEY_VAULT_URL ? KeyVaultSecretStore.connect(KEY_VAULT_URL) : envSecretStore;
  const credentials = new VendorCredentials({ secrets, registry, clock, log });

  // --- config + policy
  const configRepo = new ConfigRepository(pool);
  const checks = defaultChecks;
  const policy = new PolicyService({ repo: configRepo, checks, cache: new TtlCache(30_000, clock), log });
  const rateLimiter = new MySqlRateLimiter(pool, clock, log);

  // --- services
  const verificationService = new VerificationService({
    policy,
    credentials,
    rateLimiter,
    orchestrator: new Orchestrator(registry, log),
    engine: new DecisionEngine(checks),
    repo: new VerificationRepository(pool),
    ids: ulidGenerator,
    publicBaseUrl: PUBLIC_BASE_URL,
    clock,
    log,
  });
  const sdkScriptService = new SdkScriptService({
    configRepo,
    policy,
    credentials,
    registry,
    publicBaseUrl: PUBLIC_BASE_URL,
    clock,
    log,
  });
  const authenticator = new ApiKeyAuthenticator({ repo: configRepo, cache: new TtlCache(60_000, clock), clock, log });

  return { log, configRepo, registry, authenticator, verificationService, sdkScriptService };
}

let container: Container | undefined;

/**
 * Built lazily, once per loaded copy of this module.
 *
 * Deliberately NOT kept on globalThis: in dev, a hot reload re-creates this module, so the
 * container is rebuilt from the new code. (On globalThis it would keep running the old code,
 * e.g. a stub you had just implemented, until the server restarted.) The DB pool is the one
 * thing that must survive reloads, so db/pool.ts keeps it on globalThis instead.
 *
 * startup() (instrumentation bundle) and the routes may each build their own container. That's
 * fine: they share the pool, and the startup one is only used for the startup checks.
 */
export function getContainer(): Container {
  container ??= buildContainer();
  return container;
}
