import type { z } from 'zod';
import type { CheckInput, CheckOutcome, CheckType, NormalizedResult } from '../../types';

/**
 * A generic rule, written once and used by any provider whose result has the fields it reads.
 * run() must be PURE: no I/O, no clock, no randomness. Same input → same output.
 * Return skipped: true when the rule cannot be evaluated (e.g. the provider gave no score).
 */
export interface Check<P> {
  readonly type: CheckType;
  readonly paramsSchema: z.ZodType<P>;
  run(result: NormalizedResult, input: CheckInput, params: P): CheckOutcome;
}
