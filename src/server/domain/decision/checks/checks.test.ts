import { describe, expect, it } from 'vitest';
import { anOkResult } from '../../../testing/builders';
import type { CheckInput, NormalizedResult } from '../../types';
import { CountryCheck, type CountryParams } from './country-check';
import { defaultChecks } from './default-checks';
import { DuplicateCheck } from './duplicate-check';
import { ScoreCheck, type ScoreParams } from './score-check';
import { VerdictCheck, type VerdictParams } from './verdict-check';

const noInput: CheckInput = { geoLock: false, scoreThresholdCap: null };

describe('defaultChecks', () => {
  it('files every check under its own type (catches SCORE: new CountryCheck())', () => {
    for (const [key, check] of Object.entries(defaultChecks)) expect(check.type).toBe(key);
  });
});

describe('param schemas (seed values must validate)', () => {
  it('accepts every params value in db/seed.sql', () => {
    expect(() => new ScoreCheck().paramsSchema.parse({ direction: 'AT_MOST', cap: null })).not.toThrow();
    expect(() => new ScoreCheck().paramsSchema.parse({ direction: 'AT_LEAST', cap: 75 })).not.toThrow();
    expect(() => new CountryCheck().paramsSchema.parse({ when: 'GEO_LOCK_ONLY' })).not.toThrow();
    expect(() => new DuplicateCheck().paramsSchema.parse({})).not.toThrow();
    expect(() =>
      new VerdictCheck().paramsSchema.parse({
        allowedFlags: ['vpn', 'location_spoofing'],
        requireAllAllowedFlags: true,
        requireCountryMatch: true,
      }),
    ).not.toThrow();
  });

  it('rejects typos, unknown keys and missing keys', () => {
    expect(() => new ScoreCheck().paramsSchema.parse({ direction: 'ATLEAST', cap: 75 })).toThrow();
    expect(() => new ScoreCheck().paramsSchema.parse({ direction: 'AT_LEAST', cap: 75, extra: 1 })).toThrow();
    expect(() => new CountryCheck().paramsSchema.parse({})).toThrow();
    expect(() =>
      new VerdictCheck().paramsSchema.parse({ allowedFlags: ['vpn'], requireCountryMatch: true }),
    ).toThrow();
  });
});

describe('DuplicateCheck', () => {
  const check = new DuplicateCheck();

  it.each([
    { isDuplicate: true, expected: { passed: false, skipped: false, reason: 'DUPLICATE' } },
    { isDuplicate: false, expected: { passed: true, skipped: false } },
    { isDuplicate: undefined, expected: { passed: true, skipped: true } },
  ])('isDuplicate=$isDuplicate', ({ isDuplicate, expected }) => {
    const result = isDuplicate === undefined ? anOkResult() : anOkResult({ isDuplicate });
    expect(check.run(result, noInput, {})).toEqual({ type: 'DUPLICATE', ...expected });
  });
});

describe('ScoreCheck', () => {
  const check = new ScoreCheck();
  const verisoul: ScoreParams = { direction: 'AT_LEAST', cap: 75 };
  const rd: ScoreParams = { direction: 'AT_MOST', cap: null };
  const run = (score: number | undefined, input: Partial<CheckInput>, params: ScoreParams) =>
    check.run(score === undefined ? anOkResult() : anOkResult({ score }), { ...noInput, ...input }, params);

  // Detailed Design §7, AT_LEAST with cap 75
  it.each([
    { name: 'A', dfpScore: 60, score: 68, passed: true, threshold: 60 },
    { name: 'B', dfpScore: 60, score: 52, passed: false, threshold: 60 },
    { name: 'C', dfpScore: 90, score: 80, passed: true, threshold: 75 },
    { name: 'D', dfpScore: undefined, score: 70, passed: false, threshold: 75 },
  ])('example $name', ({ dfpScore, score, passed, threshold }) => {
    const out = run(score, dfpScore === undefined ? {} : { dfpScore }, verisoul);
    expect(out).toMatchObject({ passed, skipped: false, thresholdUsed: threshold });
    if (!passed) expect(out.reason).toBe('SCORE_BELOW_THRESHOLD');
  });

  it.each([
    { score: 29, passed: true },
    { score: 30, passed: true }, // equal passes
    { score: 31, passed: false },
  ])('AT_MOST (RD), dfpScore 30, score $score', ({ score, passed }) => {
    const out = run(score, { dfpScore: 30 }, rd);
    expect(out).toMatchObject({ passed, skipped: false, thresholdUsed: 30 });
    expect(out.reason).toBe(passed ? undefined : 'SCORE_ABOVE_THRESHOLD');
  });

  it('AT_LEAST: a score equal to the threshold passes', () => {
    expect(run(60, { dfpScore: 60 }, verisoul)).toMatchObject({ passed: true, thresholdUsed: 60 });
  });

  it('is skipped when the provider gave no score', () => {
    expect(run(undefined, { dfpScore: 30 }, rd)).toEqual({ type: 'SCORE', passed: true, skipped: true });
  });

  it('is skipped when there is neither a dfpScore nor a cap', () => {
    expect(run(50, {}, rd)).toEqual({ type: 'SCORE', passed: true, skipped: true });
  });

  it('uses the cap alone when there is no dfpScore', () => {
    expect(run(80, {}, { direction: 'AT_MOST', cap: 70 })).toMatchObject({ passed: false, thresholdUsed: 70 });
  });

  it('the policy scoreThresholdCap overrides params.cap', () => {
    // params cap 75 would give threshold 75 → 70 fails; the policy cap 65 gives threshold 65 → 70 passes
    expect(run(70, { dfpScore: 90, scoreThresholdCap: 65 }, verisoul)).toMatchObject({ passed: true, thresholdUsed: 65 });
  });

  it('the policy cap also applies when the check has none', () => {
    expect(run(50, { dfpScore: 60, scoreThresholdCap: 40 }, rd)).toMatchObject({ passed: false, thresholdUsed: 40 });
  });
});

describe('CountryCheck', () => {
  const check = new CountryCheck();
  const always: CountryParams = { when: 'ALWAYS' };
  const geoLockOnly: CountryParams = { when: 'GEO_LOCK_ONLY' };
  const run = (country: string | undefined, input: Partial<CheckInput>, params: CountryParams) =>
    check.run(country === undefined ? anOkResult() : anOkResult({ country }), { ...noInput, ...input }, params);

  it('passes on a match, ignoring case', () => {
    expect(run('us', { expectedCountry: 'US' }, always)).toEqual({ type: 'COUNTRY', passed: true, skipped: false });
  });

  it('fails with COUNTRY_MISMATCH on a mismatch', () => {
    expect(run('IN', { expectedCountry: 'US' }, always)).toEqual({
      type: 'COUNTRY',
      passed: false,
      skipped: false,
      reason: 'COUNTRY_MISMATCH',
    });
  });

  it.each([
    { name: 'the provider country is unknown', country: undefined, input: { expectedCountry: 'US' }, params: always },
    { name: 'the provider country is empty', country: '', input: { expectedCountry: 'US' }, params: always },
    { name: 'expectedCountry is missing', country: 'US', input: {}, params: always },
    { name: 'GEO_LOCK_ONLY and geoLock is off', country: 'IN', input: { expectedCountry: 'US' }, params: geoLockOnly },
  ])('is skipped when $name', ({ country, input, params }) => {
    expect(run(country, input, params)).toEqual({ type: 'COUNTRY', passed: true, skipped: true });
  });

  it('GEO_LOCK_ONLY runs when geoLock is on', () => {
    expect(run('IN', { expectedCountry: 'US', geoLock: true }, geoLockOnly)).toMatchObject({
      passed: false,
      reason: 'COUNTRY_MISMATCH',
    });
  });
});

describe('VerdictCheck', () => {
  const check = new VerdictCheck();
  // today's Verisoul rule
  const today: VerdictParams = {
    allowedFlags: ['vpn', 'location_spoofing'],
    requireAllAllowedFlags: true,
    requireCountryMatch: true,
  };
  const anyAllowed: VerdictParams = { ...today, requireAllAllowedFlags: false };
  const inUS: CheckInput = { ...noInput, expectedCountry: 'US' };
  const fake = (overrides: Partial<NormalizedResult> = {}) =>
    anOkResult({ verdict: 'FAKE', flags: ['vpn', 'location_spoofing'], country: 'US', ...overrides });

  it('REAL passes', () => {
    expect(check.run(anOkResult({ verdict: 'REAL' }), inUS, today)).toEqual({ type: 'VERDICT', passed: true, skipped: false });
  });

  it('OTHER fails with VERDICT_OTHER', () => {
    expect(check.run(anOkResult({ verdict: 'OTHER' }), inUS, today)).toEqual({
      type: 'VERDICT',
      passed: false,
      skipped: false,
      reason: 'VERDICT_OTHER',
    });
  });

  it('is skipped when there is no verdict', () => {
    expect(check.run(anOkResult(), inUS, today)).toEqual({ type: 'VERDICT', passed: true, skipped: true });
  });

  it('FAKE with exactly the allowed flags and a matching country passes', () => {
    expect(check.run(fake(), inUS, today)).toEqual({ type: 'VERDICT', passed: true, skipped: false });
  });

  it('country match ignores case', () => {
    expect(check.run(fake({ country: 'us' }), inUS, today).passed).toBe(true);
  });

  it.each([
    { name: 'no flags', result: fake({ flags: [] }), params: today, input: inUS },
    { name: 'only vpn (requireAllAllowedFlags)', result: fake({ flags: ['vpn'] }), params: today, input: inUS },
    { name: 'an extra flag', result: fake({ flags: ['vpn', 'location_spoofing', 'proxy'] }), params: today, input: inUS },
    { name: 'a non-allowed flag only', result: fake({ flags: ['proxy'] }), params: anyAllowed, input: inUS },
    { name: 'a mismatched country', result: fake({ country: 'IN' }), params: today, input: inUS },
    { name: 'an unknown country', result: fake({ country: undefined }), params: today, input: inUS },
    { name: 'no expected country', result: fake(), params: today, input: noInput },
  ])('FAKE fails with VERDICT_FAKE: $name', ({ result, params, input }) => {
    expect(check.run(result, input, params)).toEqual({
      type: 'VERDICT',
      passed: false,
      skipped: false,
      reason: 'VERDICT_FAKE',
    });
  });

  it('without requireAllAllowedFlags, FAKE with a subset of the allowed flags passes', () => {
    expect(check.run(fake({ flags: ['vpn'] }), inUS, anyAllowed).passed).toBe(true);
  });

  it('without requireCountryMatch, the country is ignored', () => {
    expect(check.run(fake({ country: 'IN' }), inUS, { ...today, requireCountryMatch: false }).passed).toBe(true);
  });

  it('duplicate flags in the result are treated as one', () => {
    expect(check.run(fake({ flags: ['vpn', 'vpn', 'location_spoofing'] }), inUS, today).passed).toBe(true);
  });
});
