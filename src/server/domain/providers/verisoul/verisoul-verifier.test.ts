import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adapterDeps, runLoader } from '../../../testing/adapter-setup';
import { VerdictCheck } from '../../decision/checks/verdict-check';
import type { VerifyContext } from '../../types';
// From Verisoul's API reference (personal fields removed).
import documented from '../../../../../tests/fixtures/verisoul/documented-real.json';
// From the sandbox, saved by `npm run verisoul:test-page` (personal fields replaced).
import sandboxReal from '../../../../../tests/fixtures/verisoul/sandbox-real.json';
import { VerisoulVerifier } from './verisoul-verifier';

const config = { apiUrl: 'https://api.example.test/', sdkHost: 'sdk.example.test' };
const credentials = { apiKey: 'SECRET-KEY', projectId: 'proj-1' };
const opts = { timeoutMs: 1000, maxRetries: 0 };
const ctx: VerifyContext = {
  requesterCode: 'TPSWEB', credentials, clientData: { sessionId: 'ses-1' }, expectedCountry: 'IN',
  panelistId: 11, projectId: 22, sampleId: 33, campaignId: 44, uniqueId: 'u-55',
};

function setup(body: unknown = documented, status = 200) {
  const { deps, request, logged } = adapterDeps({ status, body });
  return { verifier: new VerisoulVerifier(config, deps), request, logged };
}

/** The documented response with other values, as a test case. */
const answer = (top: object, session: object = {}) => ({ ...documented, ...top, session: { ...documented.session, ...session } });

describe('VerisoulVerifier', () => {
  it('sends the same request as the calling apps do today', async () => {
    const { verifier, request } = setup();
    await verifier.verify(ctx, opts);
    expect(request).toHaveBeenCalledExactlyOnceWith({
      method: 'POST',
      url: 'https://api.example.test/session/authenticate',
      headers: { 'x-api-key': 'SECRET-KEY', accept: 'application/json' },
      body: {
        session_id: 'ses-1',
        account: {
          id: '11-22',
          group: '22',
          metadata: { UniqueId: 'u-55', ProjectId: '22', SampleId: '33', CampaignId: '44', Country: 'IN' },
        },
      },
      signal: expect.any(AbortSignal),
    });
  });

  it('a registration has no panelist or project yet: uniqueId is the account', async () => {
    const { verifier, request } = setup();
    await verifier.verify({ ...ctx, panelistId: undefined, projectId: undefined }, opts);
    expect(request.mock.calls[0]![0].body).toMatchObject({ account: { id: 'u-55' } });
    expect(request.mock.calls[0]![0].body).not.toHaveProperty('account.group');
  });

  it('leaves unknown metadata out', async () => {
    const { verifier, request } = setup();
    await verifier.verify({ ...ctx, uniqueId: undefined, sampleId: undefined, projectId: 2, expectedCountry: 'WW' }, opts);
    expect(request.mock.calls[0]![0].body).toMatchObject({ account: { metadata: { ProjectId: '2' } } });
    expect(JSON.stringify(request.mock.calls[0]![0].body)).not.toMatch(/Country|UniqueId|SampleId/);
  });

  it('maps the documented response', async () => {
    expect(await setup().verifier.verify(ctx, opts)).toMatchObject({
      status: 'OK', httpStatus: 200, attemptCount: 1,
      providerReference: documented.session_id, verdict: 'REAL', score: 17, country: 'US', isDuplicate: false, flags: [],
    });
  });

  it('maps a real sandbox response, which has the signals the verdict rule needs', async () => {
    expect(await setup(sandboxReal).verifier.verify(ctx, opts)).toMatchObject({
      status: 'OK', verdict: 'REAL', score: 22.54, country: 'IN', isDuplicate: false, flags: [],
    });
    expect(sandboxReal.session.risk_signals).toMatchObject({ vpn: false, location_spoofing: false });
  });

  it.each([
    ['Fake', 'FAKE'],
    [' real ', 'REAL'],
    ['Suspicious', 'OTHER'],
    ['', undefined],
    [null, undefined],
  ])('decision %j → verdict %j', async (decision, verdict) => {
    const result = await setup(answer({ decision })).verifier.verify(ctx, opts);
    expect(result).toMatchObject({ status: 'OK' });
    expect(result.verdict).toBe(verdict);
  });

  it('maps risk signals, a multi-account score and an unknown country', async () => {
    const body = answer({ multiple_accounts: 0.5 }, { true_country_code: 'WW', risk_signals: { vpn: true, proxy: false, tor: null } });
    const result = await setup(body).verifier.verify(ctx, opts);
    expect(result).toMatchObject({ status: 'OK', flags: ['vpn'], isDuplicate: true });
    expect(result.country).toBeUndefined();
  });

  it.each([
    { name: 'exactly vpn + location_spoofing', signals: { vpn: true, location_spoofing: true, proxy: false }, passes: true },
    { name: 'one more signal', signals: { vpn: true, location_spoofing: true, proxy: true }, passes: false },
    { name: 'only vpn', signals: { vpn: true, location_spoofing: false }, passes: false },
  ])("today's rule on a Fake with $name → passes: $passes", async ({ signals, passes }) => {
    const body = answer({ decision: 'Fake' }, { true_country_code: 'IN', risk_signals: signals });
    const result = await setup(body).verifier.verify(ctx, opts);
    const rule = { allowedFlags: ['vpn', 'location_spoofing'], requireAllAllowedFlags: true, requireCountryMatch: true };
    expect(new VerdictCheck().run(result, { expectedCountry: 'IN', geoLock: false }, rule).passed).toBe(passes);
  });

  it.each([
    { name: 'an empty object', body: {} },
    { name: 'text', body: '<html>' },
    { name: 'no decision field', body: answer({ decision: undefined }) },
    { name: 'a score out of range', body: answer({ account_score: 17 }) },
  ])('ERROR for an unexpected body: $name', async ({ body }) => {
    expect(await setup(body).verifier.verify(ctx, opts)).toMatchObject({ status: 'ERROR', raw: { response: body } });
  });

  it('ERROR with the HTTP status for a non-2xx', async () => {
    const result = await setup({ message: 'bad key' }, 401).verifier.verify(ctx, opts);
    expect(result).toMatchObject({ status: 'ERROR', httpStatus: 401 });
  });

  it('uses the keys of the requester in the context', async () => {
    const { verifier, request } = setup();
    await verifier.verify({ ...ctx, credentials: { apiKey: 'OTHER', projectId: 'p2' } }, opts);
    expect(request.mock.calls[0]![0].headers).toMatchObject({ 'x-api-key': 'OTHER' });
  });

  it.each([
    { name: 'sessionId', ctx: { ...ctx, clientData: {} } },
    { name: 'panelistId', ctx: { ...ctx, panelistId: undefined } },
    { name: 'projectId', ctx: { ...ctx, projectId: undefined } },
  ])('does not call Verisoul without $name', async ({ ctx: incomplete }) => {
    const { verifier, request } = setup();
    expect(await verifier.verify(incomplete, opts)).toMatchObject({ status: 'ERROR' });
    expect(request).not.toHaveBeenCalled();
  });

  it('never puts the API key in the result, the log or the browser config', async () => {
    for (const status of [200, 401]) {
      const { verifier, logged } = setup(documented, status);
      const result = await verifier.verify(ctx, opts);
      expect(JSON.stringify([result, verifier.browserLoader(credentials)]) + logged()).not.toContain('SECRET-KEY');
    }
  });
});

describe('Verisoul browser loader', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function page(session: () => Promise<unknown>, loads = true) {
    const window: { Verisoul?: unknown } = {};
    const script = { attributes: {} as Record<string, string>, src: '', onload: () => {}, onerror: () => {},
      setAttribute(name: string, value: string) { this.attributes[name] = value; } };
    const appendChild = vi.fn(() => {
      if (loads) window.Verisoul = { session };
      (loads ? script.onload : script.onerror)();
    });
    const { source, config: publicConfig } = setup().verifier.browserLoader(credentials);
    const run = () => {
      const result = runLoader(source, publicConfig, { window, document: { createElement: () => script, head: { appendChild } } });
      result.catch(() => {}); // handled by the test, but only after the timers have run
      return result;
    };
    return { run, script, appendChild };
  }

  it('loads the SDK and returns the session id', async () => {
    const { run, script } = page(async () => ({ session_id: 'ses-9' }));
    expect(await run()).toEqual({ sessionId: 'ses-9' });
    expect(script.src).toBe('https://sdk.example.test/bundle.js?project_id=proj-1');
    expect(script.attributes).toEqual({ 'verisoul-project-id': 'proj-1' });
  });

  it('tries session() up to 3 times', async () => {
    const session = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce({}).mockResolvedValue({ session_id: 'ok' });
    const result = page(session).run();
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ sessionId: 'ok' });

    const failing = vi.fn().mockRejectedValue(new Error('still down'));
    const failed = page(failing).run();
    await vi.runAllTimersAsync();
    await expect(failed).rejects.toThrow('still down');
    expect(failing).toHaveBeenCalledTimes(3);
  });

  it('rejects when the SDK is blocked', async () => {
    await expect(page(async () => ({}), false).run()).rejects.toThrow('failed to load');
  });
});
