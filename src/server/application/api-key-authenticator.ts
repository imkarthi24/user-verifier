import type { Requester } from '../domain/types';
import type { ConfigRepository } from '../repositories/config-repository';
import type { Clock } from '../shared/clock';
import { NotImplementedError } from '../shared/errors';
import type { Logger } from '../logging/logger';
import type { TtlCache } from '../shared/ttl-cache';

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
   * TODO(2c):
   *  - key = parseBearer(header) (application/http.ts); missing → UnauthorizedError
   *  - hash = sha256 hex of the key (node:crypto); look up via cache, then repo.findApiKey(hash)
   *  - reject (UnauthorizedError) if: no row, key inactive, requester inactive, expires_at in the past
   *  - cache rejections too (null), so guessing keys doesn't hit the DB
   *  - repo.touchApiKey() at most once a minute per key, NOT awaited (log failures)
   *  - never log the key itself; the first 8 chars (key_prefix) are fine
   */
  async authenticate(_authorizationHeader: string | null): Promise<Requester> {
    void this.deps;
    throw new NotImplementedError('ApiKeyAuthenticator.authenticate', '2c');
  }
}
