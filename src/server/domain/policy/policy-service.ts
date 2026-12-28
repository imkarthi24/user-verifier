import { z } from 'zod';
import type { ConfigRepository, PolicyRow, RateLimitRow } from '../../repositories/config-repository';
import { UnknownMarketError } from '../../shared/errors';
import type { Logger } from '../../logging/logger';
import type { TtlCache } from '../../shared/ttl-cache';
import type { CheckMap } from '../decision/checks/check';
import type {
  CheckConfig,
  CheckType,
  PolicySnapshotEntry,
  ProviderPlan,
  Requester,
  ResolvedPolicy,
} from '../types';

/** The market whose policies apply wherever a market has none of its own. */
const DEFAULT_MARKET = 'ZZ';

/** policies.checks. Each entry's params are then validated by that check's own paramsSchema. */
const CheckListSchema = z.array(z.object({ type: z.string(), params: z.unknown() }).strict()).min(1);

export interface PolicyServiceDeps {
  repo: Pick<ConfigRepository, 'loadPolicyRows' | 'loadRateLimits' | 'findCountry'>;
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
   *  - a market we don't have → the ZZ policies, so those visitors are still checked
   *  - a market that was deactivated → UnknownMarketError
   *  - per provider the market's row beats the ZZ row; no row = the provider doesn't run
   *  - inactive providers are left out; OFF providers are in the snapshot only
   *  - a provider with an invalid check, or none, is treated as OFF, and logged as an error
   */
  async resolve(requester: Requester, market: string): Promise<ResolvedPolicy> {
    return this.deps.cache.getOrLoad(`${requester.id}:${market}`, () => this.load(requester, market));
  }

  private async load(requester: Requester, market: string): Promise<ResolvedPolicy> {
    const { repo } = this.deps;
    const { countryId, isoCodes } = await this.findMarket(requester, market);

    const rows = effectiveRows(await repo.loadPolicyRows(requester.id, isoCodes));
    const runnable = rows.filter((row) => row.mode !== 'OFF').map((row) => row.providerId);
    const limitRows = await repo.loadRateLimits(runnable);

    const plans: ProviderPlan[] = [];
    const snapshot: PolicySnapshotEntry[] = [];
    for (const row of rows) {
      const plan = this.planFor(row, limitRows, requester);
      if (plan) plans.push(plan);
      snapshot.push({ provider: row.providerCode, mode: plan?.mode ?? 'OFF', version: row.version });
    }
    return { countryId, plans, snapshot };
  }

  private async findMarket(requester: Requester, market: string): Promise<{ countryId: number; isoCodes: string[] }> {
    const { repo, log } = this.deps;
    const country = await repo.findCountry(market);
    if (country) {
      if (!country.isActive) throw new UnknownMarketError(`Market "${market}" is not active`);
      return { countryId: country.id, isoCodes: [market, DEFAULT_MARKET] };
    }

    const fallback = await repo.findCountry(DEFAULT_MARKET);
    if (!fallback) throw new Error(`The countries table has no ${DEFAULT_MARKET} row (see db/seed.sql)`);
    // The request is saved under ZZ, so this line (and the request's own log lines) show the real market.
    log.warn({ requester: requester.code, market }, 'market not in the countries table; using the default policies');
    return { countryId: fallback.id, isoCodes: [DEFAULT_MARKET] };
  }

  /** null = this provider doesn't run. */
  private planFor(row: PolicyRow, limitRows: RateLimitRow[], requester: Requester): ProviderPlan | null {
    if (row.mode === 'OFF') return null;
    const checks = this.validChecks(row, requester);
    if (!checks) return null;

    return {
      providerId: row.providerId,
      code: row.providerCode,
      mode: row.mode,
      timeoutMs: row.timeoutMs,
      maxRetries: row.maxRetries,
      onError: row.onError,
      checks,
      rateLimits: limitRows
        .filter((limit) => limit.providerId === row.providerId)
        .map(({ id, limitMax, windowSeconds }) => ({ id, limitMax, windowSeconds })),
      policyVersion: row.version,
    };
  }

  /** null = the list is empty or a check is invalid. We never guess params, and never run only some of the rules. */
  private validChecks(row: PolicyRow, requester: Requester): CheckConfig[] | null {
    const invalid = (issues: unknown, checkType?: string): null => {
      this.deps.log.error(
        { requester: requester.code, market: row.countryIso, provider: row.providerCode, checkType, issues },
        'invalid checks in policy; provider treated as OFF',
      );
      return null;
    };

    const list = CheckListSchema.safeParse(row.checks);
    if (!list.success) return invalid(list.error.issues);

    const checks: CheckConfig[] = [];
    for (const { type, params } of list.data) {
      const check = Object.hasOwn(this.deps.checks, type) ? this.deps.checks[type as CheckType] : undefined;
      if (!check) return invalid('unknown check type', type);
      const parsed = check.paramsSchema.safeParse(params);
      if (!parsed.success) return invalid(parsed.error.issues, type);
      checks.push({ type: check.type, params: parsed.data });
    }
    return checks;
  }
}

/** One row per active provider: the market's own row if there is one, else the ZZ row. */
function effectiveRows(rows: PolicyRow[]): PolicyRow[] {
  const byProvider = new Map<number, PolicyRow>();
  for (const row of rows) {
    if (!row.providerIsActive) continue;
    if (byProvider.has(row.providerId) && row.countryIso === DEFAULT_MARKET) continue;
    byProvider.set(row.providerId, row);
  }
  return [...byProvider.values()];
}
