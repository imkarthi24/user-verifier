import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adapterDeps, runLoader } from '../../../testing/adapter-setup';
import type { VerifyContext } from '../../types';
// From RD's API reference (v4 search; v3 has no full sample). Replace with real staging responses.
import documented from '../../../../../tests/fixtures/research-defender/documented-duplicate.json';
import { ResearchDefenderVerifier } from './research-defender-verifier';

const config = { env: 'staging' as const };
const credentials = { publishableKey: 'pub-1', privateKey: 'PRIVATE-KEY' };
const opts = { timeoutMs: 1000, maxRetries: 1 };
const ctx: VerifyContext = {
  requesterCode: 'TPSWEB', credentials, clientData: { token: 'tok-1', pass: 'p&a=ss' }, expectedCountry: 'IN', projectId: 22, uniqueId: 'u 55',
};

function setup(body: unknown = documented, status = 200) {
  const { deps, request, logged } = adapterDeps({ status, body });
  return { verifier: new ResearchDefenderVerifier(config, deps), request, logged };
}

const answer = (respondent: object, survey: object = {}) => ({
  Respondent: { ...documented.Respondent, ...respondent },
  Surveys: [{ ...documented.Surveys[0], ...survey }],
});

describe('ResearchDefenderVerifier', () => {
  it('calls the v3 search: private key in the path, token in the header, pass as a parameter name', async () => {
    const { verifier, request } = setup();
    await verifier.verify(ctx, opts);

    const { method, url, headers, body } = request.mock.calls[0]![0];
    expect({ method, headers, body }).toEqual({
      method: 'GET', headers: { token: 'tok-1', accept: 'application/json' }, body: undefined,
    });
    const { origin, pathname, searchParams } = new URL(url);
    expect(origin + pathname).toBe('https://staging.rtymgt.com/api/v3/respondents/search/PRIVATE-KEY');
    expect(Object.fromEntries(searchParams)).toEqual({
      sy_nr: '22', sn_ud: 'u 55', mfr: '1', dupe_details: '1', rt_cy_ce: 'IN', 'p&a=ss': '',
    });
  });

  it('works without pass and without a country', async () => {
    const { verifier, request } = setup();
    await verifier.verify({ ...ctx, clientData: { token: 't' }, expectedCountry: undefined }, opts);
    expect([...new URL(request.mock.calls[0]![0].url).searchParams.keys()]).toEqual(['sy_nr', 'sn_ud', 'mfr', 'dupe_details']);
  });

  it('maps the documented response', async () => {
    expect(await setup().verifier.verify(ctx, opts)).toMatchObject({
      status: 'OK', httpStatus: 200, providerReference: documented.Respondent.respondent_ud,
      score: 23, country: 'US', isDuplicate: true, flags: ['02'],
    });
  });

  it('maps a clean respondent, numbers instead of text, and an unknown country', async () => {
    const body = answer({ threat_potential_score: 5, country_code: 'WW' }, { duplicate_score: 0, failure_reason: '' });
    const result = await setup(body).verifier.verify(ctx, opts);
    expect(result).toMatchObject({ status: 'OK', score: 5, isDuplicate: false, flags: [] });
    expect(result.country).toBeUndefined();
    expect(result.verdict).toBeUndefined();
  });

  it('collects every failure reason once', async () => {
    const body = answer({}, { failure_reason: '02', multiple_failure_reasons: ['02', 18] });
    expect((await setup(body).verifier.verify(ctx, opts)).flags).toEqual(['02', '18']);
  });

  it('accepts one stray character after the JSON', async () => {
    expect(await setup(`${JSON.stringify(documented)}x`).verifier.verify(ctx, opts)).toMatchObject({ status: 'OK', score: 23 });
  });

  it.each([
    { name: 'an empty object', body: {} },
    { name: 'text', body: '<html>' },
    { name: 'no surveys', body: { ...documented, Surveys: [] } },
    { name: 'an empty score (must not become 0)', body: answer({ threat_potential_score: '' }) },
    { name: 'a null duplicate score', body: answer({}, { duplicate_score: null }) },
  ])('ERROR for an unexpected body: $name', async ({ body }) => {
    expect(await setup(body).verifier.verify(ctx, opts)).toMatchObject({ status: 'ERROR', raw: { response: body } });
  });

  it('never retries: a token works only once', async () => {
    const { verifier, request } = setup('down', 503);
    expect(await verifier.verify(ctx, opts)).toMatchObject({ status: 'ERROR', httpStatus: 503, attemptCount: 1 });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each<{ name: string; ctx: VerifyContext }>([
    { name: 'no token', ctx: { ...ctx, clientData: { pass: 'x' } } },
    { name: 'no projectId', ctx: { ...ctx, projectId: undefined } },
    { name: 'no uniqueId', ctx: { ...ctx, uniqueId: undefined } },
    { name: 'a pass that would replace one of our parameters', ctx: { ...ctx, clientData: { token: 't', pass: 'sn_ud' } } },
  ])('does not call RD with $name', async ({ ctx: bad }) => {
    const { verifier, request } = setup();
    expect(await verifier.verify(bad, opts)).toMatchObject({ status: 'ERROR' });
    expect(request).not.toHaveBeenCalled();
  });

  it('never leaks the private key, even when RD repeats the URL in an error page', async () => {
    const page = 'Cannot GET /api/v3/respondents/search/PRIVATE-KEY';
    for (const [body, status] of [[documented, 200], [page, 404], [{ path: page }, 500], [page, 200]] as const) {
      const { verifier, logged } = setup(body, status);
      const result = await verifier.verify(ctx, opts);
      const everything = JSON.stringify([result, verifier.browserLoader(credentials)]) + logged();
      expect(everything).not.toContain('PRIVATE-KEY');
      expect(everything).not.toContain('tok-1');
    }
  });
});

describe('Research Defender browser loader', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const tokenBody = JSON.stringify({ results: [{ token: 'tok-9' }] });

  async function run({ text = tokenBody, ok = true, pass = 'pass-9' } = {}) {
    const library = { init: vi.fn(async () => {}), pass_params: vi.fn(() => pass) };
    const importLibrary = vi.fn(async () => library);
    const fetch = vi.fn(async () => ({ ok, status: ok ? 200 : 500, text: async () => text }));
    const { source, config: publicConfig } = setup().verifier.browserLoader(credentials);
    const result = runLoader(source, publicConfig, { importLibrary, fetch });
    result.catch(() => {});
    await vi.runAllTimersAsync();
    return { result, library, importLibrary, fetch };
  }

  it('initialises the library, then returns the token and pass', async () => {
    const { result, library, importLibrary, fetch } = await run();
    expect(await result).toEqual({ token: 'tok-9', pass: 'pass-9' });
    expect(importLibrary).toHaveBeenCalledWith('https://staging.rtymgt.com/static/js/rd_sys_util.min.js?v=2.0.1');
    expect(library.init).toHaveBeenCalledWith({ key: 'pub-1', env: 'staging' });
    expect(fetch).toHaveBeenCalledWith('https://staging.rtymgt.com/api/v3/respondents/get_token/pub-1', { credentials: 'include' });
  });

  it('accepts a stray character, and leaves out an empty pass', async () => {
    expect(await (await run({ text: `${tokenBody}x`, pass: '' })).result).toEqual({ token: 'tok-9' });
  });

  it('rejects when RD gives no token', async () => {
    await expect((await run({ ok: false })).result).rejects.toThrow('500');
    await expect((await run({ text: '{"results":[]}' })).result).rejects.toThrow('no token');
  });
});
