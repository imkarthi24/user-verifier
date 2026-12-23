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

  // Build step 2a: table-driven tests with the REAL checks (new DecisionEngine(defaultChecks)), one per rule
  // in Detailed Design §7 "Today's rules, written as configuration".
  it.todo('RD survey: duplicate → INVALID');
  it.todo('RD survey: score above dfpScore (AT_MOST) → INVALID');
  it.todo('RD survey: country mismatch with geoLock → INVALID; without geoLock → check skipped');
  it.todo('Verisoul survey: examples A–D from Detailed Design §7');
  it.todo('Verisoul registration: FAKE with only vpn + location_spoofing and matching country → VALID');
  it.todo('Verisoul registration: FAKE with another flag → INVALID');
  it.todo('policy scoreThresholdCap overrides the check cap');
});
