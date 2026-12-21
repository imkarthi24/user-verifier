# VerificationService: 2-Week MVP Plan (first draft, superseded)

> **Superseded.** This was the first planning draft. The schema, policy model and plan changed after it was written (12 tables, policies per requester × market, a circuit breaker, no `/ops`-only admin). Use [../README.md](../README.md), [../WORK-PLAN.md](../WORK-PLAN.md), [../CLASS-ARCHITECTURE.md](../CLASS-ARCHITECTURE.md) and [../DB-SCHEMA.md](../DB-SCHEMA.md). Kept only as a record of the early decisions.

Stack: Next.js (App Router, API routes only) + TypeScript + MySQL (mysql2 driver, plain SQL, dbmate migrations).
Sources: the Detailed Design, the Simple Design and the ER diagram.
Goal: callers get a correct VALID / INVALID from one service, in **10 working days**.

---

## 1. What the MVP must do (non-negotiable)

1. **Secrets and decisions on the server.** The RD key leaves the browser. This is the main reason the project exists.
2. `POST /v1/verify` with an API key returns VALID / INVALID.
3. **Policy per market**: each provider is ENFORCE, SHADOW or OFF, changed by updating a DB row. It takes effect within 30 s, with no deploy.
4. **Today's rules, reproduced exactly:**
   - RD survey: Duplicate, Score AT_MOST dfpScore, Country when geo-locked.
   - Verisoul survey: Score AT_LEAST min(dfpScore, 75).
   - Verisoul registration: Verdict, with vpn and location_spoofing allowed if the country matches.
5. **Optional rate limit per provider.** Over the limit, the provider is SKIPPED.
6. **Fail-open.** If a provider errors, times out or is skipped, it never blocks a user.
7. **Every request and every provider result is saved**, raw response included.
8. **Adding a provider means one adapter class** plus config.

## 2. What we cut (and why it's safe)

| Cut | Instead | Add back when |
|---|---|---|
| Admin UI, `user` table, Auth.js | Change config with SQL scripts in `/ops`, run by the team | Non-developers need to switch markets |
| Admin API | Same | Same |
| Redis | Rate-limit counter in MySQL (≈3 req/s; MySQL handles it). Policy cache in memory. | Traffic grows 10× or more |
| Circuit breaker | Per-provider timeout + 1 retry + fail-open. A dead provider costs `timeoutMs` per request, not an outage. | A provider has a long outage |
| `audit_log` | Config changes are versioned SQL scripts in git; git log is the audit trail | Admin UI arrives |
| `/metrics`, dashboards | Structured JSON logs (pino) + `/health` + SQL queries on `provider_result` | After rollout |
| `country`, `provider_profile`, `js_assets`, separate rate-limit, check and response tables | Columns and JSON on fewer tables (§4) | Config grows |
| API-key rotation table | One `api_key_hash` per requester | First key rotation |
| Policy versioning | `policy.updated_at` | Admin UI |
| Mobile app platforms | WEB only | A caller asks |
| Idempotency | Every request is new (as the doc says) | — |

**Kept despite the time pressure:** unit tests for the decision checks. A wrong check either terminates real users or lets fraud through, so the tests are the cheapest insurance we have.

---

## 3. Flow

```
POST /v1/verify
  1. auth: sha256(Bearer key) → requester (gives flow: SURVEY | REGISTRATION)   ✗ 401
  2. validate body with zod                                                    ✗ 400
  3. policy = policies for market (fallback market '*'), cached 30 s
  4. for each provider with mode ≠ OFF:
       rate limit set? → tryConsume() → false ⇒ SKIPPED(RATE_LIMITED)
       no token?       → SKIPPED(NO_TOKEN)
  5. call the remaining providers in parallel (Promise.allSettled), each with timeout + 1 retry
  6. per provider: status OK → run its checks for this flow → VALID / INVALID
                   otherwise → VALID (fail-open)
  7. final = INVALID if any ENFORCE provider is INVALID, else VALID
  8. save request + provider results (one transaction) → respond
```

---

## 4. Schema: 6 tables

```sql
requester         id, code UK, name, flow ENUM('SURVEY','REGISTRATION'), api_key_hash UK, status, created_at, updated_at

provider          id, code UK ('verisoul','research_defender'), name, status,
                  timeout_ms INT DEFAULT 5000,
                  rate_limit_max INT NULL, rate_limit_window_sec INT NULL,   -- both NULL = no limit
                  checks JSON,          -- {"SURVEY":[{"type":"SCORE","direction":"AT_LEAST","cap":75}], "REGISTRATION":[...]}
                  client_config JSON,   -- {"scriptUrl":"...","publicKey":"...","env":"prod"} for verification.js
                  created_at, updated_at
                  -- API secrets are NOT here: env vars VERISOUL_API_KEY, RD_API_KEY

policy            id, market VARCHAR(8) ('US', or '*' = default), provider_id FK,
                  mode ENUM('ENFORCE','SHADOW','OFF'), updated_at
                  UNIQUE(market, provider_id)

verification_request
                  id BIGINT, public_id CHAR(26) UK (ULID), requester_id FK, flow, market,
                  project_id, campaign_id, respondent_id, dfp_score, expected_country, geo_lock,
                  ip VARCHAR(45), user_agent VARCHAR(512), retry_count,
                  decision ENUM('VALID','INVALID'), reasons JSON, latency_ms, created_at
                  INDEX(created_at), INDEX(project_id)

provider_result   id BIGINT, request_id FK, provider_id FK, mode,
                  status ENUM('OK','ERROR','TIMEOUT','SKIPPED'), skip_reason VARCHAR(32) NULL,
                  score DECIMAL(5,2), country CHAR(2), duplicate BOOL, verdict VARCHAR(8), flags JSON,
                  decision ENUM('VALID','INVALID'), check_results JSON, raw_response JSON,
                  error_message VARCHAR(512), latency_ms, created_at
                  UNIQUE(request_id, provider_id)

rate_limit_counter provider_id, window_start DATETIME, count INT,  PK(provider_id, window_start)
```

How this fixes the main ER-diagram gaps: checks are stored as JSON; API keys sit on the requester; flow is on the requester; the request table holds the decision inputs; there are no secrets in the DB; tables join by FK, not varchar; there is one `mode` column instead of two booleans.

The `checks` JSON is validated with zod **when the service starts**, so a typo in config fails the deploy rather than a user.

---

## 5. Code structure

```
verification-service/
├─ db/ migrations/ (dbmate) · seed.sql                # seed = today's rules + requesters + policies
├─ ops/                                               # SQL scripts: switch-market.sql, set-rate-limit.sql, new-api-key.ts
├─ docker-compose.yml                                 # mysql:8 for local dev
├─ next.config.ts                                     # output: 'standalone'; rewrite /v1/* → /api/v1/*
├─ public/verification.js                             # hand-written plain JS, no bundler
├─ src/
│  ├─ app/api/
│  │  ├─ v1/verify/route.ts               POST        (thin: auth → validate → service)
│  │  ├─ v1/verifications/[id]/route.ts   GET
│  │  ├─ v1/client/config/route.ts        GET ?market=&flow=
│  │  └─ health/route.ts
│  └─ server/                             # all logic; never imports 'next'
│     ├─ env.ts  db.ts  logger.ts  errors.ts  auth.ts
│     ├─ verification/   service.ts · schema.ts (zod) · types.ts
│     ├─ policy/         policyService.ts          (30 s in-memory cache, '*' fallback)
│     ├─ rateLimit/      rateLimiter.ts            (MySQL upsert)
│     ├─ providers/      types.ts · baseVerifier.ts · registry.ts
│     │                  verisoul.ts · researchDefender.ts · fake.ts
│     ├─ decision/       decisionEngine.ts · checks.ts (4 functions + zod param schemas)
│     └─ repository.ts
└─ tests/  decision.test.ts · providers.test.ts · api.test.ts
```

Note that the checks are **4 plain functions** in one file, not classes with an interface. There is less ceremony, and they are just as pluggable through a `{ SCORE: scoreCheck, ... }` map.

### Core contracts (written on day 1–2)
```ts
type Mode = 'ENFORCE' | 'SHADOW' | 'OFF';
type Flow = 'SURVEY' | 'REGISTRATION';

interface NormalizedResult {
  status: 'OK' | 'ERROR' | 'TIMEOUT' | 'SKIPPED';
  skipReason?: 'RATE_LIMITED' | 'NO_TOKEN';
  score?: number; country?: string; duplicate?: boolean; verdict?: 'REAL' | 'FAKE';
  flags: string[]; raw?: unknown; error?: string; latencyMs: number;
}

abstract class BaseVerifier {
  abstract readonly code: string;
  protected abstract call(input: VerifyInput, signal: AbortSignal): Promise<unknown>; // provider API only
  protected abstract map(raw: unknown): Partial<NormalizedResult>;                    // translation only
  async verify(input: VerifyInput, timeoutMs: number): Promise<NormalizedResult> {
    /* AbortController timeout, 1 retry on network/5xx/timeout after 300 ms, never throws */
  }
}

type CheckFn = (r: NormalizedResult, input: CheckInput, params: any) =>
  { type: string; passed: boolean; skipped?: boolean; reason?: string };
```

### API contract
Request (`Authorization: Bearer <key>`):
```json
{ "market":"US", "projectId":123, "campaignId":45, "respondentId":"abc",
  "dfpScore":60, "expectedCountry":"US", "geoLock":true,
  "ip":"203.0.113.7", "userAgent":"...", "retryCount":0,
  "tokens": { "verisoul":"<sessionId>", "research_defender":"<token>" } }
```
Response:
```json
{ "verificationId":"01JF...", "decision":"INVALID", "reasons":["verisoul:SCORE_BELOW_THRESHOLD"],
  "providers":[ { "provider":"verisoul", "mode":"ENFORCE", "status":"OK", "decision":"INVALID", "score":52 } ] }
```
A provider failure is never a 5xx response.

---

## 6. Schedule: 10 working days

The phase-wise plan that replaced this schedule is in [../WORK-PLAN.md](../WORK-PLAN.md).

**Biggest schedule risks (start them on day 1):**
1. **Provider sandbox credentials and docs.** Without real responses, the adapters are guesswork. Is the Verisoul score `account_score × 100`? Does RD support a server-side search with a browser token? (These are open items in the doc.)
2. **Caller-side changes** in TPSWebapp / MDFLSS belong to another team or codebase. Agree the API contract (§5) with them on day 1 so they can build in parallel.

---

## 7. Definition of done

- [ ] All 3 rule sets pass table-driven tests, including examples A–D from the Detailed Design §7.
- [ ] Each of the following yields VALID with the cause recorded: a provider timeout, a provider error, a rate limit hit, and a missing token.
- [ ] A market switches from Verisoul ENFORCE to RD ENFORCE by running `ops/switch-market.sql`, and requests use RD within 30 s.
- [ ] No provider secret appears in the browser or in the DB.
- [ ] Every request has a `verification_request` row and one `provider_result` row per provider, with the raw response.
- [ ] Deployed as a long-running container (not serverless), and `/health` is green.

## 8. Decisions taken for speed (tell me if any is wrong)

1. Policy is **per market**, not per requester × market.
2. More than one ENFORCE provider is **allowed** per market (any of them can fail the user).
3. No Redis, no admin UI. Config changes are made with SQL.
4. Hosting is a Docker container or VM.
