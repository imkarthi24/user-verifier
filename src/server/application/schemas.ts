import { z } from 'zod';
import type { VerificationInput } from '../domain/types';

const iso2 = z
  .string()
  .regex(/^[A-Za-z]{2}$/, 'must be a 2-letter ISO country code')
  .transform((s) => s.toUpperCase());

/** Body of POST /v1/verify. Unknown fields are rejected (strict) so caller typos surface immediately. */
export const VerificationRequestSchema = z
  .object({
    market: iso2,
    platform: z.enum(['WEB', 'MOBILE_WEB', 'APP']).default('WEB'),
    projectId: z.number().int().positive().optional(),
    campaignId: z.number().int().positive().optional(),
    panelistId: z.number().int().positive().optional(),
    sampleId: z.number().int().positive().optional(),
    uniqueId: z.string().min(1).max(64).optional(),
    respondentId: z.string().min(1).max(64).optional(),
    requestType: z.string().min(1).max(32).optional(),
    dfpScore: z.number().min(0).max(100).optional(),
    expectedCountry: iso2.optional(),
    geoLock: z.boolean().default(false),
    ip: z.union([z.ipv4(), z.ipv6()]).optional(),
    userAgent: z
      .string()
      .optional()
      .transform((s) => s?.slice(0, 512)), // truncate, don't reject: long UAs are legitimate
    retryCount: z.number().int().min(0).max(10).default(0),
    // provider code → what its browser loader returned, e.g. { verisoul: { sessionId } }
    tokens: z
      .record(z.string().min(1).max(32), z.record(z.string().min(1).max(32), z.string().min(1).max(4096)))
      .default({}),
  })
  .strict();

export type VerificationRequestBody = z.infer<typeof VerificationRequestSchema>;

// Compile-time guard: the parsed body must satisfy the domain input type.
const _bodyIsInput = (body: VerificationRequestBody): VerificationInput => body;
void _bodyIsInput;
