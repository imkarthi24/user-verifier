import type { PolicyService } from '../domain/policy/policy-service';
import type { ClientAsset } from '../domain/providers/verifier';
import type { VerifierRegistry } from '../domain/providers/verifier-registry';
import type { RateLimiter } from '../domain/ratelimit/rate-limiter';
import type { ConfigRepository } from '../repositories/config-repository';
import { NotImplementedError } from '../shared/errors';

export interface ClientConfig {
  providers: { code: string; assets: ClientAsset[] }[];
}

export interface ClientConfigServiceDeps {
  repo: Pick<ConfigRepository, 'findRequesterByCode'>;
  policy: Pick<PolicyService, 'resolve'>;
  rateLimiter: RateLimiter;
  registry: Pick<VerifierRegistry, 'get'>;
}

/** What GET /v1/client/config returns: the browser SDKs this requester + market should load. */
export class ClientConfigService {
  constructor(private readonly deps: ClientConfigServiceDeps) {}

  /**
   * TODO(4):
   *  - requester by code (unknown / inactive → NotFoundError); origin not in allowedOrigins → ForbiddenError
   *  - policy.resolve(requester, market)
   *  - drop providers where rateLimiter.isOver(plan.rateLimits) (READ-ONLY, never consume)
   *  - return registry.get(code).clientAssets() for the rest
   */
  async getConfig(_requesterCode: string, _market: string, _origin: string | null): Promise<ClientConfig> {
    void this.deps;
    throw new NotImplementedError('ClientConfigService.getConfig', '4');
  }
}
