import { ApiKeyAuthenticator } from './application/api-key-authenticator';
import { ClientConfigService } from './application/client-config-service';
import { VerificationService } from './application/verification-service';
import { CheckRegistry } from './domain/decision/check-registry';
import { DecisionEngine } from './domain/decision/decision-engine';
import { Orchestrator } from './domain/orchestrator/orchestrator';
import { PolicyService } from './domain/policy/policy-service';
import { type BaseVerifierDeps } from './domain/providers/base-verifier';
import { CircuitBreaker, DEFAULT_BREAKER_OPTIONS } from './domain/providers/circuit-breaker';
import { ResearchDefenderVerifier } from './domain/providers/research-defender/research-defender-verifier';
import { VerifierRegistry } from './domain/providers/verifier-registry';
import { VerisoulVerifier } from './domain/providers/verisoul/verisoul-verifier';
import { ConfigRepository } from './repositories/config-repository';
import { getPool } from './db/pool';
import { getProviderConfig } from './config/env';
import { FetchHttpClient } from './clients/http-client';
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
  clientConfigService: ClientConfigService;
}

export function buildContainer(): Container {
  const log = getRootLogger();
  const clock = systemClock;
  const pool = getPool();
  const http = new FetchHttpClient();

  // --- providers: one adapter + one circuit breaker each. A provider without env config is not registered;
  //     startup.ts then fails if the DB says that provider is active.
  const providerDeps = (code: string): BaseVerifierDeps => ({
    http,
    breaker: new CircuitBreaker(DEFAULT_BREAKER_OPTIONS, clock),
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

  // --- config + policy
  const configRepo = new ConfigRepository(pool);
  const checks = CheckRegistry.defaultChecks();
  const policy = new PolicyService({ repo: configRepo, checks, cache: new TtlCache(30_000, clock), log });
  const rateLimiter = new MySqlRateLimiter(pool, clock, log);

  // --- services
  const verificationService = new VerificationService({
    policy,
    rateLimiter,
    orchestrator: new Orchestrator(registry, log),
    engine: new DecisionEngine(checks),
    repo: new VerificationRepository(pool),
    ids: ulidGenerator,
    clock,
    log,
  });
  const authenticator = new ApiKeyAuthenticator({ repo: configRepo, cache: new TtlCache(60_000, clock), clock, log });
  const clientConfigService = new ClientConfigService({ repo: configRepo, policy, rateLimiter, registry });

  return { log, configRepo, registry, authenticator, verificationService, clientConfigService };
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
