import { z } from 'zod';
import { NotImplementedError } from '../../../shared/errors';
import type { CheckInput, CheckOutcome, NormalizedResult } from '../../types';
import type { Check } from './check';

export const ScoreParamsSchema = z
  .object({
    direction: z.enum(['AT_LEAST', 'AT_MOST']),
    cap: z.number().min(0).max(100).nullable(),
  })
  .strict();

export type ScoreParams = z.infer<typeof ScoreParamsSchema>;

/**
 * cap       = input.scoreThresholdCap ?? params.cap        (policy override wins)
 * threshold = dfpScore != null ? (cap != null ? min(dfpScore, cap) : dfpScore) : cap
 * threshold null or result.score undefined → skipped
 * AT_LEAST passes if score ≥ threshold → else reason SCORE_BELOW_THRESHOLD
 * AT_MOST  passes if score ≤ threshold → else reason SCORE_ABOVE_THRESHOLD
 * Always return thresholdUsed when not skipped.
 * Must pass Detailed Design §7 examples A–D (see checks.test.ts).
 */
export class ScoreCheck implements Check<ScoreParams> {
  readonly type = 'SCORE' as const;
  readonly paramsSchema = ScoreParamsSchema;

  run(_result: NormalizedResult, _input: CheckInput, _params: ScoreParams): CheckOutcome {
    // TODO(2a)
    throw new NotImplementedError('ScoreCheck.run', '2a');
  }
}
