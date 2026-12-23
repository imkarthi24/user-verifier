import type { ConfigRepository } from '../../repositories/config-repository';
import { NotImplementedError } from '../../shared/errors';
import type { Logger } from '../../logging/logger';
import type { TtlCache } from '../../shared/ttl-cache';
import type { CheckMap } from '../decision/checks/check';
import type { Requester, ResolvedPolicy } from '../types';

export interface PolicyServiceDeps {
  repo: Pick<ConfigRepository, 'loadPolicyRows' | 'loadChecks' | 'loadRateLimits' | 'findCountry'>;
  checks: CheckMap;
  cache: TtlCache<ResolvedPolicy>; // 30 s TTL
  log: Logger;
}

/**
 * Pure config lookup: which providers run for this requester + market, in which mode, with which checks.
 * No side effects (it never touches rate limits). Spec: docs/CLASS-ARCHITECTURE.md §4.3.
 */
export class PolicyService {
  constructor(private readonly deps: PolicyServiceDeps) {}

  /**
   * TODO(2c):
   *  - cache key `${requester.id}:${market}`
   *  - unknown / inactive market → throw UnknownMarketError
   *  - rows for [market, 'ZZ']: per provider the market row beats the ZZ row; no row = OFF
   *  - drop inactive providers; OFF providers go in snapshot only, not in plans
   *  - attach timeout / retries / onError, rate limits, and checks for requester.flow
   *  - validate each check's params with deps.checks[type].paramsSchema.safeParse(params ?? {});
   *    invalid params (or a type not in deps.checks) → log ERROR, treat provider as OFF
   */
  async resolve(_requester: Requester, _market: string): Promise<ResolvedPolicy> {
    void this.deps;
    throw new NotImplementedError('PolicyService.resolve', '2c');
  }
}
