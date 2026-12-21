import type { Pool, RowDataPacket } from 'mysql2/promise';
import type { Decision, Flow, Mode, Requester } from '../domain/types';
import { NotImplementedError } from '../shared/errors';

/** Row shapes returned to PolicyService / ApiKeyAuthenticator. Already camelCased. */
export interface ApiKeyRow {
  id: number;
  isActive: boolean;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
}

export interface PolicyRow {
  countryIso: string; // the market code, or 'ZZ' for the default row
  countryId: number;
  providerId: number;
  providerCode: string;
  providerIsActive: boolean;
  mode: Mode;
  scoreThresholdCap: number | null;
  version: number;
  timeoutMs: number;
  maxRetries: number;
  onError: Decision;
}

export interface CheckRow {
  providerId: number;
  checkType: string; // validated against CheckType by PolicyService
  params: unknown;
  sortOrder: number;
}

export interface RateLimitRow {
  id: number;
  providerId: number;
  limitMax: number;
  windowSeconds: number;
}

/**
 * All read-only config queries. Plain SQL with ? placeholders; returns camelCased objects, never raw rows.
 * Every method needs an integration test (tests/integration/) against real MySQL.
 */
export class ConfigRepository {
  constructor(private readonly pool: Pool) {}

  /** Example of the pattern to follow: execute with placeholders, then map rows to typed values. */
  async activeProviderCodes(): Promise<string[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT code FROM providers WHERE is_active = TRUE ORDER BY code',
    );
    return rows.map((r) => String(r.code));
  }

  async findApiKey(_keyHash: string): Promise<{ key: ApiKeyRow; requester: Requester & { isActive: boolean } } | null> {
    // TODO(2c): requester_api_keys JOIN requesters WHERE key_hash = ?
    throw new NotImplementedError('ConfigRepository.findApiKey', '2c');
  }

  async findRequesterByCode(_code: string): Promise<(Requester & { isActive: boolean }) | null> {
    // TODO(2c)
    throw new NotImplementedError('ConfigRepository.findRequesterByCode', '2c');
  }

  async findCountry(_isoCode: string): Promise<{ id: number; isActive: boolean } | null> {
    // TODO(2c)
    throw new NotImplementedError('ConfigRepository.findCountry', '2c');
  }

  /** Policy rows for this requester in the given markets (the request's market and 'ZZ'), joined with providers. */
  async loadPolicyRows(_requesterId: number, _isoCodes: string[]): Promise<PolicyRow[]> {
    // TODO(2c): policies JOIN countries JOIN providers WHERE requester_id = ? AND countries.iso_code IN (?)
    //   Use pool.query (not execute) for the IN list: mysql2 expands arrays safely there.
    throw new NotImplementedError('ConfigRepository.loadPolicyRows', '2c');
  }

  async loadChecks(_providerIds: number[], _flow: Flow): Promise<CheckRow[]> {
    // TODO(2c): provider_checks WHERE provider_id IN (?) AND flow = ? AND is_active ORDER BY provider_id, sort_order
    throw new NotImplementedError('ConfigRepository.loadChecks', '2c');
  }

  async loadRateLimits(_providerIds: number[]): Promise<RateLimitRow[]> {
    // TODO(2c): provider_rate_limits WHERE provider_id IN (?) AND is_active
    throw new NotImplementedError('ConfigRepository.loadRateLimits', '2c');
  }

  /** Fire-and-forget from ApiKeyAuthenticator; at most once a minute per key. */
  async touchApiKey(_id: number, _at: Date): Promise<void> {
    // TODO(2c)
    throw new NotImplementedError('ConfigRepository.touchApiKey', '2c');
  }
}
