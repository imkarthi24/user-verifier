import { z } from 'zod';

/** One requester's Verisoul account. Secret name: vendor-verisoul-<requester>. */
export const VerisoulCredentialsSchema = z.object({
  apiKey: z.string().trim().min(1), // secret
  projectId: z.string().trim().min(1), // public: used in the browser
});

/** Body of POST /session/authenticate. */
export interface VerisoulRequest {
  session_id: string;
  account: {
    id: string;
    group?: string;
    metadata: Record<string, string>;
  };
}

const unitScore = z.number().min(0).max(1);

/** Only the fields we use; the rest is kept in raw.response. */
export const VerisoulResponseSchema = z.object({
  session_id: z.string().min(1),
  decision: z.string().nullable(),
  account_score: unitScore.nullish(), // risk: 0 = trusted, 1 = high risk
  multiple_accounts: unitScore.nullish(),
  session: z.object({
    true_country_code: z.string().nullish(),
    risk_signals: z.record(z.string(), z.boolean().nullable()).nullish(),
  }),
});
