import { z } from 'zod';
import type { CheckInput, CheckOutcome, NormalizedResult } from '../../types';
import type { Check } from './check';

export const VerdictParamsSchema = z
  .object({
    allowedFlags: z.array(z.string().min(1)),
    requireAllAllowedFlags: z.boolean(),
    requireCountryMatch: z.boolean(),
  })
  .strict();

export type VerdictParams = z.infer<typeof VerdictParamsSchema>;

/**
 * skipped if result.verdict is undefined
 * REAL  → pass
 * OTHER → fail, reason VERDICT_OTHER (a value the adapter didn't recognise)
 * FAKE  → pass ONLY if all of:
 *           - result.flags is non-empty
 *           - every flag is in params.allowedFlags
 *           - if requireAllAllowedFlags: every allowed flag is also raised
 *             (today's Verisoul rule: exactly vpn + location_spoofing, nothing else)
 *           - if requireCountryMatch: result.country is known AND equals input.expectedCountry
 *         otherwise fail → reason VERDICT_FAKE
 * Flag names are compared exactly; adapters lower-case them.
 */
export class VerdictCheck implements Check<VerdictParams> {
  readonly type = 'VERDICT' as const;
  readonly paramsSchema = VerdictParamsSchema;

  run(result: NormalizedResult, input: CheckInput, params: VerdictParams): CheckOutcome {
    if (result.verdict === undefined) return { type: this.type, passed: true, skipped: true };
    if (result.verdict === 'REAL') return { type: this.type, passed: true, skipped: false };
    if (result.verdict === 'OTHER') return { type: this.type, passed: false, skipped: false, reason: 'VERDICT_OTHER' };

    if (this.fakeIsExcused(result, input, params)) return { type: this.type, passed: true, skipped: false };
    return { type: this.type, passed: false, skipped: false, reason: 'VERDICT_FAKE' };
  }

  private fakeIsExcused(result: NormalizedResult, input: CheckInput, params: VerdictParams): boolean {
    const raised = new Set(result.flags);
    if (raised.size === 0) return false;
    if (![...raised].every((flag) => params.allowedFlags.includes(flag))) return false;
    if (params.requireAllAllowedFlags && !params.allowedFlags.every((flag) => raised.has(flag))) return false;
    if (params.requireCountryMatch) {
      if (!result.country || !input.expectedCountry) return false;
      if (result.country.toUpperCase() !== input.expectedCountry.toUpperCase()) return false;
    }
    return true;
  }
}
