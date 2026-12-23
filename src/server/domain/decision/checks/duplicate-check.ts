import { z } from 'zod';
import type { CheckInput, CheckOutcome, NormalizedResult } from '../../types';
import type { Check } from './check';

export const DuplicateParamsSchema = z.object({}).strict();

export type DuplicateParams = z.infer<typeof DuplicateParamsSchema>;

/**
 * skipped if result.isDuplicate is undefined (provider didn't say)
 * fails if isDuplicate is true → reason DUPLICATE
 */
export class DuplicateCheck implements Check<DuplicateParams> {
  readonly type = 'DUPLICATE' as const;
  readonly paramsSchema = DuplicateParamsSchema;

  run(result: NormalizedResult, _input: CheckInput, _params: DuplicateParams): CheckOutcome {
    if (result.isDuplicate === undefined) return { type: this.type, passed: true, skipped: true };
    if (result.isDuplicate) return { type: this.type, passed: false, skipped: false, reason: 'DUPLICATE' };
    return { type: this.type, passed: true, skipped: false };
  }
}
