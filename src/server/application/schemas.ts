import { z } from 'zod';
import type { CallerInput, Flow, VerifyRequest } from '../domain/types';

const iso2 = z
  .string()
  .regex(/^[A-Za-z]{2}$/, 'must be a 2-letter ISO country code')
  .transform((s) => s.toUpperCase());
const id = z.number().int().positive();
const uniqueId = z.string().min(1).max(64);

/** Unknown fields are rejected (strict) so caller typos surface immediately. */
const registration = z
  .object({
    market: iso2,
    platform: z.enum(['WEB', 'MOBILE_WEB', 'APP']).default('WEB'),
    projectId: id.optional(),
    campaignId: id.optional(),
    panelistId: id.optional(),
    sampleId: id.optional(),
    uniqueId,
    requestType: z.string().min(1).max(32).optional(),
    dfpScore: z.number().min(0).max(100).optional(),
    expectedCountry: iso2.optional(),
    geoLock: z.boolean().default(false),
  })
  .strict();

/**
 * Body of POST /v1/verifications. The required fields are the ones the vendors can't do without, so a
 * caller that forgets one gets a 400 while testing, instead of a check that silently never runs.
 */
export const CallerInputSchemas = {
  SURVEY: registration.extend({ projectId: id, panelistId: id }),
  REGISTRATION: registration,
} satisfies Record<Flow, z.ZodType<CallerInput>>;

/** Body of POST /v1/verify, sent by our script. */
export const VerifyRequestSchema = z
  .object({
    verificationId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'must be a verification id'),
    // provider code → what its browser loader returned, e.g. { verisoul: { sessionId } }
    tokens: z
      .record(z.string().min(1).max(32), z.record(z.string().min(1).max(32), z.string().min(1).max(4096)))
      .default({}),
    clientRetryCount: z.number().int().min(0).max(10).default(0),
  })
  .strict() satisfies z.ZodType<VerifyRequest>;
