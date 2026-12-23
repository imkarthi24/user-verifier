import { createHash } from 'node:crypto';
import type { Requester } from '../domain/types';
import type { ConfigRepository } from '../repositories/config-repository';
import type { Clock } from '../shared/clock';
import { UnauthorizedError } from '../shared/errors';
import type { Logger } from '../logging/logger';
import type { TtlCache } from '../shared/ttl-cache';
import { parseBearer } from './http';

const TOUCH_INTERVAL_MS = 60_000;

export interface ApiKeyAuthenticatorDeps {
  repo: Pick<ConfigRepository, 'findApiKey' | 'touchApiKey'>;
  cache: TtlCache<Requester | null>; // 60 s TTL; null = cached rejection
  clock: Clock;
  log: Logger;
}

/** "Authorization: Bearer <key>" → Requester. Spec: docs/CLASS-ARCHITECTURE.md §4.2. */
export class ApiKeyAuthenticator {
  constructor(private readonly deps: ApiKeyAuthenticatorDeps) {}

  /**
   * Throws UnauthorizedError with the same message for every rejected key; the log has the reason.
   * Results are cached for 60 s, rejections too, so a revoked or expired key can work for up to 60 s more.
   */
  async authenticate(authorizationHeader: string | null): Promise<Requester> {
    const key = parseBearer(authorizationHeader);
    if (!key) throw new UnauthorizedError('Missing or malformed Authorization header');

    const hash = createHash('sha256').update(key).digest('hex'); // same as scripts/create-api-key.mjs
    const requester = await this.deps.cache.getOrLoad(hash, () => this.load(hash, key.slice(0, 8)));
    if (!requester) throw new UnauthorizedError('Invalid API key');
    return requester;
  }

  /** Runs at most once a minute per key (the cache), so last_used_at is updated at most that often. */
  private async load(hash: string, keyPrefix: string): Promise<Requester | null> {
    const { repo, clock, log } = this.deps;
    const found = await repo.findApiKey(hash);
    const now = clock.now();

    const rejection = !found
      ? 'unknown key'
      : !found.key.isActive
        ? 'key inactive'
        : found.key.expiresAt && found.key.expiresAt <= now
          ? 'key expired'
          : !found.requester.isActive
            ? 'requester inactive'
            : null;
    if (!found || rejection) {
      log.warn({ keyPrefix, requester: found?.requester.code, reason: rejection }, 'API key rejected');
      return null;
    }

    const { key } = found;
    // Another instance may have updated it already.
    if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() >= TOUCH_INTERVAL_MS) {
      // Not awaited: the request must not wait for, or fail because of, this write.
      repo.touchApiKey(key.id, now).catch((err: unknown) => log.error({ err, keyPrefix }, 'failed to update last_used_at'));
    }

    const { id, code, flow, allowedOrigins } = found.requester;
    return { id, code, flow, allowedOrigins };
  }
}
