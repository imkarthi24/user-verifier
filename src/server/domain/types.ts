/**
 * Shared contracts. Every class codes against these types.
 * Changing anything here affects every team member: discuss in review first.
 * Spec: docs/CLASS-ARCHITECTURE.md §3.
 */

export type Flow = 'SURVEY' | 'REGISTRATION';
export type Mode = 'ENFORCE' | 'SHADOW' | 'OFF';
export type ActiveMode = Exclude<Mode, 'OFF'>;
export type Platform = 'WEB' | 'MOBILE_WEB' | 'APP';
export type Decision = 'VALID' | 'INVALID';
export type ProviderStatus = 'OK' | 'ERROR' | 'TIMEOUT' | 'SKIPPED';
export type SkipReason = 'RATE_LIMITED' | 'NO_TOKEN' | 'NO_CREDENTIALS' | 'CIRCUIT_OPEN';
export type CheckType = 'SCORE' | 'COUNTRY' | 'DUPLICATE' | 'VERDICT';

// ---------------------------------------------------------------- callers

export interface Requester {
  id: number;
  code: string;
  flow: Flow;
  allowedOrigins: string[];
}

/** Validated body of POST /v1/verify. The zod schema lives in application/schemas.ts. */
export interface VerificationInput {
  market: string; // ISO-2, upper case
  platform: Platform;
  projectId?: number;
  campaignId?: number;
  panelistId?: number;
  sampleId?: number;
  uniqueId?: string; // the caller's unique id for this respondent
  requestType?: string;
  dfpScore?: number; // 0–100
  expectedCountry?: string; // ISO-2, upper case
  geoLock: boolean;
  ip?: string;
  userAgent?: string;
  retryCount: number;
  tokens: Record<string, Record<string, string>>; // provider code → what its browser loader returned
}

/** What the caller's server sends. Stored in verification_requests.input. */
export type CallerInput = Omit<VerificationInput, keyof ClientInfo | 'tokens'>;

/** What comes from the visitor's browser. Personal data. Stored in verification_requests.client. */
export type ClientInfo = Pick<VerificationInput, 'ip' | 'userAgent' | 'retryCount'>;

// ---------------------------------------------------------------- policy

export interface CheckConfig {
  type: CheckType;
  params: unknown; // already validated against the check's paramsSchema by PolicyService
}

export interface RateLimitConfig {
  id: number;
  limitMax: number;
  windowSeconds: number;
}

/** One provider's effective config for one request. Produced by PolicyService. */
export interface ProviderPlan {
  providerId: number;
  code: string;
  mode: ActiveMode;
  timeoutMs: number;
  maxRetries: number;
  onError: Decision;
  checks: CheckConfig[]; // from the policy, in order
  rateLimits: RateLimitConfig[]; // empty = no limit
  policyVersion: number;
}

export interface PolicySnapshotEntry {
  provider: string;
  mode: Mode;
  version: number;
}

export interface ResolvedPolicy {
  plans: ProviderPlan[]; // ENFORCE + SHADOW only
  snapshot: PolicySnapshotEntry[]; // includes OFF providers; stored on the request
}

// ---------------------------------------------------------------- providers

/** One requester's keys at one vendor. SECRET: never log or store. */
export type Credentials = Record<string, string>;

/** What an adapter receives. Holds secrets and personal data: never log it. */
export interface VerifyContext {
  publicId: string;
  requesterCode: string;
  credentials: Credentials;
  clientData?: Record<string, string>; // what this provider's browser loader returned; never trust it
  ip?: string;
  userAgent?: string;
  expectedCountry?: string;
  projectId?: number;
  campaignId?: number;
  panelistId?: number;
  sampleId?: number;
  uniqueId?: string;
}

/** What every adapter returns: the one common format. */
export interface NormalizedResult {
  status: ProviderStatus;
  skipReason?: SkipReason;
  providerReference?: string;
  score?: number; // 0–100
  country?: string; // ISO-2; undefined = unknown (adapters map 'WW' / '' to undefined)
  isDuplicate?: boolean;
  verdict?: 'REAL' | 'FAKE' | 'OTHER'; // OTHER = a value the adapter didn't recognise (fails VerdictCheck)
  flags: string[];
  httpStatus?: number;
  attemptCount: number;
  latencyMs: number;
  errorMessage?: string;
  raw?: { request?: unknown; response?: unknown }; // secrets stripped
}

export interface ProviderExecution {
  plan: ProviderPlan;
  result: NormalizedResult;
}

// ---------------------------------------------------------------- decision

export interface CheckInput {
  dfpScore?: number;
  expectedCountry?: string;
  geoLock: boolean;
}

export interface CheckOutcome {
  type: CheckType;
  passed: boolean;
  skipped: boolean;
  reason?: string; // e.g. SCORE_BELOW_THRESHOLD, set when the check fails
  thresholdUsed?: number; // SCORE only
}

export interface ProviderDecision extends ProviderExecution {
  checks: CheckOutcome[];
  decision: Decision;
  reasons: string[]; // "<provider>:<REASON>"
}

export interface DecisionOutcome {
  decision: Decision;
  reasons: string[]; // ENFORCE providers only
  providers: ProviderDecision[];
  resolvedCountry?: string;
}

// ---------------------------------------------------------------- persistence + API

export interface NewVerification {
  publicId: string;
  requesterId: number;
  input: CallerInput;
  createdAt: Date;
  expiresAt: Date;
}

/** A verification that this request, and no other, may now complete. */
export interface ClaimedVerification {
  id: string; // internal row id
  requester: Requester;
  input: CallerInput;
}

export interface CompletedVerification {
  outcome: DecisionOutcome;
  policySnapshot: PolicySnapshotEntry[];
  latencyMs: number;
  completedAt: Date;
}

export interface ProviderSummary {
  provider: string;
  mode: ActiveMode;
  policyVersion: number;
  status: ProviderStatus;
  skipReason: SkipReason | null;
  decision: Decision;
  score: number | null;
  country: string | null;
  reasons: string[];
}

/** Body of a 200 response from POST /v1/verify. */
export interface VerificationResponse {
  verificationId: string;
  decision: Decision;
  reasons: string[];
  country: string | null;
  providers: ProviderSummary[];
}

/** Body of a 200 response from GET /v1/verifications/:id. */
export interface VerificationRecord extends Partial<Omit<VerificationResponse, 'verificationId'>> {
  verificationId: string;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'EXPIRED'; // the decision fields are only there when COMPLETED
  createdAt: string; // ISO-8601 UTC
  completedAt: string | null;
}
