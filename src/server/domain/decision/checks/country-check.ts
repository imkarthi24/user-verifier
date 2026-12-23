import { z } from 'zod';
import type { CheckInput, CheckOutcome, NormalizedResult } from '../../types';
import type { Check } from './check';

export const CountryParamsSchema = z.object({ when: z.enum(['ALWAYS', 'GEO_LOCK_ONLY']) }).strict();

export type CountryParams = z.infer<typeof CountryParamsSchema>;

/**
 * skipped if: result.country undefined (unknown / WW), input.expectedCountry missing,
 *             or (when = GEO_LOCK_ONLY and !input.geoLock)
 * passes if country equals expectedCountry (case-insensitive) → else reason COUNTRY_MISMATCH
 */
export class CountryCheck implements Check<CountryParams> {
  readonly type = 'COUNTRY' as const;
  readonly paramsSchema = CountryParamsSchema;

  run(result: NormalizedResult, input: CheckInput, params: CountryParams): CheckOutcome {
    if (!result.country || !input.expectedCountry || (params.when === 'GEO_LOCK_ONLY' && !input.geoLock)) {
      return { type: this.type, passed: true, skipped: true };
    }
    if (result.country.toUpperCase() === input.expectedCountry.toUpperCase()) {
      return { type: this.type, passed: true, skipped: false };
    }
    return { type: this.type, passed: false, skipped: false, reason: 'COUNTRY_MISMATCH' };
  }
}
