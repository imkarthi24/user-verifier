import { z } from 'zod';
import { NotImplementedError } from '../../../shared/errors';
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

  run(_result: NormalizedResult, _input: CheckInput, _params: CountryParams): CheckOutcome {
    // TODO(2a)
    throw new NotImplementedError('CountryCheck.run', '2a');
  }
}
