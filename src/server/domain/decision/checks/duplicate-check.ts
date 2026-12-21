import { z } from 'zod';
import { NotImplementedError } from '../../../shared/errors';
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

  run(_result: NormalizedResult, _input: CheckInput, _params: DuplicateParams): CheckOutcome {
    // TODO(2a)
    throw new NotImplementedError('DuplicateCheck.run', '2a');
  }
}
