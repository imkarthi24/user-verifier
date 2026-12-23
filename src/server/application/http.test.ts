import { describe, expect, it, vi } from 'vitest';
import { NotImplementedError, UnauthorizedError } from '../shared/errors';
import { withErrorHandling } from './http';

const req = () => new Request('http://localhost/v1/verify', { method: 'POST' });
const throwing = (err: unknown) => withErrorHandling(async () => { throw err; });

describe('withErrorHandling', () => {
  it('maps ApiError subclasses to their status', async () => {
    const res = await throwing(new UnauthorizedError('Invalid API key'))(req(), undefined);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: 'UNAUTHORIZED', message: 'Invalid API key' } });
  });

  it('maps NotImplementedError to 501', async () => {
    const res = await throwing(new NotImplementedError('X.y', '2c'))(req(), undefined);
    expect(res.status).toBe(501);
  });

  it('hides unexpected errors behind a 500 with a request id', async () => {
    const res = await throwing(new Error('boom'))(req(), undefined);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain('boom');
    expect(res.headers.get('x-request-id')).toBe(body.error.details.requestId);
  });

  // Next.js loads errors.ts more than once (instrumentation bundle vs route bundle, hot reload).
  // Errors created by another copy of the module must still map correctly.
  it('recognises errors created by a second copy of the errors module', async () => {
    vi.resetModules();
    const copy = await import('../shared/errors');
    expect(copy.UnauthorizedError).not.toBe(UnauthorizedError); // really a different class

    expect((await throwing(new copy.UnauthorizedError('nope'))(req(), undefined)).status).toBe(401);
    expect((await throwing(new copy.NotImplementedError('X.y', '2c'))(req(), undefined)).status).toBe(501);
  });
});
