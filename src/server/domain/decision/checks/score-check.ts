import { z } from 'zod';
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
 * A score equal to the threshold passes in both directions.
 * Always returns thresholdUsed when not skipped.
 */
export class ScoreCheck implements Check<ScoreParams> {
  readonly type = 'SCORE' as const;
  readonly paramsSchema = ScoreParamsSchema;

  run(result: NormalizedResult, input: CheckInput, params: ScoreParams): CheckOutcome {
    const cap = input.scoreThresholdCap ?? params.cap;
    const threshold = input.dfpScore != null ? (cap != null ? Math.min(input.dfpScore, cap) : input.dfpScore) : cap;

    if (threshold == null || result.score === undefined) return { type: this.type, passed: true, skipped: true };

    const passed = params.direction === 'AT_LEAST' ? result.score >= threshold : result.score <= threshold;
    if (passed) return { type: this.type, passed: true, skipped: false, thresholdUsed: threshold };
    return {
      type: this.type,
      passed: false,
      skipped: false,
      reason: params.direction === 'AT_LEAST' ? 'SCORE_BELOW_THRESHOLD' : 'SCORE_ABOVE_THRESHOLD',
      thresholdUsed: threshold,
    };
  }
}
