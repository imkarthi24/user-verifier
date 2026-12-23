import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { aPlan, anOkResult } from '../../testing/builders';
import type { Check } from './checks/check';
import { defaultChecks } from './checks/default-checks';
import { DecisionEngine } from './decision-engine';

// Stand-in check so the engine's combining rules can be tested independently of the real checks.
const alwaysFails: Check<Record<string, never>> = {
  type: 'DUPLICATE',
  paramsSchema: z.object({}).strict(),
  run: () => ({ type: 'DUPLICATE', passed: false, skipped: false, reason: 'DUPLICATE' }),
};
const engine = new DecisionEngine({ ...defaultChecks, DUPLICATE: alwaysFails });
const failing = [{ type: 'DUPLICATE' as const, params: {} }];
const input = { geoLock: false };

describe('DecisionEngine: combining rules', () => {
  it('is VALID when there are no providers', () => {
    expect(engine.decide([], input).decision).toBe('VALID');
  });

  it('is INVALID if any ENFORCE provider fails', () => {
    const out = engine.decide(
      [
        { plan: aPlan({ code: 'a' }), result: anOkResult() },
        { plan: aPlan({ code: 'b', checks: failing }), result: anOkResult() },
      ],
      input,
    );
    expect(out.decision).toBe('INVALID');
    expect(out.reasons).toEqual(['b:DUPLICATE']);
  });

  it('never lets a SHADOW provider change the answer, but still records its verdict', () => {
    const out = engine.decide([{ plan: aPlan({ mode: 'SHADOW', checks: failing }), result: anOkResult() }], input);
    expect(out.decision).toBe('VALID');
    expect(out.reasons).toEqual([]);
    expect(out.providers[0]?.decision).toBe('INVALID');
  });

  it('runs no checks for a non-OK result and uses onError (fail-open by default)', () => {
    const out = engine.decide(
      [{ plan: aPlan({ checks: failing }), result: { ...anOkResult(), status: 'SKIPPED', skipReason: 'RATE_LIMITED' } }],
      input,
    );
    expect(out.decision).toBe('VALID');
    expect(out.providers[0]).toMatchObject({ checks: [], reasons: ['verisoul:RATE_LIMITED'] });
  });

  it('resolvedCountry comes from an ENFORCE provider, not a SHADOW one', () => {
    const out = engine.decide(
      [
        { plan: aPlan({ code: 'shadow', mode: 'SHADOW' }), result: anOkResult({ country: 'US' }) },
        { plan: aPlan({ code: 'enforce' }), result: anOkResult({ country: 'IN' }) },
      ],
      input,
    );
    expect(out.resolvedCountry).toBe('IN');
  });
});

// Today's rules (first release, PENDING-DECISIONS #7) run through the REAL checks.
describe('DecisionEngine: first-release rules', () => {
  const real = new DecisionEngine(defaultChecks);
  const rd = aPlan({
    code: 'research_defender',
    mode: 'ENFORCE',
    checks: [
      { type: 'DUPLICATE', params: {} },
      { type: 'SCORE', params: { direction: 'AT_MOST', cap: null } },
    ],
  });
  const verisoul = aPlan({
    code: 'verisoul',
    mode: 'SHADOW',
    checks: [
      {
        type: 'VERDICT',
        params: { allowedFlags: ['vpn', 'location_spoofing'], requireAllAllowedFlags: true, requireCountryMatch: true },
      },
    ],
  });
  const survey = { geoLock: false, dfpScore: 30, expectedCountry: 'US' };

  it('RD: duplicate → INVALID', () => {
    const out = real.decide([{ plan: rd, result: anOkResult({ isDuplicate: true, score: 10 }) }], survey);
    expect(out.decision).toBe('INVALID');
    expect(out.reasons).toEqual(['research_defender:DUPLICATE']);
  });

  it.each([
    { score: 31, decision: 'INVALID' },
    { score: 30, decision: 'VALID' }, // equal passes
    { score: 5, decision: 'VALID' },
  ])('RD: score $score with dfpScore 30 → $decision', ({ score, decision }) => {
    const out = real.decide([{ plan: rd, result: anOkResult({ isDuplicate: false, score }) }], survey);
    expect(out.decision).toBe(decision);
    if (decision === 'INVALID') expect(out.reasons).toEqual(['research_defender:SCORE_ABOVE_THRESHOLD']);
  });

  it('RD: no score and no duplicate flag → VALID (both checks skipped)', () => {
    const out = real.decide([{ plan: rd, result: anOkResult() }], survey);
    expect(out.decision).toBe('VALID');
    expect(out.providers[0]?.checks.every((c) => c.skipped)).toBe(true);
  });

  it('Verisoul in SHADOW: a FAKE that fails the verdict rule is recorded but does not change the answer', () => {
    const out = real.decide(
      [{ plan: verisoul, result: anOkResult({ verdict: 'FAKE', flags: ['vpn'], country: 'US' }) }],
      survey,
    );
    expect(out.decision).toBe('VALID');
    expect(out.providers[0]).toMatchObject({ decision: 'INVALID', reasons: ['verisoul:VERDICT_FAKE'] });
  });

  it('RD and Verisoul together: only RD decides', () => {
    const passingRd = { plan: rd, result: anOkResult({ isDuplicate: false, score: 10 }) };
    const failingVerisoul = { plan: verisoul, result: anOkResult({ verdict: 'OTHER' as const }) };
    expect(real.decide([passingRd, failingVerisoul], survey).decision).toBe('VALID');

    const failingRd = { plan: rd, result: anOkResult({ isDuplicate: false, score: 90 }) };
    const passingVerisoul = { plan: verisoul, result: anOkResult({ verdict: 'REAL' as const }) };
    const out = real.decide([failingRd, passingVerisoul], survey);
    expect(out.decision).toBe('INVALID');
    expect(out.reasons).toEqual(['research_defender:SCORE_ABOVE_THRESHOLD']);
  });

  it('the policy scoreThresholdCap reaches the score check', () => {
    const capped = { ...rd, scoreThresholdCap: 20 };
    const out = real.decide([{ plan: capped, result: anOkResult({ isDuplicate: false, score: 25 }) }], survey);
    expect(out.decision).toBe('INVALID');
    expect(out.providers[0]?.checks.find((c) => c.type === 'SCORE')?.thresholdUsed).toBe(20);
  });
});
