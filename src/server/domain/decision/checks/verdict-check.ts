import { z } from 'zod';
import { NotImplementedError } from '../../../shared/errors';
import type { CheckInput, CheckOutcome, NormalizedResult } from '../../types';
import type { Check } from './check';

export const VerdictParamsSchema = z
  .object({
    allowedFlags: z.array(z.string().min(1)),
    requireCountryMatch: z.boolean(),
  })
  .strict();

export type VerdictParams = z.infer<typeof VerdictParamsSchema>;

/**
 * skipped if result.verdict is undefined
 * REAL → pass
 * FAKE → pass ONLY if all of:
 *          - result.flags is non-empty
 *          - every flag is in params.allowedFlags
 *          - if requireCountryMatch: result.country is known AND equals input.expectedCountry
 *        otherwise fail → reason VERDICT_FAKE
 */
export class VerdictCheck implements Check<VerdictParams> {
  readonly type = 'VERDICT' as const;
  readonly paramsSchema = VerdictParamsSchema;

  run(_result: NormalizedResult, _input: CheckInput, _params: VerdictParams): CheckOutcome {
    // TODO(2a)
    throw new NotImplementedError('VerdictCheck.run', '2a');
  }
}
