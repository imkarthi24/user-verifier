import { describe, expect, it } from 'vitest';
import { CountryCheck } from './country-check';
import { defaultChecks } from './default-checks';
import { DuplicateCheck } from './duplicate-check';
import { ScoreCheck } from './score-check';
import { VerdictCheck } from './verdict-check';

/**
 * Build step 2a. Replace each it.todo with a real test (table-driven with it.each where it helps).
 * The param schemas are already implemented, and those tests pass.
 */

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
      new VerdictCheck().paramsSchema.parse({ allowedFlags: ['vpn', 'location_spoofing'], requireCountryMatch: true }),
    ).not.toThrow();
  });

  it('rejects typos and unknown keys', () => {
    expect(() => new ScoreCheck().paramsSchema.parse({ direction: 'ATLEAST', cap: 75 })).toThrow();
    expect(() => new ScoreCheck().paramsSchema.parse({ direction: 'AT_LEAST', cap: 75, extra: 1 })).toThrow();
    expect(() => new CountryCheck().paramsSchema.parse({})).toThrow();
  });
});

describe('ScoreCheck', () => {
  // Detailed Design §7, Verisoul survey, AT_LEAST with cap 75:
  //   A: dfp 60, score 68 → VALID   (threshold 60)
  //   B: dfp 60, score 52 → INVALID (threshold 60)
  //   C: dfp 90, score 80 → VALID   (threshold 75 = cap)
  //   D: dfp missing, score 70 → INVALID (threshold 75 = cap)
  it.todo('example A');
  it.todo('example B');
  it.todo('example C');
  it.todo('example D');
  it.todo('AT_MOST (RD): passes when score ≤ dfpScore, fails above with SCORE_ABOVE_THRESHOLD');
  it.todo('skipped when there is no score');
  it.todo('skipped when there is neither dfpScore nor cap');
  it.todo('input.scoreThresholdCap overrides params.cap');
  it.todo('returns thresholdUsed');
});

describe('CountryCheck', () => {
  it.todo('passes on match, case-insensitive');
  it.todo('fails with COUNTRY_MISMATCH on mismatch');
  it.todo('skipped when the provider country is unknown');
  it.todo('skipped when expectedCountry is missing');
  it.todo('GEO_LOCK_ONLY: skipped when geoLock is false');
});

describe('DuplicateCheck', () => {
  it.todo('fails with DUPLICATE when isDuplicate is true');
  it.todo('passes when false');
  it.todo('skipped when undefined');
});

describe('VerdictCheck', () => {
  it.todo('REAL passes');
  it.todo('FAKE with no flags fails');
  it.todo('FAKE with only allowed flags and a matching country passes');
  it.todo('FAKE with only allowed flags but a mismatched or unknown country fails when requireCountryMatch');
  it.todo('FAKE with any non-allowed flag fails');
  it.todo('skipped when verdict is undefined');
});
