import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError, NotFoundError } from '@/server/shared/errors';

/** HTTP-level tests for POST /v1/verify, called by the browser, with the container mocked out. */

const fake = vi.hoisted(() => ({ verificationService: { complete: vi.fn() } }));
vi.mock('@/server/container', () => ({ getContainer: () => fake }));

import { OPTIONS, POST } from '@/app/api/v1/verify/route';

const verificationId = '01JF8Z3K7Q2M5N9P4R6S8T0V1W';
const validBody = { verificationId, tokens: { verisoul: { sessionId: 's' } } };

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new Request('http://localhost/api/v1/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://survey.example.test', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    undefined,
  );

beforeEach(() => {
  vi.resetAllMocks();
});

describe('POST /v1/verify', () => {
  it('needs no API key, passes on the browser details, and replies without the decision', async () => {
    fake.verificationService.complete.mockResolvedValue({ decision: 'INVALID' }); // even if the service returned one
    const res = await post(validBody, { 'x-azure-clientip': '203.0.113.7', 'user-agent': 'x'.repeat(600) });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'COMPLETED' });
    expect(fake.verificationService.complete).toHaveBeenCalledWith(
      { ...validBody, clientRetryCount: 0 },
      { ip: '203.0.113.7', userAgent: 'x'.repeat(512) },
    );
  });

  it('ignores an IP that is not one', async () => {
    await post(validBody, { 'x-azure-clientip': "1' OR 1=1" });
    expect(fake.verificationService.complete.mock.calls[0]![1].ip).toBeUndefined();
  });

  it.each([
    [new NotFoundError('x'), 404],
    [new ConflictError('x'), 409],
    [new Error('secret internal detail'), 500],
  ])('%s → %i, readable by the page, without internals', async (error, status) => {
    fake.verificationService.complete.mockRejectedValue(error);
    const res = await post(validBody);
    expect(res.status).toBe(status);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.text()).not.toContain('secret internal detail');
  });

  it.each([
    { name: 'malformed JSON', body: '{not json' },
    { name: 'an id that cannot be one', body: { ...validBody, verificationId: 'abc' } },
    { name: 'inputs that only the caller may send', body: { ...validBody, dfpScore: 100 } },
  ])('400 for $name', async ({ body }) => {
    expect((await post(body)).status).toBe(400);
    expect(fake.verificationService.complete).not.toHaveBeenCalled();
  });

  it('413 over 8 KB', async () => {
    const tokens = { a: { t: 'x'.repeat(4096) }, b: { t: 'x'.repeat(4096) } };
    expect((await post({ verificationId, tokens })).status).toBe(413);
    expect(fake.verificationService.complete).not.toHaveBeenCalled();
  });

  it('answers the browser preflight', () => {
    const res = OPTIONS();
    expect(res.status).toBe(204);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'Content-Type',
    });
  });
});
