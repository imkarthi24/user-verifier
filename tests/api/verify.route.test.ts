import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotImplementedError, UnauthorizedError } from '@/server/shared/errors';

/** HTTP-level tests for POST /v1/verify with the container mocked out. */

const fake = vi.hoisted(() => ({
  authenticator: { authenticate: vi.fn() },
  verificationService: { verify: vi.fn(), getById: vi.fn() },
}));
vi.mock('@/server/container', () => ({ getContainer: () => fake }));

import { POST } from '@/app/api/v1/verify/route';

const requester = { id: 1, code: 'TPSWEB', flow: 'SURVEY', allowedOrigins: [] };
const validBody = { market: 'in', dfpScore: 60, tokens: { verisoul: { sessionId: 's' } } };

function post(body: unknown, headers: Record<string, string> = { authorization: 'Bearer test-key' }) {
  return POST(
    new Request('http://localhost/api/v1/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    undefined,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  fake.authenticator.authenticate.mockResolvedValue(requester);
  fake.verificationService.verify.mockResolvedValue({
    verificationId: '01TEST',
    decision: 'VALID',
    reasons: [],
    country: null,
    providers: [],
  });
});

describe('POST /v1/verify', () => {
  it('200 with the service result, and normalizes the body before calling the service', async () => {
    const res = await post(validBody);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ verificationId: '01TEST', decision: 'VALID' });
    expect(fake.verificationService.verify).toHaveBeenCalledWith(
      requester,
      expect.objectContaining({ market: 'IN', platform: 'WEB', geoLock: false, retryCount: 0 }),
    );
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('401 when authentication fails, without calling the service', async () => {
    fake.authenticator.authenticate.mockRejectedValue(new UnauthorizedError('Invalid API key'));

    const res = await post(validBody);

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: 'UNAUTHORIZED', message: 'Invalid API key' } });
    expect(fake.verificationService.verify).not.toHaveBeenCalled();
  });

  it('400 with field details for an invalid body', async () => {
    const res = await post({ market: 'INDIA', dfpScore: 150 });

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details.map((d: { path: string }) => d.path)).toEqual(expect.arrayContaining(['market', 'dfpScore']));
  });

  it('400 for unknown fields (strict body)', async () => {
    const res = await post({ ...validBody, dfp_score: 60 });

    expect(res.status).toBe(400);
  });

  it('400 for malformed JSON', async () => {
    const res = await post('{not json');

    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe('Body must be valid JSON');
  });

  it('501 while a dependency is still a skeleton', async () => {
    fake.authenticator.authenticate.mockRejectedValue(new NotImplementedError('ApiKeyAuthenticator.authenticate', '2c'));

    const res = await post(validBody);

    expect(res.status).toBe(501);
    expect((await res.json()).error.code).toBe('NOT_IMPLEMENTED');
  });

  it('500 without internal details for unexpected errors', async () => {
    fake.verificationService.verify.mockRejectedValue(new Error('secret internal detail'));

    const res = await post(validBody);

    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret internal detail');
    expect(JSON.parse(text).error.details.requestId).toBeTruthy();
  });
});
