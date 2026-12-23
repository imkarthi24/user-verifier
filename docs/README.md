# VerificationService: Developer Guide

Start here. This page explains what the service does, how one request flows through it, how the code is organised, and what is left to build. The other documents go deeper:

| Document | Read it for |
|---|---|
| [WORK-PLAN.md](WORK-PLAN.md) | The phases still to build, and when each one counts as finished |
| [PENDING-DECISIONS.md](PENDING-DECISIONS.md) | Open decisions. **The browser SDK design (decision 1) will change the browser side and the `/v1/verify` body described below.** |
| [CLASS-ARCHITECTURE.md](CLASS-ARCHITECTURE.md) | Every class: its API, dependencies, rules and tests |
| [DB-SCHEMA.md](DB-SCHEMA.md) | The 12 tables and why they look the way they do |
| [../README.md](../README.md) | Running the project locally, scripts |

---

## 1. What the service does

Survey and registration sites need to know whether a visitor is a real, unique person. Today each site calls vendors such as Verisoul and Research Defender (RD) on its own, some of it from browser code. This leaked a vendor secret key into the browser.

VerificationService moves that work to one server:

1. The **browser** loads the vendor SDKs and gets a token from each one.
2. The **caller's backend** sends those tokens to `POST /v1/verify` with its API key.
3. The **service** asks each vendor about its token, applies the business rules, and answers `VALID` or `INVALID`.

Vendor secrets stay on the server. Rules and vendor choice are configured in the database per caller and market, so they change without a deploy.

```mermaid
flowchart LR
    B[Browser<br/>survey page] -- "1. GET /v1/client/config" --> S
    B -- "2. vendor SDKs give tokens" --> B
    B -- "3. tokens" --> C[Caller backend<br/>TPSWeb, MDFLSS, ...]
    C -- "4. POST /v1/verify<br/>Bearer API key" --> S[VerificationService]
    S -- "5. lookups, in parallel" --> V1[Verisoul API]
    S --> V2[Research Defender API]
    S -- "6. save" --> DB[(MySQL)]
    S -- "7. VALID / INVALID" --> C
```

---

## 2. Words used everywhere

| Term | Meaning |
|---|---|
| **Requester** | A calling system, such as `TPSWEB`. It has API keys, allowed browser origins and one **flow**. |
| **Flow** | `SURVEY` or `REGISTRATION`. Decides which checks run. |
| **Market** | The respondent's country (ISO-2, such as `US`). `ZZ` is the default market used when a market has no row of its own. |
| **Provider** | A vendor such as `verisoul` or `research_defender`. Each has one adapter class. |
| **Policy** | One row per requester × market × provider, giving the provider's **mode**. |
| **Mode** | `ENFORCE`: its answer counts. `SHADOW`: it is called and saved, but its answer is ignored. `OFF`: not called. |
| **Check** | One rule applied to a provider's result: `SCORE`, `COUNTRY`, `DUPLICATE` or `VERDICT`. Which checks run, and their parameters, is set in the `provider_checks` table per provider and flow. |
| **NormalizedResult** | The one common format every adapter turns its vendor's response into. Checks only ever see this. |
| **Fail-open** | If a provider errors, times out or is skipped, it counts as `VALID`. A vendor problem must never block a real person. |

---

## 3. One request, step by step

`POST /v1/verify` with `Authorization: Bearer <api key>`:

```json
{
  "market": "US",
  "platform": "WEB",
  "projectId": 123, "campaignId": 45, "respondentId": "abc",
  "dfpScore": 60, "expectedCountry": "US", "geoLock": true,
  "ip": "203.0.113.7", "userAgent": "Mozilla/5.0 ...", "retryCount": 0,
  "tokens": { "verisoul": "<session id>", "research_defender": "<token>" }
}
```

| # | Step | Class | Can fail the request? |
|---|---|---|---|
| 1 | Hash the API key, find the requester | `ApiKeyAuthenticator` | Yes: **401** |
| 2 | Validate the body (unknown fields are rejected) | zod schema in `application/schemas.ts` | Yes: **400** |
| 3 | Work out each provider's mode for this requester and market: the market's row wins over the `ZZ` row; no row means OFF. Attach each provider's checks for the requester's flow. Cached 30 s. | `PolicyService` | Unknown market: **400** |
| 4 | Gate each ENFORCE / SHADOW provider: no token → `SKIPPED / NO_TOKEN`; over its rate limit → `SKIPPED / RATE_LIMITED` | `VerificationService`, `RateLimiter` | No |
| 5 | Call the remaining providers **in parallel**. Each call has a timeout, a retry and a circuit breaker; an open breaker gives `SKIPPED / CIRCUIT_OPEN`. | `Orchestrator`, `BaseVerifier`, adapters | No: adapters never throw |
| 6 | For each provider with status `OK`, run its checks. Any failing check makes that provider `INVALID`. A provider that isn't `OK` is `VALID` (fail-open). | `DecisionEngine`, checks | No |
| 7 | **Final decision: `INVALID` if any ENFORCE provider is `INVALID`**, else `VALID`. | `DecisionEngine` | No |
| 8 | Save the request, every provider result and the raw vendor responses in one transaction. A save failure is logged; the answer is still returned. | `VerificationRepository` | No |

Response (`200`):

```json
{
  "verificationId": "01JF8Z3K7Q2M5N9P4R6S8T0V1W",
  "decision": "INVALID",
  "reasons": ["research_defender:SCORE_ABOVE_THRESHOLD"],
  "country": "US",
  "providers": [
    { "provider": "research_defender", "mode": "ENFORCE", "policyVersion": 1, "status": "OK",
      "skipReason": null, "decision": "INVALID", "score": 72, "country": "US",
      "reasons": ["research_defender:SCORE_ABOVE_THRESHOLD"] },
    { "provider": "verisoul", "mode": "SHADOW", "policyVersion": 1, "status": "TIMEOUT",
      "skipReason": null, "decision": "VALID", "score": null, "country": null,
      "reasons": ["verisoul:TIMEOUT"] }
  ]
}
```

Top-level `reasons` contain only ENFORCE providers' reasons. **A vendor failure is never a 5xx.** Only a bad key, a bad body or an unknown market fail the request.

`GET /v1/verifications/:id` returns a saved result, and only to the requester that created it.

### The rules in use today

These come from `db/seed.sql`:

| Provider | Flow | Checks, in order |
|---|---|---|
| Research Defender | SURVEY | DUPLICATE; SCORE at most `dfpScore`; COUNTRY when geo-locked |
| Verisoul | SURVEY | SCORE at least `min(dfpScore, 75)` |
| Verisoul | REGISTRATION | VERDICT must be REAL, except a FAKE verdict caused only by `vpn` / `location_spoofing` when the country matches |

Default policies (`ZZ`):
- SURVEY: RD ENFORCE, Verisoul SHADOW.
- REGISTRATION: Verisoul ENFORCE, RD OFF. Not yet confirmed by the business.

### The browser side

`GET /v1/client/config?requester=TPSWEB&market=US` tells `verification.js` which vendor SDKs to load. It:
- checks the `Origin` header against the requester's allowed origins;
- leaves out OFF providers and providers over their rate limit;
- never uses up rate-limit quota.

---

## 4. How the code is organised

```
src/app/api/              HTTP routes only. Parse, call one service, map errors. ~20 lines each.
src/server/
  application/            The steps of a request: VerificationService, ApiKeyAuthenticator,
                          ClientConfigService, request schema, HTTP helpers
  domain/                 Business rules. No SQL, no HTTP framework.
    policy/               PolicyService
    orchestrator/         Orchestrator (parallel provider calls)
    providers/            Verifier interface, BaseVerifier, CircuitBreaker, VerifierRegistry,
                          one folder per vendor adapter, FakeVerifier for tests
    decision/             DecisionEngine, checks/ (the 4 checks + defaultChecks map)
    ratelimit/            RateLimiter interface
    types.ts              The shared types every class codes against
  repositories/           ALL SQL: ConfigRepository, VerificationRepository, MySqlRateLimiter
  db/                     mysql2 pool + withTransaction
  clients/                HttpClient for outbound vendor calls
  config/                 env.ts: the only reader of process.env
  logging/                Logger interface + pino implementation
  shared/                 Clock, ULID ids, TTL cache, error classes
  container.ts            The only place objects are created and wired together
db/migrations/            Schema (dbmate)            db/seed.sql   Seed data
tests/                    API and integration tests (unit tests sit next to their file)
```

**Layer rules.** The first three are enforced by lint:
1. Nothing in `src/server` imports `next`.
2. Only `db/` and `repositories/` import `mysql2`; domain code doesn't even import the pool.
3. File and folder names are kebab-case; class names stay PascalCase (`ScoreCheck` in `score-check.ts`).
4. Every class receives its dependencies through its constructor; only `container.ts` calls `new`.

**Patterns, and where they are:**

| Pattern | Where | Why |
|---|---|---|
| Adapter | `providers/<vendor>/` | Each vendor's API is translated into `NormalizedResult`; nothing else knows vendor field names. |
| Template method | `BaseVerifier.verify()` | Timeout, retry, circuit breaker, logging and error handling are written once. Adapters only write `callApi` and `mapResponse`. |
| Registry | `VerifierRegistry` | Look up an adapter by provider code. Startup fails if an active provider has no adapter. |
| Typed map | `defaultChecks` (`Record<CheckType, Check>`) | Look up a check by its `check_type`. A check type with no class is a compile error. |
| Config-driven checks | `provider_checks` table + `checks/` | A rule change is a DB update, not a code change. Params are validated with zod. |
| Circuit breaker | `CircuitBreaker`, one per provider | A dead vendor is skipped for 30 s instead of costing a full timeout on every request. |

### Adding a provider

1. Create `src/server/domain/providers/<code>/` with the adapter (`callApi`, `mapResponse`, `clientAssets`), `types.ts`, fixtures and a test.
2. Add its env vars to `config/env.ts` and `.env.example`.
3. Register it in `container.ts` (one line).
4. SQL: a `providers` row, its `provider_checks` rows, optionally `provider_rate_limits`, and `policies` rows in **SHADOW** mode.
5. Deploy, compare its results with the ENFORCE provider's, then switch the policy to ENFORCE.

No other file should need to change. If one does, raise it in review.

---

## 5. Data, briefly

Full details in [DB-SCHEMA.md](DB-SCHEMA.md).

| Group | Tables |
|---|---|
| Who calls | `requesters`, `requester_api_keys` (sha256 hash only), `users` |
| What to run | `providers`, `provider_checks`, `provider_rate_limits`, `policies`, `countries` |
| What happened | `verification_requests`, `provider_results`, `provider_raw_responses` |
| Counters | `rate_limit_counters` |

**No secrets in the database.** Vendor keys are env vars, read only by `config/env.ts`.

---

## 6. The plan

The base setup is done. It is a working pipeline with fakes. Everything left is a stub that throws `NotImplementedError` naming its step, and the API returns **501** for those. Details and finish criteria for each phase are in [WORK-PLAN.md](WORK-PLAN.md).

| Phase | What | Status |
|---|---|---|
| 0 | Base setup: contracts, wiring, pipeline, routes, schema | Done |
| 1 | Core logic: checks (1A), safe vendor calls (1B), config/policy/auth (1C), built in parallel | Next |
| 2 | Verisoul and RD adapters, rate limiter, result storage | Needs sandbox access |
| 3 | Browser config endpoint and `verification.js` | |
| 4 | End-to-end tests, ops scripts, container, staging | |
| 5 | Rollout: callers in SHADOW, compare, then ENFORCE; rotate the RD key | |

### Picking up a piece of work

1. Find your step's stubs: `grep -rn "NotImplementedError(" src --include=*.ts | grep -v errors.ts`.
2. Read that class's section in [CLASS-ARCHITECTURE.md §4](CLASS-ARCHITECTURE.md). It lists the API, the rules and what to test.
3. Turn the matching `it.todo` tests into real tests, then implement until they pass.
4. Run `npm run check` (typecheck, lint, tests) before opening a PR.

---

## 7. Rules that get a PR rejected

- An adapter throws instead of returning `ERROR` / `TIMEOUT` / `SKIPPED`.
- A check or the `DecisionEngine` does I/O or reads the clock. They must stay pure.
- SQL built by joining strings. Always use `?` placeholders.
- SQL outside `src/server/repositories/`.
- A token, API key or raw IP in a log line.
- An env var prefixed `NEXT_PUBLIC_`, or `process.env` read outside `config/env.ts`.
- Business logic in a route file.
- Editing a migration that has already run anywhere. Add a new one.
