# VerificationService: Developer Guide

Start here. This page explains what the service does, how one request flows through it, how the code is organised, and what is left to build. The other documents go deeper:

| Document | Read it for |
|---|---|
| [WORK-PLAN.md](WORK-PLAN.md) | The phases still to build, and when each one counts as finished |
| [CLIENT-SDK.md](CLIENT-SDK.md) | **The verification flow** end to end: endpoints, the browser script, keys, spam protection, Azure Front Door / App Service setup, caller integration |
| [PENDING-DECISIONS.md](PENDING-DECISIONS.md) | Open questions, and recent decisions with their outcome |
| [CLASS-ARCHITECTURE.md](CLASS-ARCHITECTURE.md) | Every class: its API, dependencies, rules and tests |
| [RD-VERISOUL-REFERENCE.md](RD-VERISOUL-REFERENCE.md) | How TPS and MDFLSS use RD and Verisoul today, and where that differs from our design (§9) |
| [DB-SCHEMA.md](DB-SCHEMA.md) | The 11 tables and why they look the way they do |
| [../README.md](../README.md) | Running the project locally, scripts |

---

## 1. What the service does

Survey sites need to know whether a visitor is a real, unique person. Today TPS and MDFLSS call vendors such as Research Defender (RD) and Verisoul on their own, partly from browser code. This leaked RD's private key into the browser and lets users fake RD's pass/fail.

VerificationService moves that work to one server. The calling app **doesn't need to know which vendors are used**:

1. The **caller's server** registers a verification with us (the inputs that decide the outcome) and gets a `verificationId`.
2. The **page** loads our script. The script loads only the vendor SDKs that policy enables, collects their tokens and sends them to `POST /v1/verify`.
3. **Our server** asks each vendor about its token (server to server), applies the business rules and saves `VALID` or `INVALID`.
4. The **caller's server** reads the decision with `GET /v1/verifications/:id`.

Vendor secrets stay on our server; the browser never sees an API key or the decision. Rules and vendor choice are configured in the database per caller and market, so they change without a deploy. Full design: [CLIENT-SDK.md](CLIENT-SDK.md).

```mermaid
flowchart LR
    C[Caller server<br/>TPS, MDFLSS] -- "1. POST /v1/verifications<br/>API key + inputs" --> S[VerificationService<br/>behind Azure Front Door]
    S -- "verificationId" --> C
    C -- "2. page + verificationId" --> B[Browser]
    B -- "3. GET /v1/sdk.js (cached)" --> S
    B -- "4. vendor SDKs give tokens" --> B
    B -- "5. POST /v1/verify<br/>verificationId + tokens" --> S
    S -- "6. lookups, in parallel" --> V[Verisoul, RD APIs]
    S -- "7. save" --> DB[(MySQL)]
    C -- "8. GET /v1/verifications/:id<br/>API key" --> S
```

> **Status:** this flow was agreed on 2026-12-23. The code still has the earlier single `POST /v1/verify` (called by the caller's server with tokens); Phase 4 of the [work plan](WORK-PLAN.md) changes it. The core pipeline described in §3 is the same in both.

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
| **Check** | One rule applied to a provider's result: `SCORE`, `COUNTRY`, `DUPLICATE` or `VERDICT`. Which checks run, and their parameters, is set on each policy (`policies.checks`), so they can differ per requester, market and provider. |
| **NormalizedResult** | The one common format every adapter turns its vendor's response into. Checks only ever see this. |
| **Fail-open** | If a provider errors, times out or is skipped, it counts as `VALID`. A vendor problem must never block a real person. |

---

## 3. One verification, step by step

**1. The caller's server** calls `POST /v1/verifications` with `Authorization: Bearer <api key>`:

```json
{
  "market": "US", "platform": "WEB",
  "projectId": 123, "panelistId": 98765, "sampleId": 456, "campaignId": 45, "uniqueId": "abc-123",
  "dfpScore": 29, "expectedCountry": "US", "geoLock": true
}
```
We check the key (**401**), validate the body and the market (**400**), save the row as `PENDING` (valid ~15 min) and return `{ verificationId, expiresAt, sdkUrl }`.

**2. The page** includes `<script src="{sdkUrl}">` and calls `UserVerifier.run({ verificationId, onDone })`. The script (cached at Front Door per requester and market) loads the vendor SDKs, collects their tokens and calls `POST /v1/verify { verificationId, tokens }`. It always calls `onDone()` once, even on errors.

**3. Our server**, in `/v1/verify`:

| # | Step | Class | Can fail the request? |
|---|---|---|---|
| 1 | Claim the id: it must be `PENDING` and unexpired; it is marked `PROCESSING` so it works only once. Check the page's `Origin`. Take the visitor's IP from `X-Azure-ClientIP`. | `VerificationService`, `VerificationRepository` | Yes: **404 / 409 / 403** (no vendor is called) |
| 2 | Work out each provider's mode for this requester and market: the market's row wins over the `ZZ` row; no row means OFF. A market we don't have uses the `ZZ` rows. Each row brings its own checks. Cached 30 s. | `PolicyService` | No |
| 3 | Gate each ENFORCE / SHADOW provider: no token → `SKIPPED / NO_TOKEN`; this requester has no usable keys for the vendor → `SKIPPED / NO_CREDENTIALS`; over its rate limit → `SKIPPED / RATE_LIMITED` | `VerificationService`, `VendorCredentials`, `RateLimiter` | No |
| 4 | Call the remaining providers **in parallel**, server to server. Each call has a timeout, a retry and a circuit breaker; an open breaker gives `SKIPPED / CIRCUIT_OPEN`. | `Orchestrator`, `BaseVerifier`, adapters | No: adapters never throw |
| 5 | For each provider with status `OK`, run its checks. Any failing check makes that provider `INVALID`. A provider that isn't `OK` is `VALID` (fail-open). | `DecisionEngine`, checks | No |
| 6 | **Final decision: `INVALID` if any ENFORCE provider is `INVALID`**, else `VALID`. | `DecisionEngine` | No |
| 7 | Save the decision, every provider result and the raw vendor responses in one transaction; status `COMPLETED`. Reply `{ status: "COMPLETED" }`, **without the decision**. | `VerificationRepository` | No |

**4. The caller's server** calls `GET /v1/verifications/:id` (API key):

```json
{
  "verificationId": "01JF8Z3K7Q2M5N9P4R6S8T0V1W",
  "status": "COMPLETED",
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

Top-level `reasons` contain only ENFORCE providers' reasons. A requester can read only its own verifications. **If the status is anything other than `COMPLETED`, or any call fails, the caller treats the respondent as VALID** (fail-open). A vendor failure is never an error response.

### Rules for the first release

Matching today's behaviour exactly ([PENDING-DECISIONS.md](PENDING-DECISIONS.md) decision 7):

| Provider | Mode | Checks (SURVEY), in order |
|---|---|---|
| Research Defender | ENFORCE | DUPLICATE; SCORE at most `dfpScore` (equal passes) |
| Verisoul | SHADOW | VERDICT: Real passes; Fake passes only if `vpn` **and** `location_spoofing` are both raised, no other signal is, and the country matches |

Geo lock stays in TPS and MDFL (we return `country`). Registration is out of scope. `db/seed.sql` still has the earlier rules (Verisoul SCORE, an RD COUNTRY check, registration requesters) until task 4c changes it.

---

## 4. How the code is organised

```
src/app/api/              HTTP routes only. Parse, call one service, map errors. ~20 lines each.
src/server/
  application/            The steps of a request: VerificationService, ApiKeyAuthenticator,
                          request schema, HTTP helpers
  domain/                 Business rules. No SQL, no HTTP framework.
    policy/               PolicyService
    orchestrator/         Orchestrator (parallel provider calls)
    verifier/             Shared by every provider: Verifier interface, BaseVerifier,
                          CircuitBreaker, VerifierRegistry, timeout and error helpers
    providers/            One folder per vendor adapter, plus FakeVerifier for tests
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
| Typed map | `defaultChecks` (`Record<CheckType, Check>`) | Look up a check by its `type`. A check type with no class is a compile error. |
| Config-driven checks | `policies.checks` + `checks/` | A rule change is a DB update, not a code change. Params are validated with zod. |
| Circuit breaker | `CircuitBreaker`, one per provider and requester | A dead vendor is skipped for 30 s instead of costing a full timeout on every request. |

### Adding a provider

1. Create `src/server/domain/providers/<code>/` with the adapter (`callApi`, `mapResponse`), its browser loader (`browser-loader.ts`: how to load the vendor SDK and get a token), `types.ts`, fixtures and a test.
2. Add its env vars to `config/env.ts` and `.env.example`.
3. Register it in `container.ts` (one line).
4. SQL: a `providers` row, optionally `provider_rate_limits`, and `policies` rows with their checks in **SHADOW** mode.
5. Deploy, compare its results with the ENFORCE provider's, then switch the policy to ENFORCE.

No other file should need to change. If one does, raise it in review.

---

## 5. Data, briefly

Full details in [DB-SCHEMA.md](DB-SCHEMA.md).

| Group | Tables |
|---|---|
| Who calls | `requesters`, `requester_api_keys` (sha256 hash only), `users` |
| What to run | `providers`, `provider_rate_limits`, `policies`, `countries` |
| What happened | `verification_requests`, `provider_results`, `provider_raw_responses` |
| Counters | `rate_limit_counters` |

**No secrets in the database.** Each requester has its own vendor keys, kept in Azure Key Vault (locally: `.env`). See [DB-SCHEMA.md §3.B](DB-SCHEMA.md#b-configuration).

---

## 6. The plan

The base setup is done. It is a working pipeline with fakes. Everything left is a stub that throws `NotImplementedError` naming its task (2a, 2b, …), and the API returns **501** for those. Phases and tasks share one numbering; details and finish criteria are in [WORK-PLAN.md](WORK-PLAN.md).

| Phase | What | Tasks | Status |
|---|---|---|---|
| 1 | Skeleton: types, wiring, pipeline with fakes, routes, database | 1 | Done |
| 2 | Core logic that needs no vendor | 2a checks · 2b calling a vendor safely · 2c config, policy, auth | Done |
| 3 | Real vendors and storage | 3a Verisoul · 3b RD · 3c rate limiter, storage | Needs sandbox access |
| 4 | The new verification flow ([CLIENT-SDK.md](CLIENT-SDK.md)) | 4a server endpoints · 4b browser script · 4c config, seed | Designed, waiting for review |
| 5 | Live on Azure, tested end to end | 5a Azure setup · 5b end-to-end tests · 5c ops scripts, runbook | |
| 6 | Rollout: callers log our decision, compare, then act on it; rotate the RD keys | 6 | |
| 7 | Admin UI for all configuration (until then: `db/seed.sql` and scripts) | 7a foundation · 7b requesters, API keys · 7c providers, limits · 7d countries, policies, checks | Can run alongside 3–6 |

### Picking up a piece of work

1. Find your task's stubs: `grep -rn "NotImplementedError(" src --include=*.ts | grep -v errors.ts`.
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
