import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedError } from '@/server/shared/errors';

/** HTTP-level tests for GET /v1/verifications/:id, the only endpoint that returns a decision. */

const fake = vi.hoisted(() => ({
  authenticator: { authenticate: vi.fn() },
  verificationService: { getById: vi.fn() },
}));
vi.mock('@/server/container', () => ({ getContainer: () => fake }));

import { GET } from '@/app/v1/verifications/[id]/route';

const requester = { id: 1, code: 'TPSWEB', flow: 'SURVEY' };
const get = (id: string) =>
  GET(new Request(`http://localhost/v1/verifications/${id}`, { headers: { authorization: 'Bearer test-key' } }), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  fake.authenticator.authenticate.mockResolvedValue(requester);
});

describe('GET /v1/verifications/:id', () => {
  it('returns the record, looked up for the requester that the API key belongs to', async () => {
    fake.verificationService.getById.mockResolvedValue({ status: 'COMPLETED', decision: 'INVALID' });
    const res = await get('some-id');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'COMPLETED', decision: 'INVALID' });
    expect(fake.authenticator.authenticate).toHaveBeenCalledWith('Bearer test-key');
    expect(fake.verificationService.getById).toHaveBeenCalledWith('some-id', requester);
    expect(res.headers.get('access-control-allow-origin')).toBeNull(); // for servers only
  });

  it('401 for a bad key, without a lookup', async () => {
    fake.authenticator.authenticate.mockRejectedValue(new UnauthorizedError('Invalid API key'));
    expect((await get('some-id')).status).toBe(401);
    expect(fake.verificationService.getById).not.toHaveBeenCalled();
  });

  it("404 for an unknown id, and so also for another requester's", async () => {
    fake.verificationService.getById.mockResolvedValue(null);
    expect((await get('some-id')).status).toBe(404);
  });
});
