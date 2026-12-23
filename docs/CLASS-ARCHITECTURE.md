# VerificationService: Class Architecture

Status: **draft for review**. Based on: Detailed Design §3 (class diagram), plus [DB-SCHEMA.md](DB-SCHEMA.md) v1.0.
Language: TypeScript (strict). Runtime: Next.js App Router, Node runtime, long-running process (not serverless).

> **The verification flow changed on 2026-12-23** ([CLIENT-SDK.md](CLIENT-SDK.md)): the caller's server creates a verification, our browser script calls `/v1/verify`, and the caller's server reads the result. Sections 1–9 still describe the **code as it is today**. The class-by-class changes are in **[§10](#10-planned-changes-for-the-new-verification-flow)** and are made when coding resumes. The core pipeline (policy → gates → orchestrator → decision engine → save) does not change.

---

## 1. Layers

```
┌──────────────────────────────────────────────────────────────────────────┐
│ HTTP       src/app/api/**             VerificationRoute, ClientConfigRoute │  thin: parse → call → map to HTTP
├──────────────────────────────────────────────────────────────────────────┤
│ Application src/server/application/   VerificationService,                 │  runs the steps in order
│                                       ClientConfigService, ApiKeyAuthenticator
├──────────────────────────────────────────────────────────────────────────┤
│ Domain     src/server/domain/         PolicyService, RateLimiter,          │  business rules
│                                       Orchestrator, VerifierRegistry,      │
│                                       Verifier/BaseVerifier/adapters,      │
│                                       DecisionEngine, Check + 4 checks     │
├──────────────────────────────────────────────────────────────────────────┤
│ Infrastructure, one folder per concern:                                  │
│   src/server/repositories/   ConfigRepository, VerificationRepository,   │  ALL SQL lives here
│                              MySqlRateLimiter                            │
│   src/server/db/             mysql2 pool + withTransaction               │
│   src/server/clients/        HttpClient (outbound calls to vendors)      │
│   src/server/config/         env.ts (only reader of process.env)         │
│   src/server/logging/        Logger interface + pino implementation      │
└──────────────────────────────────────────────────────────────────────────┘
```

**Dependency rules** (ESLint enforces the first two):
1. Nothing under `src/server/**` imports from `next`. Routes depend on the server code, never the other way around.
2. **Only `db/` and `repositories/` may import `mysql2`, and SQL lives only in `repositories/`.** Domain classes also may not import the pool; they get data through repositories passed into their constructor.
3. Every class gets its dependencies **through the constructor**. `container.ts` is the only place that creates them. There is no DI framework: it's plain `new`.
4. Adapters are imported only by `container.ts` (to register them). Checks are imported only by `checks/default-checks.ts` (the `CheckType` → check map) and their own tests.

---

## 2. Class diagram

```mermaid
classDiagram
    direction TB

    class VerificationRoute { <<route>> POST /v1/verify; GET /v1/verifications/:id }
    class ClientConfigRoute { <<route>> GET /v1/client/config }

    class ApiKeyAuthenticator { +authenticate(authHeader) Requester }
    class VerificationService { +verify(requester, input) VerificationResponse; +getById(publicId) VerificationRecord }
    class ClientConfigService { +getConfig(requesterCode, market, origin) ClientConfig }

    class PolicyService { +resolve(requester, market) ResolvedPolicy }
    class RateLimiter { <<interface>> +tryConsume(limits) bool; +isOver(limits) bool }
    class MySqlRateLimiter
    class Orchestrator { +run(plans, ctx) ProviderExecution[] }
    class VerifierRegistry { +register(v); +get(code) Verifier; +assertCovers(codes) }
    class Verifier { <<interface>> +code; +verify(ctx, opts) NormalizedResult; +clientAssets() ClientAsset[] }
    class BaseVerifier { <<abstract>> +verify(); #callApi()*; #mapResponse()*; #isRetryable() }
    class CircuitBreaker { +canCall() bool; +record(success) }
    class VerisoulVerifier
    class ResearchDefenderVerifier
    class NormalizedResult { <<data>> }
    class DecisionEngine { +decide(executions, input) DecisionOutcome }
    class Check { <<interface>> +type; +paramsSchema; +run(result, input, params) CheckOutcome }
    class ScoreCheck
    class CountryCheck
    class DuplicateCheck
    class VerdictCheck
    class VerificationRepository { +save(record); +findByPublicId(id) }
    class ConfigRepository { +findApiKey(hash); +loadPolicyRows(reqId, isoCodes); ... }

    VerificationRoute --> ApiKeyAuthenticator
    VerificationRoute --> VerificationService
    ClientConfigRoute --> ClientConfigService
    VerificationService --> PolicyService
    VerificationService --> RateLimiter
    VerificationService --> Orchestrator
    VerificationService --> DecisionEngine
    VerificationService --> VerificationRepository
    ClientConfigService --> PolicyService
    ClientConfigService --> RateLimiter
    ClientConfigService --> VerifierRegistry
    PolicyService --> ConfigRepository
    ApiKeyAuthenticator --> ConfigRepository
    RateLimiter <|.. MySqlRateLimiter
    Orchestrator --> VerifierRegistry
    VerifierRegistry o-- Verifier
    Verifier <|.. BaseVerifier
    BaseVerifier <|-- VerisoulVerifier
    BaseVerifier <|-- ResearchDefenderVerifier
    BaseVerifier --> CircuitBreaker
    Verifier ..> NormalizedResult
    DecisionEngine ..> NormalizedResult
    DecisionEngine --> Check
    Check <|.. ScoreCheck
    Check <|.. CountryCheck
    Check <|.. DuplicateCheck
    Check <|.. VerdictCheck
```

### Changes from the Detailed Design's class diagram
| Detailed Design | Here | Why |
|---|---|---|
| PolicyService uses RateLimiter | **PolicyService is pure config lookup.** VerificationService and ClientConfigService call RateLimiter. | Policy can be cached and tested without side effects. Consuming quota is a step in the request flow, not part of a config lookup. |
| ClientConfigRoute → PolicyService | ClientConfigRoute → **ClientConfigService** | Keeps the route thin. The logic (policy + rate limit + adapter assets + origin check) is testable without HTTP. |
| (not shown) | **ApiKeyAuthenticator** | Auth was implicit in VerificationRoute. As a class it can be tested and cached. |
| (not shown) | **ConfigRepository** | Every config read goes through one place. VerificationRepository stays write-focused. |
| BaseVerifier has the breaker inside it | **CircuitBreaker** is a separate small class used by BaseVerifier | It can be unit-tested with a fake clock, and BaseVerifier stays readable. |
| `Verifier.clientConfig()` | `Verifier.clientAssets()`, which reads the provider env config | The `js_assets` and `provider_credentials` tables were removed (DB-SCHEMA §3.B). |
| `GET /v1/client/config?market=&flow=` | `?requester=&market=` | Policies are per requester × market, so the browser must say which requester it belongs to. The `Origin` header is checked against `requesters.allowed_origins`. |

---

## 3. Shared types (`src/server/domain/types.ts`)

These are the contracts every class codes against. This file was written first (task 1); change it only through review, since every class depends on it.

```ts
export type Flow = 'SURVEY' | 'REGISTRATION';
export type Mode = 'ENFORCE' | 'SHADOW' | 'OFF';
export type Platform = 'WEB' | 'MOBILE_WEB' | 'APP';
export type Decision = 'VALID' | 'INVALID';
export type ProviderStatus = 'OK' | 'ERROR' | 'TIMEOUT' | 'SKIPPED';
export type SkipReason = 'RATE_LIMITED' | 'NO_TOKEN' | 'CIRCUIT_OPEN';
export type CheckType = 'SCORE' | 'COUNTRY' | 'DUPLICATE' | 'VERDICT';

export interface Requester { id: number; code: string; flow: Flow; allowedOrigins: string[] }

/** Validated body of POST /v1/verify (zod schema in application/schemas.ts) */
export interface VerificationInput {
  market: string;                       // ISO-2
  platform: Platform;
  projectId?: number; campaignId?: number; respondentId?: string; requestType?: string;
  dfpScore?: number;                    // 0–100
  expectedCountry?: string; geoLock: boolean;
  ip?: string; userAgent?: string; retryCount: number;
  tokens: Record<string, string>;       // provider code → token, e.g. { verisoul: "<sessionId>" }
}

/** One provider's effective config for this request: output of PolicyService */
export interface ProviderPlan {
  providerId: number; code: string; mode: Exclude<Mode, 'OFF'>;
  timeoutMs: number; maxRetries: number; onError: Decision;
  checks: CheckConfig[];                // for the requester's flow, sorted, params already validated
  rateLimits: RateLimitConfig[];        // empty = no limit
  scoreThresholdCap: number | null;     // policies.score_threshold_cap
  policyVersion: number;
}
export interface CheckConfig { type: CheckType; params: unknown }
export interface RateLimitConfig { id: number; limitMax: number; windowSeconds: number }

export interface ResolvedPolicy {
  countryId: number;
  plans: ProviderPlan[];                // ENFORCE + SHADOW only; OFF already removed
  snapshot: { provider: string; mode: Mode; version: number }[];  // incl. OFF, stored on the request
}

/** What an adapter receives */
export interface VerifyContext {
  publicId: string; token?: string; ip?: string; userAgent?: string;
  expectedCountry?: string; projectId?: number; respondentId?: string;
}

/** What every adapter returns: the one common format */
export interface NormalizedResult {
  status: ProviderStatus;
  skipReason?: SkipReason;
  providerReference?: string;
  score?: number;            // 0–100
  country?: string;          // ISO-2; undefined = unknown (adapters map 'WW'/'' to undefined)
  isDuplicate?: boolean;
  verdict?: 'REAL' | 'FAKE';
  flags: string[];
  httpStatus?: number; attemptCount: number; latencyMs: number; errorMessage?: string;
  raw?: { request?: unknown; response?: unknown };   // secrets stripped
}

export interface ProviderExecution { plan: ProviderPlan; result: NormalizedResult }

export interface CheckInput { dfpScore?: number; expectedCountry?: string; geoLock: boolean; scoreThresholdCap: number | null }
export interface CheckOutcome { type: CheckType; passed: boolean; skipped: boolean; reason?: string; thresholdUsed?: number }

export interface ProviderDecision extends ProviderExecution { checks: CheckOutcome[]; decision: Decision; reasons: string[] }
export interface DecisionOutcome { decision: Decision; reasons: string[]; providers: ProviderDecision[]; resolvedCountry?: string }
```

---

## 4. Classes

Each entry lists the class's purpose, its public API, what it depends on, the rules it must follow, and what to test.

### 4.1 HTTP layer: `src/app/api/v1/**`

#### `VerificationRoute`: `verify/route.ts` (POST), `verifications/[id]/route.ts` (GET)
- **POST:** `authenticator.authenticate(header)` → zod-parse the body → `verificationService.verify(requester, input)` → `200 JSON`.
- **GET /:id:** authenticate → `verificationService.getById(publicId, requester)` → `200` or `404`. A requester can only read its own results.
- Every route file sets `export const runtime = 'nodejs'` and `export const dynamic = 'force-dynamic'`.
- Every route is wrapped in `withErrorHandling()`, which maps `ApiError` subclasses to HTTP codes. Anything unexpected becomes a `500` with a request id. **Error bodies never include stack traces.**
- Each route is at most about 20 lines. Business logic in a route is a code-review reject.

#### `ClientConfigRoute`: `client/config/route.ts`
- `GET ?requester=TPSWEB&market=IN` → `clientConfigService.getConfig(requester, market, origin)` → `200 { providers: [{ code, assets }] }`.
- Sets CORS headers for the allowed origin only. Cache header: `Cache-Control: private, max-age=30`.

### 4.2 Application layer: `src/server/application/`

#### `ApiKeyAuthenticator`
```ts
constructor(deps: { repo, cache, clock, log })
authenticate(authorizationHeader: string | null): Promise<Requester>   // throws UnauthorizedError
```
- Reads `Bearer <key>`, computes `sha256(key)`, and looks up the hash with `repo.findApiKey(hash)`. Rejects if the key or requester is inactive, or the key has expired.
- Caches by hash for 60 s, including negative results, so brute-force attempts don't hit the DB.
- Updates `last_used_at` at most once a minute per key, **fire-and-forget**: it doesn't await the write and logs any failure.
- **Test:** valid key, unknown key, inactive key, inactive requester, expired key, malformed header.

#### `VerificationService`: the pipeline
```ts
constructor(deps: { policy, rateLimiter, orchestrator, engine, repo, ids, clock, log })   // one deps object, typed with Pick<>, so tests pass plain fakes
verify(requester: Requester, input: VerificationInput): Promise<VerificationResponse>
getById(publicId: string, requester: Requester): Promise<VerificationRecord | null>
```
`verify()` runs these steps in order:
1. `publicId = ids.ulid()`; start the timer.
2. `policy = await this.policy.resolve(requester, input.market)`.
3. **Gate** each plan, in this order:
   - `input.tokens[code]` is missing → `SKIPPED / NO_TOKEN`. Every provider needs a browser token. This check comes first so no quota is spent without a token.
   - `plan.rateLimits.length > 0` and `!await rateLimiter.tryConsume(plan.rateLimits)` → `SKIPPED / RATE_LIMITED`.
4. `executions = await orchestrator.run(callablePlans, ctx)`, then merge in the skipped results.
5. `outcome = engine.decide(executions, checkInput)`.
6. `await repo.save(...)`. **If the save fails, log at ERROR level and still return the decision.** Our DB problem must not block the respondent, and the decision is already made.
7. Map to the response DTO: `{ verificationId, decision, reasons, country, providers[] }`. Each provider entry carries its own `policyVersion`, because policy rows are versioned per provider. A single top-level version would be ambiguous.

- **It never throws because of a provider.** Only auth/validation errors (from the route), a deactivated market or a failed config lookup can fail a request.
- **Test** with fakes for every dependency: the call order; skipped providers are not called; a save failure still returns a decision; the response shape.

#### `ClientConfigService`
```ts
constructor(configRepo: ConfigRepository, policy: PolicyService, rateLimiter: RateLimiter, registry: VerifierRegistry)
getConfig(requesterCode: string, market: string, origin: string | null): Promise<ClientConfig>
```
- Loads the requester by code (cached) and checks `origin` against `allowedOrigins`. A mismatch throws ForbiddenError.
- Calls `policy.resolve()`. For each plan, `rateLimiter.isOver()` is **read-only and never consumes quota**. It returns `registry.get(code).clientAssets()` for every provider that isn't over its limit.
- **Test:** an OFF provider is excluded; an over-limit provider is excluded; a wrong origin gives 403.

### 4.3 Domain layer: `src/server/domain/`

#### `PolicyService`: `policy/policy-service.ts`
```ts
constructor(deps: { repo, checks, cache, log })
resolve(requester: Requester, market: string): Promise<ResolvedPolicy>   // throws UnknownMarketError
```
- Cache key `${requester.id}:${market}`, with a TTL of 30 s.
- Loads the policy rows for `[market, 'ZZ']`. **For each provider, the market row beats the ZZ row.** Providers with no row are OFF. Inactive providers are removed.
- Attaches each provider's settings (timeout, retries, onError) and its rate limits, plus its **checks for `requester.flow`**. The check params are validated with each check's `paramsSchema`. **Invalid params are a config bug:** log at ERROR level, drop the provider from the plans, and treat it as OFF. Never guess the params.
- `snapshot` includes OFF providers, so the stored request shows the full picture.
- A market that isn't in `countries` uses the `ZZ` policies and is logged as a warning. A deactivated market throws `UnknownMarketError` (400).
- **Test:** market overrides ZZ; ZZ fallback; no rows → nothing to run; invalid params → provider dropped; cache hit and expiry (fake clock).

#### `RateLimiter` (interface, `domain/ratelimit/`) + `MySqlRateLimiter` (`repositories/`, because it contains SQL)
```ts
interface RateLimiter {
  tryConsume(limits: RateLimitConfig[]): Promise<boolean>;  // consumes; false = over at least one limit
  isOver(limits: RateLimitConfig[]): Promise<boolean>;      // read-only
}
```
- `MySqlRateLimiter` uses the `LAST_INSERT_ID` upsert from DB-SCHEMA §3.C, one per limit, on one connection. The window start is `floor(now / windowSeconds) * windowSeconds`, taken from the injected `Clock`.
- **A DB error returns `false`, which skips the provider, and is logged at ERROR level.** This matches the Detailed Design's "store down ⇒ limited providers skipped".
- **Test (integration, real MySQL):** 100 parallel `tryConsume` calls with a limit of 50 → exactly 50 `true`; a new window resets the count; with two limits, the stricter one wins.

#### `Orchestrator`: `orchestrator/orchestrator.ts`
```ts
constructor(registry: VerifierRegistry, log: Logger)
run(plans: ProviderPlan[], ctx: (plan) => VerifyContext): Promise<ProviderExecution[]>
```
- Runs `Promise.allSettled` over `registry.get(plan.code).verify(ctx(plan), { timeoutMs, maxRetries })`.
- If a promise rejects, which only happens on a bug since BaseVerifier never throws, it becomes `status: 'ERROR'` with the message.
- No overall timeout of its own: each provider's timeout × (1 + retries) bounds it.
- **Test:** runs in parallel (2 fake providers × 100 ms ≈ 100 ms total); a rejecting verifier becomes an ERROR result.

#### `VerifierRegistry`: `verifier/verifier-registry.ts`
```ts
register(verifier: Verifier): void          // throws on duplicate code
get(code: string): Verifier                  // throws on unknown code (= startup bug)
assertCovers(activeProviderCodes: string[]): void   // called at startup
```
- At startup, `container.ts` registers every adapter, then calls `assertCovers()` with the active `providers.code` values from the DB. An active provider without an adapter **stops the app from starting**.

#### `Verifier` (interface): `verifier/verifier.ts`
```ts
interface Verifier {
  readonly code: string;               // = providers.code
  verify(ctx: VerifyContext, opts: { timeoutMs: number; maxRetries: number }): Promise<NormalizedResult>;  // never throws
  clientAssets(): ClientAsset[];       // browser SDK scripts to load
}
interface ClientAsset { src: string; loadOrder: number; required: boolean; init: Record<string, unknown> }
```

#### `BaseVerifier` (abstract): `verifier/base-verifier.ts`. Template method.
```ts
abstract class BaseVerifier implements Verifier {
  constructor(protected http: HttpClient, protected breaker: CircuitBreaker, protected clock: Clock, protected log: Logger)

  // final: do not override
  async verify(ctx, { timeoutMs, maxRetries }): Promise<NormalizedResult>

  // adapters implement these two
  protected abstract callApi(ctx: VerifyContext, signal: AbortSignal): Promise<{ httpStatus: number; body: unknown; sent: unknown }>;
  protected abstract mapResponse(body: unknown): MappedFields;   // score/country/isDuplicate/verdict/flags/providerReference

  // adapters may override
  protected isRetryable(err: unknown): boolean   // default: network error, timeout, HTTP 5xx / 429
}
```
`verify()` does the following, so that adapters never have to:
1. `breaker.canCall()` is false → return `SKIPPED / CIRCUIT_OPEN` immediately.
2. Attempt loop (`1 + maxRetries`): an `AbortController` with `timeoutMs` calls `callApi`. On a retryable error, wait 300 ms and try again.
3. Success → `mapResponse(body)` → `status: OK`. **If `mapResponse` throws** (unexpected vendor shape) → `ERROR`, with the body kept in `raw` for debugging.
4. Failure → `TIMEOUT` (our timeout fired) or `ERROR`; the last attempt decides. Records `httpStatus`, `attemptCount`, `latencyMs`, `errorMessage`.
5. `breaker.record(vendorHealthy)`, once per `verify()`. Only a timeout, a network error, a 5xx or a 429 counts as a failure, whatever `isRetryable` says. A 4xx or an unexpected body means the vendor is up: if those counted, users sending bad tokens could open the breaker, and fail-open would let everyone through. Logs one line per call with provider, status, latency and attempts.
6. **It never throws.**

#### `CircuitBreaker`: `verifier/circuit-breaker.ts`
```ts
constructor(opts: { windowMs: 30_000; failureRatio: 0.5; minCalls: 20; openMs: 30_000 }, clock: Clock)
canCall(): boolean
record(success: boolean): void
```
- **Closed:** count calls in a rolling 30 s window. If there are at least 20 calls and at least 50% failed → **open**.
- **Open** for 30 s → **half-open**: one trial call is allowed. Success → closed; failure → open again.
- One instance per provider, in memory, per process. Different instances may disagree; that's acceptable.
- `minCalls` stops 1 failure out of 1 call from opening the breaker.
- Every `canCall()` that returns true must be followed by one `record()`; `BaseVerifier` guarantees it. Results that arrive while the breaker is open are ignored.
- **Test** with a fake clock: every state transition.

#### Adapters: `providers/verisoul/verisoul-verifier.ts`, `providers/research-defender/research-defender-verifier.ts`
Each adapter only implements `callApi`, `mapResponse` and `clientAssets`, and reads its settings from `providerConfig.<code>` (env). Each folder has `types.ts` (the vendor's request and response types), `__fixtures__/` (real sandbox responses) and a test.

| Field | Verisoul | Research Defender |
|---|---|---|
| score (0–100) | `account_score × 100` *(confirm)* | `threat_potential_score` |
| country | `true_country_code` | `country_code` |
| isDuplicate | multi-account flag | `duplicate_score > 0` |
| verdict | `decision` (REAL/FAKE) | none |
| flags | risk signals (`vpn`, `location_spoofing`, …) | failure reasons |
| providerReference | session id | request id |

Rules:
- Map `'WW'` and `''` to `undefined` for country.
- Clamp the score to 0–100.
- **Never put a secret in `raw.request`.**
- **Test:** every fixture maps correctly; a malformed body makes `mapResponse` throw.

#### `DecisionEngine`: `decision/decision-engine.ts`
```ts
constructor(checks: CheckMap)             // Readonly<Record<CheckType, Check>>: defaultChecks, or fakes in tests
decide(executions: ProviderExecution[], input: Omit<CheckInput, 'scoreThresholdCap'>): DecisionOutcome
```
For each provider:
- `status !== 'OK'` → **no checks run**; `decision = plan.onError` (VALID = fail-open); reason `"<code>:<STATUS>"`, kept for information only.
- `status === 'OK'` → run `plan.checks` in order, with `scoreThresholdCap = plan.scoreThresholdCap`. Any check that is not skipped and doesn't pass → `INVALID`. The reasons are the failed checks, e.g. `"verisoul:SCORE_BELOW_THRESHOLD"`.

**Final answer:** `INVALID` if **any ENFORCE** provider is INVALID. The top-level `reasons` contain only ENFORCE providers' reasons; SHADOW reasons stay on their provider entry. `resolvedCountry` = the first ENFORCE provider's country, if there is one.

The engine is a **pure function**: no I/O and no clock. **This is the most important test suite in the project:** table-driven tests covering every rule in the Detailed Design §7, including examples A–D.

#### `Check` (interface) + 4 checks: `decision/checks/`
```ts
interface Check<P> {
  readonly type: CheckType;
  readonly paramsSchema: z.ZodType<P>;
  run(result: NormalizedResult, input: CheckInput, params: P): CheckOutcome;   // pure
}
```
| Class | Params | Logic | Reason when failing |
|---|---|---|---|
| `ScoreCheck` | `{direction:'AT_LEAST'\|'AT_MOST', cap:number\|null}` | `cap = input.scoreThresholdCap ?? params.cap`; `threshold = dfp != null ? (cap != null ? min(dfp, cap) : dfp) : cap`. If `threshold` or `score` is null → skipped. AT_LEAST passes if `score ≥ threshold`; AT_MOST passes if `score ≤ threshold`. `thresholdUsed` is returned. | `SCORE_BELOW_THRESHOLD` / `SCORE_ABOVE_THRESHOLD` |
| `CountryCheck` | `{when:'ALWAYS'\|'GEO_LOCK_ONLY'}` | Skipped if the country is unknown, `expectedCountry` is missing, or `GEO_LOCK_ONLY && !geoLock`. Passes if they're equal (case-insensitive). | `COUNTRY_MISMATCH` |
| `DuplicateCheck` | `{}` | Skipped if `isDuplicate` is undefined; fails if true | `DUPLICATE` |
| `VerdictCheck` | `{allowedFlags:string[], requireAllAllowedFlags:boolean, requireCountryMatch:boolean}` | Skipped if the verdict is undefined. Passes if `REAL`. Fails if `OTHER` (a value the adapter didn't recognise). If `FAKE`, it passes only when the flags are non-empty **and** all are in `allowedFlags` **and** (if `requireAllAllowedFlags`) every allowed flag is raised **and** (if `requireCountryMatch`) the country is known and equals `expectedCountry`. Today's Verisoul rule uses both options. | `VERDICT_FAKE`, `VERDICT_OTHER` |

The checks are wired up by a typed object, not a registry class:

```ts
// checks/check.ts
export type CheckMap = Readonly<Record<CheckType, Check<unknown>>>;

// checks/default-checks.ts
export const defaultChecks: CheckMap = {
  SCORE: new ScoreCheck(), COUNTRY: new CountryCheck(), DUPLICATE: new DuplicateCheck(), VERDICT: new VerdictCheck(),
};
```
The engine runs `checks[config.type].run(...)`; PolicyService validates params with `checks[type].paramsSchema`. Because it is a `Record<CheckType, …>`, **TypeScript refuses to compile if a check type has no entry**. A test checks each entry sits under its own type. Tests swap in fakes with `{ ...defaultChecks, SCORE: fake }`.

A new check means one new class, one line in `defaultChecks`, and one value added to `CheckType` and the `check_type` ENUM.

### 4.4 Infrastructure: `repositories/`, `db/`, `clients/`, `config/`, `logging/`

#### `repositories/config-repository`: read-only config queries (plain SQL)
```ts
findApiKey(keyHash: string): Promise<{ key: ApiKeyRow; requester: Requester } | null>
findRequesterByCode(code: string): Promise<Requester | null>
findCountry(iso: string): Promise<{ id: number; isActive: boolean } | null>
loadPolicyRows(requesterId: number, isoCodes: string[]): Promise<PolicyRow[]>   // joined with providers
loadChecks(providerIds: number[], flow: Flow): Promise<CheckRow[]>
loadRateLimits(providerIds: number[]): Promise<RateLimitRow[]>
activeProviderCodes(): Promise<string[]>
touchApiKey(id: number, at: Date): Promise<void>
```

#### `VerificationRepository`: writes and lookups of results
```ts
save(record: VerificationRecordToSave): Promise<void>   // ONE transaction: request + provider_results + raw responses
findByPublicId(publicId: string, requesterId: number): Promise<VerificationRecord | null>
```

#### Database access: `db/pool.ts` (mysql2 + plain SQL, no ORM)
```ts
import mysql from 'mysql2/promise';

export const pool: mysql.Pool = (globalThis as any).__pool ??= mysql.createPool({
  uri: env.DATABASE_URL,
  connectionLimit: 10,
  timezone: 'Z',               // all DATETIMEs are UTC
  supportBigNumbers: true,
  bigNumberStrings: true,      // BIGINT ids → strings (JSON-safe; JS numbers lose precision past 2^53)
  decimalNumbers: true,        // DECIMAL(5,2) scores → numbers
  typeCast(field, next) {      // BOOLEAN (TINYINT(1)) → true/false instead of 1/0
    if (field.type === 'TINY' && field.length === 1) {
      const v = field.string();
      return v === null ? null : v === '1';
    }
    return next();
  },
});

/** Runs fn on ONE connection inside a transaction; commits, or rolls back on error. */
export async function withTransaction<T>(fn: (conn: mysql.PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
```
JSON columns come back already parsed (mysql2 does this by default).

**Rules (code-review rejects if broken):**
1. **Always use `?` placeholders**: `pool.execute('SELECT … WHERE key_hash = ?', [hash])`. **Never build SQL by concatenating strings** (SQL injection). For `IN (…)` lists, use `pool.query` with an array param, which mysql2 expands safely.
2. **SQL lives only in `src/server/repositories/`.** Each method returns typed domain objects, never raw rows. Map column names (`snake_case`) to fields (`camelCase`) in the repository.
3. **Anything that must happen on one connection** (multi-row saves, the rate-limit `LAST_INSERT_ID` read) goes through `withTransaction` or `pool.getConnection()`.
4. **Every repository method has an integration test against real MySQL** (docker-compose). This catches column-name typos that a compiler can't, since there's no ORM.

**Migrations:** [dbmate](https://github.com/amacneil/dbmate). Plain SQL files in `db/migrations/`, each with `-- migrate:up` / `-- migrate:down` sections. `npx dbmate up` applies new ones and records them in `schema_migrations`. A schema change is always a **new** file; never edit one that has already run anywhere. Seed data (`db/seed.sql`) is run once per environment, separately.

#### Others
| File | Purpose |
|---|---|
| `config/env.ts` | zod-validates `process.env` at startup and exports `getEnv()` + `getProviderConfig()`. **The only file that reads `process.env`.** |
| `db/pool.ts` | The mysql2 pool (`globalThis` singleton, so dev hot reload doesn't open a new pool each time) + `withTransaction` (above) |
| `logging/logger.ts` | The `Logger` interface classes depend on, plus `silentLogger` for tests |
| `logging/pino-logger.ts` | pino JSON logger behind that interface. **IPs and tokens are redacted.** |
| `clients/http-client.ts` | Thin wrapper around `fetch` (signal, JSON), so adapters can be tested with `msw` |
| `shared/clock.ts`, `shared/id-generator.ts` | `now()` and `ulid()` behind interfaces, so tests are deterministic |
| `shared/ttl-cache.ts` | Small in-memory TTL map used by PolicyService and ApiKeyAuthenticator |
| `shared/errors.ts` | `ApiError` subclasses: `UnauthorizedError` 401, `ForbiddenError` 403, `ValidationError` 400, `UnknownMarketError` 400, `NotFoundError` 404 |

### 4.5 Composition: `src/server/container.ts`
```ts
export function buildContainer(): Container {
  const clock = systemClock, log = logger, db = pool;
  const configRepo = new ConfigRepository(db);
  const registry = new VerifierRegistry();
  registry.register(new VerisoulVerifier(http, new CircuitBreaker(BREAKER_DEFAULTS, clock), clock, log));
  registry.register(new ResearchDefenderVerifier(http, new CircuitBreaker(BREAKER_DEFAULTS, clock), clock, log));
  // ... PolicyService, MySqlRateLimiter, Orchestrator, DecisionEngine(defaultChecks), services
}
export function getContainer(): Container { return (container ??= buildContainer()); }  // module-level, NOT globalThis
```
At startup (`instrumentation.ts`): validate the env, then `registry.assertCovers(await configRepo.activeProviderCodes())`. **Either failing stops the app.**

The container is kept in a module-level variable, not on `globalThis`, so a dev hot reload rebuilds it from the new code. Only the DB pool lives on `globalThis`, so reloads don't leak connections. Because Next.js may load a module more than once in a process, **recognise our errors with `isApiError()` / `isNotImplementedError()` from `shared/errors.ts`, never `instanceof`.**

---

## 5. One request, end to end

```mermaid
sequenceDiagram
    participant C as Caller backend
    participant R as VerificationRoute
    participant A as ApiKeyAuthenticator
    participant S as VerificationService
    participant P as PolicyService
    participant L as RateLimiter
    participant O as Orchestrator
    participant V as Verifiers (parallel)
    participant D as DecisionEngine
    participant DB as VerificationRepository

    C->>R: POST /v1/verify (Bearer key, body)
    R->>A: authenticate(header)
    A-->>R: Requester (or 401)
    R->>R: zod parse body (or 400)
    R->>S: verify(requester, input)
    S->>P: resolve(requester, market)
    P-->>S: ResolvedPolicy (plans, snapshot)
    loop each plan
        S->>S: token present? else SKIPPED/NO_TOKEN
        S->>L: tryConsume(limits) if limited
        L-->>S: false ⇒ SKIPPED/RATE_LIMITED
    end
    S->>O: run(callable plans)
    O->>V: verify() each, in parallel (timeout, retry, breaker)
    V-->>O: NormalizedResult[] (never throws)
    O-->>S: ProviderExecution[]
    S->>D: decide(executions, input)
    D-->>S: DecisionOutcome
    S->>DB: save(...) in one transaction (failure is logged, not thrown)
    S-->>R: VerificationResponse
    R-->>C: 200 { verificationId, decision, reasons, providers[] }
```

---

## 6. Folder layout

```
src/
├─ app/api/
│  ├─ v1/verify/route.ts                   VerificationRoute (POST)
│  ├─ v1/verifications/[id]/route.ts       VerificationRoute (GET)
│  ├─ v1/client/config/route.ts            ClientConfigRoute
│  └─ health/route.ts
├─ server/
│  ├─ container.ts
│  ├─ application/
│  │  ├─ api-key-authenticator.ts
│  │  ├─ verification-service.ts
│  │  ├─ client-config-service.ts
│  │  ├─ schemas.ts                         zod: request body, response DTO
│  │  └─ http.ts                            withErrorHandling(), bearer parsing
│  ├─ domain/
│  │  ├─ types.ts
│  │  ├─ policy/policy-service.ts
│  │  ├─ ratelimit/rate-limiter.ts           interface only
│  │  ├─ orchestrator/orchestrator.ts
│  │  ├─ verifier/                            shared by every provider
│  │  │  ├─ verifier.ts · verifier-registry.ts · base-verifier.ts
│  │  │  └─ circuit-breaker.ts · with-timeout.ts · failures.ts · results.ts
│  │  ├─ providers/                           one folder per vendor, nothing else
│  │  │  ├─ verisoul/            verisoul-verifier.ts · types.ts · __fixtures__/ · verisoul-verifier.test.ts
│  │  │  ├─ research-defender/   research-defender-verifier.ts · types.ts · __fixtures__/ · *.test.ts
│  │  │  └─ fake/fake-verifier.ts            configurable result/latency, for tests + local dev
│  │  └─ decision/
│  │     ├─ decision-engine.ts
│  │     └─ checks/  check.ts (Check, CheckMap) · default-checks.ts · score-check.ts · country-check.ts · duplicate-check.ts · verdict-check.ts
│  ├─ repositories/  config-repository.ts · verification-repository.ts · mysql-rate-limiter.ts   (ALL SQL)
│  ├─ db/            pool.ts
│  ├─ clients/       http-client.ts
│  ├─ config/        env.ts
│  ├─ logging/       logger.ts · pino-logger.ts
│  ├─ shared/        clock.ts · id-generator.ts · ttl-cache.ts · errors.ts
│  ├─ testing/builders.ts                    test data builders (aPlan, anInput, ...)
│  └─ startup.ts                             startup checks, called from instrumentation.ts
├─ instrumentation.ts
public/verification.js                      browser loader (separate doc)
db/migrations/ (dbmate) · db/seed.sql
```
Unit tests sit next to the file they test. Integration tests (real MySQL) live in `tests/integration/`.

**Naming.** Files and folders are kebab-case: one file per class, named after it (`ScoreCheck` → `score-check.ts`, its test `score-check.test.ts`). Next.js names such as `route.ts` and `[id]/` are allowed. `eslint-plugin-check-file` enforces this in `eslint.config.mjs`.

---

## 7. Adding a provider (the extensibility test)

1. Create `providers/<code>/<Name>verifier.ts extends BaseVerifier`, implementing `callApi`, `mapResponse` and `clientAssets`. Add fixtures and a test.
2. Add its env vars to `env.ts` and `.env.example`.
3. Add one `registry.register(...)` line in `container.ts`.
4. SQL: insert a `providers` row, its `provider_checks` rows, optionally `provider_rate_limits`, and `policies` rows in **SHADOW** mode.
5. Deploy, compare its results with the ENFORCE provider's, then switch the policy to ENFORCE.

**No other file changes.** If a change to another file seems necessary, the abstraction is leaking: raise it in review.

---

## 8. Build order

Phases and tasks use one numbering, the same as the task labels in each stub's `NotImplementedError`. What each task delivers and when it is done: [WORK-PLAN.md](WORK-PLAN.md).

| Task | Piece | Depends on |
|---|---|---|
| 1 | `types.ts`, `Verifier`, `Check`, `RateLimiter` interfaces, `errors.ts`, `container.ts`, `FakeVerifier`, route + `VerificationService` wired end to end (**done**) | — |
| 2a | The 4 checks + table-driven tests of the real rules (the `DecisionEngine` combining logic was done in task 1) | 1 |
| 2b | `BaseVerifier` + `CircuitBreaker` + `HttpClient` + tests (**done**) | 1 |
| 2c | `ConfigRepository`, `PolicyService`, `ApiKeyAuthenticator`, API key script (**done**) | 1 |
| 3a | `VerisoulVerifier` (+ its browser loader) | 2b + sandbox fixtures |
| 3b | `ResearchDefenderVerifier` (+ its browser loader) | 2b + sandbox fixtures |
| 3c | `MySqlRateLimiter`, `VerificationRepository` + integration tests | 2c |
| 4a | New flow server side: create / verify / sdk.js endpoints, `SdkScriptService` (§10; replaces `ClientConfigService`) | Phase 3 |
| 4b | Browser runtime (`UserVerifier.run`) and a test page | Phase 3 |
| 4c | Env var renames and seed changes for the first release | Phase 3 |

Tasks with the same number (2a, 2b, 2c; 3a, 3b, 3c; 4a, 4b) can be built at the same time: they touch different files and only meet through the types written in task 1. Stubs still label `ClientConfigService` as `'4'`; it is removed in 4a.

---

## 9. Open points

Tracked in [PENDING-DECISIONS.md](PENDING-DECISIONS.md). Points specific to this document:

1. **Callers treat anything other than `COMPLETED` as VALID** (fail-open). Assumed by the new flow; to be agreed with the caller teams (pending decision 2).
2. **Unknown market**: decided, it uses the `ZZ` policies (decision 3).
3. **`providers.on_error`** is honoured by the engine as designed. INVALID is allowed by the schema but should not be used (see the earlier discussion).

---

## 10. Planned changes for the new verification flow

Agreed 2026-12-23; not yet coded. Design: [CLIENT-SDK.md](CLIENT-SDK.md). Schema: [DB-SCHEMA.md §8](DB-SCHEMA.md#8-planned-changes-agreed-2026-12-23-not-yet-migrated).

### 10.1 Routes

| Route file | Endpoint | Auth | Calls |
|---|---|---|---|
| `v1/verifications/route.ts` (new) | `POST /v1/verifications` | API key | `verificationService.create(requester, input)` → `201` |
| `v1/verify/route.ts` (changed) | `POST /v1/verify` (+ `OPTIONS`) | One-use `verificationId`; CORS origin check | `verificationService.complete(request, client)` → `200` |
| `v1/verifications/[id]/route.ts` (unchanged) | `GET /v1/verifications/:id` | API key | `verificationService.getById(...)`, now with `status` |
| `v1/sdk/route.ts` (new; `next.config` rewrites `/v1/sdk.js` to it) | `GET /v1/sdk.js` | Public | `sdkScriptService.getScript(requester, market)` → JavaScript |
| `v1/client/config/route.ts` | **Removed** | | |

The visitor's IP is read from `X-Azure-ClientIP` by a small helper in `application/http.ts`, trusted only because App Service accepts traffic from our Front Door alone.

### 10.2 Application layer

**`VerificationService`** splits into creation and completion. The pipeline itself moves into `complete()` unchanged.
```ts
create(requester: Requester, input: VerificationInput): Promise<{ verificationId: string; expiresAt: string; sdkUrl: string }>
complete(req: VerifyRequest, client: { ip?: string; userAgent?: string; origin: string | null }): Promise<void>
getById(publicId: string, requester: Requester): Promise<VerificationRecord | null>   // + status
```
- `create`: validate the market (deactivated: `UnknownMarketError` → 400), insert the row as PENDING with `expires_at`, build `sdkUrl`.
- `complete`: `repo.claim(publicId)` (PENDING → PROCESSING, once only; `NotFoundError` 404 / `ConflictError` 409), check `origin` against the requester's `allowedOrigins` (`ForbiddenError` 403), then the existing steps: policy → token / rate-limit gates → orchestrator → engine → `repo.complete(...)`. A save failure is still logged, not thrown.

**`SdkScriptService`** replaces `ClientConfigService`:
```ts
constructor(deps: { configRepo, policy, rateLimiter, registry, clock, log })
getScript(requesterCode: string, market: string): Promise<{ source: string; etag: string }>
```
- Policy for requester + market; drop OFF and over-limit providers (`rateLimiter.isOver`, read-only); runtime + `registry.get(code).browserLoader()` for each remaining provider.
- In-memory cache per requester + market (30 s), one rebuild at a time, last good copy kept on errors. Unknown requester / market → a runtime with no providers (never a broken script).

### 10.3 Types (`domain/types.ts`, `application/schemas.ts`)

| Type | Change |
|---|---|
| `VerificationInput` (body of `POST /v1/verifications`) | **Add** `panelistId`, `sampleId`, `uniqueId`. **Remove** `tokens`, `ip`, `userAgent`, `retryCount` (they now arrive with `/v1/verify`). |
| `VerifyRequest` (new; body of `POST /v1/verify`) | `{ verificationId: string; tokens: Record<string, Record<string, string>>; clientRetryCount: number }`. Strict; ~8 KB limit. |
| `VerifyContext` | `token?: string` → `clientData?: Record<string, string>` (e.g. `{ sessionId }` or `{ token, pass }`). **Add** `panelistId`, `sampleId`, `uniqueId`. |
| `NormalizedResult.verdict` | `'REAL' \| 'FAKE' \| 'OTHER'`; `undefined` = empty decision (check skipped). |
| `VerificationRecord` | **Add** `status` (`PENDING` / `PROCESSING` / `COMPLETED` / `EXPIRED`) and `completedAt`; decision fields optional until COMPLETED. |
| `ClientAsset`, `ClientConfig` | **Removed** |

### 10.4 Domain layer

- **`Verifier`**: `clientAssets()` becomes `browserLoader(): { source: string; config: Record<string, unknown> }`. `source` is the provider's plain-JS loader (`providers/<code>/browser-loader.ts`); `config` holds **public** values only (Verisoul project ID and SDK host; RD publishable key and environment). `FakeVerifier` returns a loader that yields a fixed token.
- **`VerdictCheck`** (**done in 2a**): params gain `requireAllAllowedFlags` (Fake passes only if every allowed flag is raised and no other flag is, plus the country match). `OTHER` fails; `undefined` is skipped.
- **Adapters**: Verisoul `callApi` sends `account.id = "{panelistId}-{projectId}"`; RD uses the v3 server-to-server search with the private key and the `token` header (see [CLIENT-SDK.md §6.4](CLIENT-SDK.md#64-what-our-server-does-with-the-tokens)). The RD URL contains the private key: never log it.
- **Policy, orchestrator, decision engine, rate limiter, circuit breaker**: no change.

### 10.5 Infrastructure

**`VerificationRepository`**:
```ts
create(row: NewVerification): Promise<void>                                  // PENDING row
claim(publicId: string): Promise<ClaimedVerification | 'NOT_FOUND' | 'EXPIRED' | 'ALREADY_USED'>   // single UPDATE … WHERE status = 'PENDING'
complete(id: string, outcome: VerificationOutcome): Promise<void>            // ONE transaction: row + provider_results + raw responses
findByPublicId(publicId: string, requesterId: number): Promise<VerificationRecord | null>
```

**`config/env.ts`**: provider variables renamed as in [DB-SCHEMA.md §3.B](DB-SCHEMA.md) (`VERISOUL_SDK_HOST`; `RESEARCH_DEFENDER_ENV`, `_PUBLISHABLE_KEY`, `_PRIVATE_KEY`; `VERISOUL_PUBLIC_KEY` removed). Add `PUBLIC_BASE_URL` (the Front Door host, used to build `sdkUrl`) and `VERIFICATION_TTL_SECONDS` (default 900).

**`shared/errors.ts`**: add `ConflictError` (409).

### 10.6 Effect on the tasks

| Task | Effect |
|---|---|
| 2a (checks) | **Done.** `VerdictCheck` implements `requireAllAllowedFlags` and `OTHER` |
| 2b, 2c | None |
| 3a, 3b (adapters) | Use `clientData`; RD uses v3 server-to-server search; each adapter adds its `browser-loader.ts` |
| 3c (storage) | `VerificationRepository` gets `create` / `claim` / `complete`; new migration |
| 4a, 4b, 4c | New: the endpoints and `SdkScriptService` (4a), the browser runtime (4b), config and seed (4c) |
