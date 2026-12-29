import type { RowDataPacket } from 'mysql2/promise';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getPool } from '@/server/db/pool';
import type { CompletedVerification, ProviderDecision } from '@/server/domain/types';
import { VerificationRepository } from '@/server/repositories/verification-repository';
import { ulidGenerator } from '@/server/shared/id-generator';
import { aPlan, anOkResult } from '@/server/testing/builders';
import { cleanUp, insertProvider, insertRequester } from './test-rows';

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 10, 0, seconds, 123));
const input = { market: 'BR', platform: 'WEB' as const, geoLock: true, projectId: 22, panelistId: 11, dfpScore: 29.5 };
const client = { ip: '203.0.113.7', userAgent: 'UA', retryCount: 1 };

describe('VerificationRepository', () => {
  const repo = new VerificationRepository(getPool());
  let requesterId: number;
  let rd: number;
  let verisoul: number;

  beforeEach(async () => {
    await cleanUp();
    requesterId = await insertRequester('IT_VR');
    [rd, verisoul] = [await insertProvider('it_vr_rd'), await insertProvider('it_vr_vs')];
  });
  afterAll(async () => {
    await cleanUp();
    await getPool().end();
  });

  async function create(): Promise<string> {
    const publicId = ulidGenerator.ulid();
    await repo.create({ publicId, requesterId, input, createdAt: at(0), expiresAt: at(30) });
    return publicId;
  }
  async function claimed() {
    const publicId = await create();
    const claim = await repo.claim(publicId, client, at(1));
    if (typeof claim === 'string') throw new Error(claim);
    return { publicId, id: claim.id, claim };
  }
  const rows = async (sql: string, ...params: unknown[]) => (await getPool().query<RowDataPacket[]>(sql, params))[0];

  const rdDecision = (): ProviderDecision => ({
    plan: aPlan({ providerId: rd, code: 'it_vr_rd', policyVersion: 3 }),
    result: anOkResult({
      score: 72.25, country: 'BR', isDuplicate: false, flags: ['x'], httpStatus: 200, providerReference: 'r'.repeat(200),
      raw: { request: { a: 1 }, response: { text: 'cut \ud83d off' } },
    }),
    checks: [{ type: 'SCORE', passed: false, skipped: false, reason: 'SCORE_ABOVE_THRESHOLD', thresholdUsed: 29.5 }],
    decision: 'INVALID',
    reasons: ['it_vr_rd:SCORE_ABOVE_THRESHOLD'],
  });
  const completed = (...providers: ProviderDecision[]): CompletedVerification => ({
    outcome: { decision: 'INVALID', reasons: ['it_vr_rd:SCORE_ABOVE_THRESHOLD'], resolvedCountry: 'BR', providers },
    policySnapshot: [{ provider: 'it_vr_rd', mode: 'ENFORCE', version: 3 }],
    latencyMs: 1400,
    completedAt: at(5),
  });

  it('claim returns the saved input and requester, and stores the browser details', async () => {
    const { publicId, claim } = await claimed();
    expect(claim).toMatchObject({ requester: { id: requesterId, code: 'IT_VR', flow: 'SURVEY', allowedOrigins: [] } });
    expect(claim.input).toEqual(input);
    const [row] = await rows('SELECT status, market, input, client FROM verification_requests WHERE public_id = ?', publicId);
    const { market, ...rest } = input;
    expect(row).toEqual({ status: 'PROCESSING', market, input: rest, client });
  });

  it('20 parallel claims → exactly one succeeds', async () => {
    const publicId = await create();
    const claims = await Promise.all(Array.from({ length: 20 }, () => repo.claim(publicId, client, at(1))));
    expect(claims.filter((c) => typeof c === 'object')).toHaveLength(1);
    expect(claims.filter((c) => c === 'ALREADY_USED')).toHaveLength(19);
  });

  it('refuses unknown and expired ids', async () => {
    expect(await repo.claim('01UNKNOWN00000000000000000', client, at(1))).toBe('NOT_FOUND');
    expect(await repo.claim(await create(), client, at(30))).toBe('EXPIRED');
  });

  it('saves the full result and reads it back in order', async () => {
    const { publicId, id } = await claimed();
    const skipped: ProviderDecision = {
      plan: aPlan({ providerId: verisoul, code: 'it_vr_vs', mode: 'SHADOW' }),
      result: { status: 'SKIPPED', skipReason: 'NO_TOKEN', flags: [], attemptCount: 0, latencyMs: 0 },
      checks: [], decision: 'VALID', reasons: ['it_vr_vs:NO_TOKEN'],
    };
    await repo.complete(id, completed(rdDecision(), skipped));

    expect(await repo.findByPublicId(publicId, requesterId, at(60))).toEqual({
      verificationId: publicId, status: 'COMPLETED', decision: 'INVALID', reasons: ['it_vr_rd:SCORE_ABOVE_THRESHOLD'], country: 'BR',
      createdAt: '2026-01-01T10:00:00.123Z', completedAt: '2026-01-01T10:00:05.123Z',
      providers: [
        { provider: 'it_vr_rd', mode: 'ENFORCE', policyVersion: 3, status: 'OK', skipReason: null, decision: 'INVALID', score: 72.25, country: 'BR', reasons: ['it_vr_rd:SCORE_ABOVE_THRESHOLD'] },
        { provider: 'it_vr_vs', mode: 'SHADOW', policyVersion: 1, status: 'SKIPPED', skipReason: 'NO_TOKEN', decision: 'VALID', score: null, country: null, reasons: ['it_vr_vs:NO_TOKEN'] },
      ],
    });
    const [saved] = await rows('SELECT pr.*, raw.response_payload FROM provider_results pr JOIN provider_raw_responses raw ON raw.provider_result_id = pr.id WHERE pr.request_id = ?', id);
    expect(saved).toMatchObject({
      is_duplicate: false, vendor_verdict: null, provider_reference: 'r'.repeat(128),
      details: { flags: ['x'], httpStatus: 200, attemptCount: 1, checks: [{ thresholdUsed: 29.5 }] },
      response_payload: { text: 'cut \ufffd off' }, // half an emoji doesn't lose the result
    });
  });

  it('saves a verdict we do not recognise', async () => {
    const { id } = await claimed();
    const decision = rdDecision();
    await repo.complete(id, completed({ ...decision, result: { ...decision.result, verdict: 'OTHER' } }));
    expect(await rows('SELECT vendor_verdict FROM provider_results WHERE request_id = ?', id)).toEqual([{ vendor_verdict: 'OTHER' }]);
  });

  it('writes nothing when one part fails', async () => {
    const { publicId, id } = await claimed();
    const bad = rdDecision();
    bad.plan.providerId = 4_000_000_000; // no such provider
    await expect(repo.complete(id, completed({ ...rdDecision() }, bad))).rejects.toThrow();
    expect(await repo.findByPublicId(publicId, requesterId, at(60))).toMatchObject({ status: 'PROCESSING' });
    expect(await rows('SELECT id FROM provider_results WHERE request_id = ?', id)).toEqual([]);
  });

  it('completes only once', async () => {
    const { id } = await claimed();
    await repo.complete(id, completed());
    await expect(repo.complete(id, completed())).rejects.toThrow('not in PROCESSING');
  });

  it('shows PENDING, then EXPIRED, without decision fields', async () => {
    const publicId = await create();
    const pending = { verificationId: publicId, status: 'PENDING', createdAt: '2026-01-01T10:00:00.123Z', completedAt: null };
    expect(await repo.findByPublicId(publicId, requesterId, at(29))).toEqual(pending);
    expect(await repo.findByPublicId(publicId, requesterId, at(30))).toEqual({ ...pending, status: 'EXPIRED' });
  });

  it("another requester can't read it", async () => {
    const publicId = await create();
    const other = await insertRequester('IT_VR_OTHER');
    expect(await repo.findByPublicId(publicId, other, at(1))).toBeNull();
  });
});
