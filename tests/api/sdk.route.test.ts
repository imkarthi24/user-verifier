import { beforeEach, describe, expect, it, vi } from 'vitest';

/** HTTP-level tests for GET /v1/sdk.js, loaded by the caller's page, with the container mocked out. */

const fake = vi.hoisted(() => ({ sdkScriptService: { getScript: vi.fn() } }));
vi.mock('@/server/container', () => ({ getContainer: () => fake }));

import { GET } from '@/app/api/v1/sdk/route';

const get = (query: string, headers: Record<string, string> = {}) =>
  GET(new Request(`http://localhost/api/v1/sdk${query}`, { headers }), undefined);

beforeEach(() => {
  vi.resetAllMocks();
  fake.sdkScriptService.getScript.mockResolvedValue({ source: 'script();', etag: '"abc"', cacheable: true });
});

describe('GET /v1/sdk.js', () => {
  it('returns cacheable JavaScript for the requester and market', async () => {
    const res = await get('?requester=TPSWEB&market=in');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('script();');
    expect(res.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(res.headers.get('etag')).toBe('"abc"');
    expect(fake.sdkScriptService.getScript).toHaveBeenCalledWith('TPSWEB', 'IN');
  });

  it.each(['"abc"', 'W/"abc"'])('304 without a body when the browser already has it (%s)', async (tag) => {
    const res = await get('?requester=TPSWEB&market=IN', { 'if-none-match': tag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
  });

  it('a script built during a failure is not cached', async () => {
    fake.sdkScriptService.getScript.mockResolvedValue({ source: '', etag: '"x"', cacheable: false });
    expect((await get('')).headers.get('cache-control')).toBe('no-store');
    expect(fake.sdkScriptService.getScript).toHaveBeenCalledWith('', '');
  });
});
