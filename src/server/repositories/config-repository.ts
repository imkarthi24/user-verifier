import type { Pool, RowDataPacket } from 'mysql2/promise';
import type { Decision, Flow, Mode, Requester } from '../domain/types';

/** Row shapes returned to PolicyService / ApiKeyAuthenticator. Already camelCased. */
export interface ApiKeyRow {
  id: number;
  isActive: boolean;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
}

export type RequesterRow = Requester & { isActive: boolean };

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
 * All config queries (read-only, except touchApiKey). Plain SQL with ? placeholders; returns camelCased objects, never raw rows.
 * Every method needs an integration test (tests/integration/) against real MySQL.
 */
export class ConfigRepository {
  constructor(private readonly pool: Pick<Pool, 'execute' | 'query'>) {}

  /** Example of the pattern to follow: execute with placeholders, then map rows to typed values. */
  async activeProviderCodes(): Promise<string[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT code FROM providers WHERE is_active = TRUE ORDER BY code',
    );
    return rows.map((r) => String(r.code));
  }

  async findApiKey(keyHash: string): Promise<{ key: ApiKeyRow; requester: RequesterRow } | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT k.id AS key_id, k.is_active AS key_is_active, k.expires_at, k.last_used_at,
              r.id, r.code, r.flow, r.allowed_origins, r.is_active
         FROM requester_api_keys k
         JOIN requesters r ON r.id = k.requester_id
        WHERE k.key_hash = ?`,
      [keyHash],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      key: { id: row.key_id, isActive: row.key_is_active, expiresAt: row.expires_at, lastUsedAt: row.last_used_at },
      requester: toRequester(row),
    };
  }

  async findRequesterByCode(code: string): Promise<RequesterRow | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT id, code, flow, allowed_origins, is_active FROM requesters WHERE code = ?',
      [code],
    );
    return rows[0] ? toRequester(rows[0]) : null;
  }

  async findCountry(isoCode: string): Promise<{ id: number; isActive: boolean } | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>('SELECT id, is_active FROM countries WHERE iso_code = ?', [
      isoCode,
    ]);
    return rows[0] ? { id: rows[0].id, isActive: rows[0].is_active } : null;
  }

  /** Policy rows for this requester in the given markets (the request's market and 'ZZ'), joined with providers. */
  async loadPolicyRows(requesterId: number, isoCodes: string[]): Promise<PolicyRow[]> {
    if (isoCodes.length === 0) return [];
    // query, not execute: only query expands an array for IN (?). It still escapes every value.
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT c.iso_code, c.id AS country_id, p.id AS provider_id, p.code, p.is_active,
              pol.mode, pol.score_threshold_cap, pol.version, p.timeout_ms, p.max_retries, p.on_error
         FROM policies pol
         JOIN countries c ON c.id = pol.country_id
         JOIN providers p ON p.id = pol.provider_id
        WHERE pol.requester_id = ? AND c.iso_code IN (?)
        ORDER BY p.code, c.iso_code`,
      [requesterId, isoCodes],
    );
    return rows.map((r) => ({
      countryIso: r.iso_code,
      countryId: r.country_id,
      providerId: r.provider_id,
      providerCode: r.code,
      providerIsActive: r.is_active,
      mode: r.mode,
      scoreThresholdCap: r.score_threshold_cap,
      version: r.version,
      timeoutMs: r.timeout_ms,
      maxRetries: r.max_retries,
      onError: r.on_error,
    }));
  }

  async loadChecks(providerIds: number[], flow: Flow): Promise<CheckRow[]> {
    if (providerIds.length === 0) return []; // IN () is a syntax error
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT provider_id, check_type, params, sort_order
         FROM provider_checks
        WHERE provider_id IN (?) AND flow = ? AND is_active = TRUE
        ORDER BY provider_id, sort_order, id`,
      [providerIds, flow],
    );
    return rows.map((r) => ({
      providerId: r.provider_id,
      checkType: r.check_type,
      params: r.params,
      sortOrder: r.sort_order,
    }));
  }

  async loadRateLimits(providerIds: number[]): Promise<RateLimitRow[]> {
    if (providerIds.length === 0) return [];
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT id, provider_id, limit_max, window_seconds
         FROM provider_rate_limits
        WHERE provider_id IN (?) AND is_active = TRUE
        ORDER BY provider_id, id`,
      [providerIds],
    );
    return rows.map((r) => ({
      id: r.id,
      providerId: r.provider_id,
      limitMax: r.limit_max,
      windowSeconds: r.window_seconds,
    }));
  }

  /** Fire-and-forget from ApiKeyAuthenticator; at most once a minute per key. */
  async touchApiKey(id: number, at: Date): Promise<void> {
    // updated_at = updated_at stops ON UPDATE from changing it: using a key is not an edit.
    await this.pool.execute(
      'UPDATE requester_api_keys SET last_used_at = ?, updated_at = updated_at WHERE id = ?',
      [at, id],
    );
  }
}

function toRequester(row: RowDataPacket): RequesterRow {
  return {
    id: row.id,
    code: row.code,
    flow: row.flow,
    allowedOrigins: row.allowed_origins ?? [],
    isActive: row.is_active,
  };
}
