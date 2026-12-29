import { z } from 'zod';

/** One requester's RD account. Secret name: vendor-research-defender-<requester>. */
export const ResearchDefenderCredentialsSchema = z.object({
  publishableKey: z.string().trim().min(1), // public: used in the browser
  privateKey: z.string().trim().min(1), // secret
});

/** RD sends numbers as text ("23"). Not z.coerce: that turns '' and null into 0, which would look like a clean score. */
const score = z
  .union([z.number(), z.string().trim().regex(/^\d+(\.\d+)?$/, 'must be a number').transform(Number)])
  .pipe(z.number().min(0).max(100));

const reason = z.union([z.string(), z.number()]);

/** Only the fields we use; the rest is kept in raw.response. */
export const ResearchDefenderResponseSchema = z.object({
  Respondent: z.object({
    threat_potential_score: score,
    country_code: z.string().nullish(),
    respondent_ud: z.string().nullish(),
  }),
  Surveys: z
    .array(
      z.object({
        duplicate_score: score, // 100 = duplicate, 0 = unique
        failure_reason: reason.nullish(),
        multiple_failure_reasons: z.union([reason, z.array(reason)]).nullish(),
      }),
    )
    .min(1),
});
