import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '@/server/db/pool';
import realSession from '@/server/domain/providers/verisoul/__fixtures__/sandbox-real.json';
import { cleanUp, insertRequester, insertRow } from './test-rows';

/**
 * The real routes, container and adapter on real MySQL, with a local stand-in for Verisoul's API.
 * Needs the seeded "verisoul" provider. Each run counts 1 call against its daily limit in the local database.
 */

const KEY = 'full-flow-test-key';
const vendorCalls: { url?: string; apiKey?: unknown; body: unknown }[] = [];
let vendor: Server;

beforeAll(async () => {
  vendor = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    vendorCalls.push({ url: req.url, apiKey: req.headers['x-api-key'], body: JSON.parse(text) });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(realSession));
  });
  await new Promise<void>((resolve) => vendor.listen(0, '127.0.0.1', resolve));
  vi.stubEnv('VERISOUL_API_URL', `http://127.0.0.1:${(vendor.address() as AddressInfo).port}`);
  vi.stubEnv('VERISOUL_SDK_HOST', 'js.verisoul.test');
  vi.stubEnv('KEY_VAULT_URL', undefined);
  vi.stubEnv('VENDOR_VERISOUL_IT_VR_FLOW', JSON.stringify({ apiKey: 'vendor-secret', projectId: 'project-1' }));

  await cleanUp();
  const requesterId = await insertRequester('IT_VR_FLOW');
  await insertRow('requester_api_keys', {
    requester_id: requesterId, key_prefix: KEY.slice(0, 8), key_hash: createHash('sha256').update(KEY).digest('hex'),
  });
  await getPool().query(
    `INSERT INTO policies (requester_id, country_id, provider_id, mode, checks)
     SELECT ?, c.id, p.id, 'ENFORCE', ? FROM countries c JOIN providers p ON p.code = 'verisoul' WHERE c.iso_code = 'ZZ'`,
    [requesterId, JSON.stringify([{ type: 'SCORE', params: { direction: 'AT_MOST', cap: 10 } }])],
  );
});

afterAll(async () => {
  vi.unstubAllEnvs();
  vendor.close();
  await cleanUp();
  await getPool().end();
});

it('create → sdk.js → verify → read', async () => {
  const [verifications, sdk, verify, result] = await Promise.all([
    import('@/app/v1/verifications/route'),
    import('@/app/v1/sdk.js/route'),
    import('@/app/v1/verify/route'),
    import('@/app/v1/verifications/[id]/route'),
  ]);
  const authorization = `Bearer ${KEY}`;
  const post = (path: string, body: unknown, headers = {}) =>
    new Request(`http://localhost${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

  // The caller's server
  const created = await verifications.POST(
    post('/v1/verifications', { market: 'IN', projectId: 22, panelistId: 11, uniqueId: 'u-1' }, { authorization }), undefined);
  expect(created.status).toBe(201);
  const { verificationId, sdkUrl } = await created.json();

  // The visitor's browser
  const script = await (await sdk.GET(new Request(sdkUrl), undefined)).text();
  expect(script).toContain('project-1');
  expect(script).not.toContain('vendor-secret');
  const body = { verificationId, tokens: { verisoul: { sessionId: 'ses-1' } } };
  const verified = await verify.POST(post('/v1/verify', body), undefined);
  expect([verified.status, await verified.json()]).toEqual([200, { status: 'COMPLETED' }]);
  expect((await verify.POST(post('/v1/verify', body), undefined)).status).toBe(409);
  expect(vendorCalls).toEqual([
    { url: '/session/authenticate', apiKey: 'vendor-secret', body: expect.objectContaining({ session_id: 'ses-1' }) },
  ]);

  // The caller's server again. The sample's score is 22.54, over the policy's limit of 10.
  const read = await result.GET(new Request('http://localhost/', { headers: { authorization } }), {
    params: Promise.resolve({ id: verificationId }),
  });
  expect(await read.json()).toMatchObject({
    status: 'COMPLETED', decision: 'INVALID', reasons: ['verisoul:SCORE_ABOVE_THRESHOLD'], country: 'IN',
    providers: [{ provider: 'verisoul', mode: 'ENFORCE', status: 'OK', score: 22.54 }],
  });

  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM provider_raw_responses rr JOIN provider_results pr ON pr.id = rr.provider_result_id
       JOIN verification_requests v ON v.id = pr.request_id WHERE v.public_id = ?`, [verificationId]);
  expect(rows[0]!.n).toBe('1'); // COUNT is a BIGINT, which the pool returns as text
});
