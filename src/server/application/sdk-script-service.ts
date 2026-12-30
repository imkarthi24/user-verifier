import { createHash } from 'node:crypto';
import type { PolicyService } from '../domain/policy/policy-service';
import type { Requester } from '../domain/types';
import type { VendorCredentials } from '../domain/verifier/vendor-credentials';
import type { BrowserLoader } from '../domain/verifier/verifier';
import type { VerifierRegistry } from '../domain/verifier/verifier-registry';
import type { Logger } from '../logging/logger';
import type { ConfigRepository } from '../repositories/config-repository';
import { buildSdkSource } from '../sdk/runtime';
import type { Clock } from '../shared/clock';
import { isApiError } from '../shared/errors';
import { TtlCache } from '../shared/ttl-cache';
import { within } from '../shared/within';

const FRESH_MS = 30_000;
const RETRY_MS = 5_000; // after a failed build
const BUILD_MS = 3_000; // a page is waiting; a stalled database counts as a failed build
const KEEP_MS = 24 * 60 * 60_000; // how long an unused script stays available as the last good copy
const MAX_SCRIPTS = 1_000; // the endpoint is public, so made-up codes must not fill the memory

export interface SdkScript {
  source: string;
  etag: string;
  /** false = built during a failure. Browsers and Front Door must not hold on to it. */
  cacheable: boolean;
}

export interface SdkScriptServiceDeps {
  configRepo: Pick<ConfigRepository, 'findRequesterByCode'>;
  policy: Pick<PolicyService, 'resolve'>;
  credentials: Pick<VendorCredentials, 'get'>;
  registry: Pick<VerifierRegistry, 'get'>;
  publicBaseUrl: string;
  clock: Clock;
  log: Logger;
}

/**
 * Builds /v1/sdk.js: our browser runtime plus one loader per provider that runs for this requester + market.
 * Spec: docs/CLIENT-SDK.md §3.2.
 */
export class SdkScriptService {
  private readonly scripts: TtlCache<{ script: SdkScript; freshUntil: number }>;
  private readonly building = new Map<string, Promise<SdkScript>>();

  constructor(private readonly deps: SdkScriptServiceDeps) {
    this.scripts = new TtlCache(KEEP_MS, deps.clock, MAX_SCRIPTS);
  }

  /** Never throws and always returns working JavaScript, if need be without providers, so that onDone still fires. */
  async getScript(requesterCode: string, market: string): Promise<SdkScript> {
    if (!/^[\w-]{1,50}$/.test(requesterCode) || !/^[A-Z]{2}$/.test(market)) return this.toScript(new Map());

    const key = `${requesterCode}:${market}`;
    const cached = this.scripts.get(key);
    if (cached && this.deps.clock.nowMs() < cached.freshUntil) return cached.script;

    let build = this.building.get(key); // one build at a time per script
    if (!build) {
      build = this.build(key, requesterCode, market, cached?.script).finally(() => this.building.delete(key));
      this.building.set(key, build);
    }
    return build;
  }

  private async build(key: string, requesterCode: string, market: string, previous?: SdkScript): Promise<SdkScript> {
    const log = this.deps.log.child({ requester: requesterCode, market });
    let script: SdkScript;
    let ttlMs = FRESH_MS;
    try {
      script = this.toScript(await within(BUILD_MS, this.loadersFor(requesterCode, market, log)));
    } catch (err) {
      log.error({ err }, previous ? 'sdk.js could not be built; using the last good one' : 'sdk.js could not be built; sent without providers');
      script = previous ?? { ...this.toScript(new Map()), cacheable: false };
      ttlMs = RETRY_MS;
    }
    this.scripts.set(key, { script, freshUntil: this.deps.clock.nowMs() + ttlMs });
    return script;
  }

  private async loadersFor(requesterCode: string, market: string, log: Logger): Promise<Map<string, BrowserLoader>> {
    const loaders = new Map<string, BrowserLoader>();
    const requester = await this.deps.configRepo.findRequesterByCode(requesterCode);
    if (!requester?.isActive) {
      log.warn({}, 'sdk.js requested for an unknown or inactive requester');
      return loaders;
    }

    for (const code of await this.providersFor(requester, market, log)) {
      const credentials = await this.deps.credentials.get(code, requester.code); // logs an error itself when there are none
      if (credentials) loaders.set(code, this.deps.registry.get(code).browserLoader(credentials));
    }
    return loaders;
  }

  /**
   * ENFORCE and SHADOW providers. One that is over its rate limit stays in: /v1/verify then records
   * RATE_LIMITED, and NO_TOKEN keeps meaning that the visitor's browser couldn't get a token.
   */
  private async providersFor(requester: Requester, market: string, log: Logger): Promise<string[]> {
    try {
      return (await this.deps.policy.resolve(requester, market)).plans.map((plan) => plan.code);
    } catch (err) {
      if (!isApiError(err) || err.code !== 'UNKNOWN_MARKET') throw err;
      log.warn({}, 'sdk.js requested for a deactivated market');
      return [];
    }
  }

  private toScript(loaders: Map<string, BrowserLoader>): SdkScript {
    const source = buildSdkSource(`${this.deps.publicBaseUrl}/v1/verify`, loaders);
    return { source, etag: `"${createHash('sha256').update(source).digest('base64url')}"`, cacheable: true };
  }
}
