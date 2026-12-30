import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedError, UnknownMarketError } from '@/server/shared/errors';

/** HTTP-level tests for POST /v1/verifications, called by the caller's server, with the container mocked out. */

const fake = vi.hoisted(() => ({
  authenticator: { authenticate: vi.fn() },
  verificationService: { create: vi.fn() },
}));
vi.mock('@/server/container', () => ({ getContainer: () => fake }));

import { POST } from '@/app/api/v1/verifications/route';

const survey = { id: 1, code: 'TPSWEB', flow: 'SURVEY' };
const registration = { id: 2, code: 'TPS_REG', flow: 'REGISTRATION' };
const validBody = { market: 'in', projectId: 22, panelistId: 11, uniqueId: 'u-1', dfpScore: 29 };

const post = (body: unknown) =>
  POST(
    new Request('http://localhost/api/v1/verifications', {
      method: 'POST',
      headers: { authorization: 'Bearer test-key' },
      body: JSON.stringify(body),
    }),
    undefined,
  );

beforeEach(() => {
  vi.resetAllMocks();
  fake.authenticator.authenticate.mockResolvedValue(survey);
  fake.verificationService.create.mockResolvedValue({ verificationId: 'v' });
});

describe('POST /v1/verifications', () => {
  it('201 with the service result, and normalizes the body first', async () => {
    const res = await post(validBody);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ verificationId: 'v' });
    expect(res.headers.get('access-control-allow-origin')).toBeNull(); // for servers only
    expect(fake.verificationService.create).toHaveBeenCalledWith(survey, { ...validBody, market: 'IN', platform: 'WEB', geoLock: false });
  });

  it('401 for a bad key, before looking at the body', async () => {
    fake.authenticator.authenticate.mockRejectedValue(new UnauthorizedError('Invalid API key'));
    expect((await post({})).status).toBe(401);
    expect(fake.verificationService.create).not.toHaveBeenCalled();
  });

  it.each([
    { requester: survey, body: {}, missing: ['market', 'uniqueId', 'projectId', 'panelistId'] },
    { requester: registration, body: {}, missing: ['market', 'uniqueId'] },
  ])('400 naming every missing field: $requester.flow', async ({ requester, body, missing }) => {
    fake.authenticator.authenticate.mockResolvedValue(requester);
    const res = await post(body);
    expect(res.status).toBe(400);
    const { error } = await res.json();
    expect(error.details.map((d: { path: string }) => d.path).sort()).toEqual([...missing].sort());
  });

  it('a registration needs only the market and uniqueId', async () => {
    fake.authenticator.authenticate.mockResolvedValue(registration);
    expect((await post({ market: 'IN', uniqueId: 'u-1' })).status).toBe(201);
  });

  it('400 for unknown fields, bad values and a deactivated market', async () => {
    expect((await post({ ...validBody, dfp_score: 60 })).status).toBe(400);
    expect((await post({ ...validBody, dfpScore: 150 })).status).toBe(400);
    fake.verificationService.create.mockRejectedValue(new UnknownMarketError('Market "IN" is not active'));
    const res = await post(validBody);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('UNKNOWN_MARKET');
  });
});
