import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getPool } from '@/server/db/pool';
import { defaultChecks } from '@/server/domain/decision/checks/default-checks';
import { PolicyService } from '@/server/domain/policy/policy-service';
import { silentLogger } from '@/server/logging/logger';
import { ConfigRepository } from '@/server/repositories/config-repository';
import { systemClock } from '@/server/shared/clock';
import { TtlCache } from '@/server/shared/ttl-cache';

/**
 * Needs a migrated database (docker compose up -d, npm run db:up); seed data is not required.
 * Each test runs in a transaction that is rolled back, so nothing is left behind.
 */
describe('ConfigRepository', () => {
  let conn: PoolConnection;
  let repo: ConfigRepository;

  async function insert(table: string, row: Record<string, unknown>): Promise<number> {
    const [result] = await conn.query<ResultSetHeader>('INSERT INTO ?? SET ?', [table, row]);
    return result.insertId;
  }

  beforeEach(async () => {
    conn = await getPool().getConnection();
    await conn.beginTransaction();
    repo = new ConfigRepository(conn);
  });
  afterEach(async () => {
    await conn.rollback();
    conn.release();
  });
  afterAll(() => getPool().end());

  const requester = (row: object = {}) => insert('requesters', { code: 'IT_REQ', name: 'x', flow: 'SURVEY', ...row });
  const provider = (code: string, row: object = {}) => insert('providers', { code, name: 'x', ...row });
  const country = (iso: string, row: object = {}) => insert('countries', { iso_code: iso, name: 'x', ...row });

  it('activeProviderCodes: active ones only', async () => {
    await provider('it_on');
    await provider('it_off', { is_active: false });
    const codes = await repo.activeProviderCodes();
    expect(codes).toContain('it_on');
    expect(codes).not.toContain('it_off');
  });

  describe('findApiKey', () => {
    const hash = 'a'.repeat(64);

    it('returns the key with its requester, correctly typed', async () => {
      const requesterId = await requester({ allowed_origins: '["https://a.example"]', is_active: false });
      const expires = new Date('2030-01-02T03:04:05.678Z');
      const id = await insert('requester_api_keys', {
        requester_id: requesterId, key_prefix: 'aaaaaaaa', key_hash: hash, expires_at: expires,
      });

      expect(await repo.findApiKey(hash)).toEqual({
        key: { id, isActive: true, expiresAt: expires, lastUsedAt: null },
        requester: { id: requesterId, code: 'IT_REQ', flow: 'SURVEY', allowedOrigins: ['https://a.example'], isActive: false },
      });
    });

    it('returns null for an unknown hash', async () => {
      expect(await repo.findApiKey(hash)).toBeNull();
    });
  });

  it('touchApiKey: sets last_used_at and leaves updated_at alone', async () => {
    const id = await insert('requester_api_keys', {
      requester_id: await requester(), key_prefix: 'bbbbbbbb', key_hash: 'b'.repeat(64),
      updated_at: new Date('2020-01-01T00:00:00Z'),
    });
    const at = new Date('2026-05-06T07:08:09.123Z');

    await repo.touchApiKey(id, at);

    const [rows] = await conn.execute<RowDataPacket[]>('SELECT last_used_at, updated_at FROM requester_api_keys WHERE id = ?', [id]);
    expect(rows[0]).toEqual({ last_used_at: at, updated_at: new Date('2020-01-01T00:00:00Z') });
  });

  it('findRequesterByCode', async () => {
    const id = await requester({ flow: 'REGISTRATION' });
    expect(await repo.findRequesterByCode('IT_REQ')).toEqual({
      id, code: 'IT_REQ', flow: 'REGISTRATION', allowedOrigins: [], isActive: true,
    });
    expect(await repo.findRequesterByCode('IT_NOPE')).toBeNull();
  });

  it('findCountry', async () => {
    const id = await country('QQ', { is_active: false });
    expect(await repo.findCountry('QQ')).toEqual({ id, isActive: false });
    expect(await repo.findCountry('QX')).toBeNull();
  });

  it('loadPolicyRows: only this requester and these markets, joined with the provider', async () => {
    const [mine, other] = [await requester(), await requester({ code: 'IT_OTHER' })];
    const providerId = await provider('it_p', { timeout_ms: 1234, max_retries: 2, is_active: false });
    const [qq, qr] = [await country('QQ'), await country('QR')];
    await insert('policies', {
      requester_id: mine, country_id: qq, provider_id: providerId, mode: 'SHADOW', score_threshold_cap: 62.5, version: 3,
    });
    await insert('policies', { requester_id: mine, country_id: qr, provider_id: providerId, mode: 'ENFORCE' });
    await insert('policies', { requester_id: other, country_id: qq, provider_id: providerId, mode: 'ENFORCE' });

    expect(await repo.loadPolicyRows(mine, ['QQ', 'QX'])).toEqual([
      {
        countryIso: 'QQ', countryId: qq, providerId, providerCode: 'it_p', providerIsActive: false, mode: 'SHADOW',
        scoreThresholdCap: 62.5, version: 3, timeoutMs: 1234, maxRetries: 2, onError: 'VALID',
      },
    ]);
    expect(await repo.loadPolicyRows(mine, ['QQ', 'QR'])).toHaveLength(2);
    expect(await repo.loadPolicyRows(mine, [])).toEqual([]);
  });

  it('loadChecks: active, for the flow, in sort order, with params parsed', async () => {
    const [a, b] = [await provider('it_a'), await provider('it_b')];
    const check = (provider_id: number, check_type: string, sort_order: number, row: object = {}) =>
      insert('provider_checks', { provider_id, flow: 'SURVEY', check_type, sort_order, ...row });
    await check(a, 'COUNTRY', 2, { params: '{"when":"ALWAYS"}' });
    await check(a, 'DUPLICATE', 1);
    await check(a, 'SCORE', 3, { is_active: false });
    await check(a, 'VERDICT', 4, { flow: 'REGISTRATION' });
    await check(b, 'DUPLICATE', 1);

    expect(await repo.loadChecks([a], 'SURVEY')).toEqual([
      { providerId: a, checkType: 'DUPLICATE', params: null, sortOrder: 1 },
      { providerId: a, checkType: 'COUNTRY', params: { when: 'ALWAYS' }, sortOrder: 2 },
    ]);
    expect(await repo.loadChecks([a, b], 'SURVEY')).toHaveLength(3);
    expect(await repo.loadChecks([], 'SURVEY')).toEqual([]);
  });

  it('loadRateLimits: active ones only', async () => {
    const providerId = await provider('it_a');
    const id = await insert('provider_rate_limits', { provider_id: providerId, limit_max: 10, window_seconds: 60 });
    await insert('provider_rate_limits', { provider_id: providerId, limit_max: 99, window_seconds: 60, is_active: false });

    expect(await repo.loadRateLimits([providerId])).toEqual([{ id, providerId, limitMax: 10, windowSeconds: 60 }]);
    expect(await repo.loadRateLimits([])).toEqual([]);
  });

  it('works with PolicyService: a market we do not have gets the ZZ policies', async () => {
    await conn.query("INSERT IGNORE INTO countries (iso_code, name) VALUES ('ZZ', 'Default')");
    const zz = (await repo.findCountry('ZZ'))!.id;
    const [requesterId, providerId] = [await requester(), await provider('it_p')];
    await insert('policies', { requester_id: requesterId, country_id: zz, provider_id: providerId, mode: 'ENFORCE' });
    await insert('provider_checks', {
      provider_id: providerId, flow: 'SURVEY', check_type: 'SCORE', params: '{"direction":"AT_LEAST","cap":75}',
    });
    const policy = new PolicyService({ repo, checks: defaultChecks, cache: new TtlCache(30_000, systemClock), log: silentLogger });

    const resolved = await policy.resolve({ id: requesterId, code: 'IT_REQ', flow: 'SURVEY', allowedOrigins: [] }, 'QX');

    expect(resolved.countryId).toBe(zz);
    expect(resolved.plans).toMatchObject([
      { code: 'it_p', mode: 'ENFORCE', checks: [{ type: 'SCORE', params: { direction: 'AT_LEAST', cap: 75 } }] },
    ]);
  });
});
