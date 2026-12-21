# VerificationService: Work Plan

What is left to build after the base setup, in phases. Each phase says what it delivers, which files change, and how we know it's finished.

- How the service works: [README.md](README.md)
- Class contracts: [CLASS-ARCHITECTURE.md](CLASS-ARCHITECTURE.md)
- Tables: [DB-SCHEMA.md](DB-SCHEMA.md)
- Open decisions: [PENDING-DECISIONS.md](PENDING-DECISIONS.md)

> **Phase 3 is on hold** until [pending decision 1](PENDING-DECISIONS.md#1-browser-sdk-delivery-and-spam-protection) (browser SDK delivery and spam protection) is made. It will replace `/v1/client/config` with a server-generated `/v1/sdk.js` and change the `/v1/verify` body.

**Step labels.** Every unfinished method throws `NotImplementedError('<Class.method>', '<step>')`. The step label (`2a`, `2b`, …) is the one used in the tables below. To list what is still open:

```bash
grep -rn "NotImplementedError(" src --include=*.ts | grep -v errors.ts
```

---

## Overview

```mermaid
flowchart LR
    P0[Phase 0<br/>Base setup<br/><b>done</b>] --> P1A[1A Checks]
    P0 --> P1B[1B BaseVerifier,<br/>CircuitBreaker, HttpClient]
    P0 --> P1C[1C Config reads,<br/>policy, auth]
    P1B --> P2A[2A Verisoul adapter]
    P1B --> P2B[2B RD adapter]
    P1C --> P2C[2C Rate limiter,<br/>result storage]
    P1A --> P4
    P2A --> P4[Phase 4<br/>Integration and hardening]
    P2B --> P4
    P2C --> P3[Phase 3<br/>Browser config + loader]
    P3 --> P4
    P4 --> P5[Phase 5<br/>Rollout: SHADOW → ENFORCE]
    T[Track T: sandbox access,<br/>caller contract, open decisions] -.-> P2A
    T -.-> P2B
    T -.-> P5
```

| Phase | Delivers | Steps | Can run in parallel with | Rough size |
|---|---|---|---|---|
| 0 | Skeleton: contracts, wiring, pipeline, routes | 1 | — | done |
| 1 | Core logic that needs no vendor | 2a, 2b, 2c | 1A, 1B and 1C with each other | 3 days |
| 2 | Real providers and real storage | 3a, 3b, 3c | 2A, 2B and 2C with each other | 2–3 days |
| 3 | Browser config endpoint and `verification.js` | 4 | Phase 2A / 2B | 1–2 days |
| 4 | End-to-end tests, ops scripts, deployable container | — | — | 2 days |
| 5 | Callers switched over, SHADOW first | — | — | after staging |
| T | Things outside the code that block later phases | — | everything; **start on day 1** | ongoing |

Phases 1A, 1B and 1C touch different files and only meet through `src/server/domain/types.ts`, so they can be built at the same time without merge conflicts.

---

## Phase 0: Base setup (done)

What's in place:
- Shared types (`domain/types.ts`), interfaces (`Verifier`, `Check`, `RateLimiter`, `Logger`), errors and their HTTP codes.
- `VerificationService` runs the whole pipeline; `Orchestrator`, `DecisionEngine` (combining rules), `VerifierRegistry`, `FakeVerifier` are implemented.
- Routes: `POST /v1/verify`, `GET /v1/verifications/:id`, `GET /v1/client/config`, `GET /health`.
- `container.ts` wiring, startup checks (`instrumentation.ts`), env validation, mysql2 pool, pino logger.
- DB migration and seed, lint rules for the layer boundaries and file naming.
- `verification-service.test.ts` runs the pipeline end to end with fakes.

`npm run check` passes: 35 tests pass and 48 are `it.todo`, waiting for the phases below.

---

## Phase 1: Core logic

Goal: everything that doesn't need a vendor is implemented and unit-tested.

**First task for whoever starts Phase 1:** bring up MySQL (`docker compose up -d`, `npm run db:up`, `npm run db:seed`) and fix anything that fails. The migration and seed have not yet run against a real database.

### 1A: Decision checks (step 2a)

| Work | Files |
|---|---|
| `run()` for `ScoreCheck`, `CountryCheck`, `DuplicateCheck`, `VerdictCheck` | `src/server/domain/decision/checks/*-check.ts` |
| Replace the `it.todo` entries with table-driven tests | `checks/checks.test.ts`, `decision/decision-engine.test.ts` |

The rules are in [CLASS-ARCHITECTURE.md §4.3](CLASS-ARCHITECTURE.md) (the "Check" table).

**Done when:**
- Every rule in Detailed Design §7 has a test, including examples A–D.
- Each check's skip conditions are tested, not only pass and fail.
- No check reads the clock, the DB or env: checks are pure functions.

This is the most important test suite in the project. A wrong check either blocks real users or lets fraud through.

### 1B: Calling a vendor safely (step 2b)

| Work | Files |
|---|---|
| `BaseVerifier.verify()`: timeout, retry, mapping, never throws | `src/server/domain/providers/base-verifier.ts` |
| `CircuitBreaker` (rolling window, open, half-open) | `src/server/domain/providers/circuit-breaker.ts` |
| `FetchHttpClient` (fetch + AbortSignal + JSON) | `src/server/clients/http-client.ts` |
| Tests | `base-verifier.test.ts`, `circuit-breaker.test.ts` |

**Done when:**
- Tests cover success, timeout, a 5xx then success on retry, a 4xx with no retry, `mapResponse` throwing, and an open breaker returning `SKIPPED / CIRCUIT_OPEN`.
- Breaker tests use `FakeClock` and cover every state change.
- `verify()` can't throw: tested by making `callApi` throw non-Error values too.

### 1C: Config reads, policy and auth (step 2c)

| Work | Files |
|---|---|
| The remaining `ConfigRepository` queries | `src/server/repositories/config-repository.ts` |
| `PolicyService.resolve()`: market beats `ZZ`, flow checks, 30 s cache | `src/server/domain/policy/policy-service.ts` |
| `ApiKeyAuthenticator.authenticate()`: sha256 lookup, 60 s cache | `src/server/application/api-key-authenticator.ts` |
| Tests | unit tests for both services; integration tests for the repository in `tests/integration/` |

**Done when:**
- These policy cases are tested:
  - a market row overrides the `ZZ` row;
  - with no market row, the `ZZ` row applies;
  - an unknown market returns 400;
  - invalid check params drop that provider;
  - cache hit and expiry.
- These auth cases are tested: unknown key, inactive key, expired key, inactive requester, malformed header.
- Every repository method has an integration test against the docker MySQL.

---

## Phase 2: Real providers and real storage

Goal: a real request goes to the Verisoul and RD sandboxes, and the result is saved.

**Needs:** Phase 1B for the adapters, Phase 1C for storage, and sandbox credentials from Track T.

### 2A: Verisoul adapter (step 3a) and 2B: Research Defender adapter (step 3b)

| Work | Files |
|---|---|
| `callApi`, `mapResponse`, `clientAssets` | `src/server/domain/providers/verisoul/`, `.../research-defender/` |
| Vendor request/response types | `types.ts` in each folder |
| Real sandbox responses, saved as JSON | `__fixtures__/` in each folder |
| Env vars for the provider | `config/env.ts`, `.env.example` |

The field mapping table is in [CLASS-ARCHITECTURE.md §4.3](CLASS-ARCHITECTURE.md) ("Adapters").

**Done when:**
- Every fixture maps to the expected `NormalizedResult`.
- A malformed body makes `mapResponse` throw, so `BaseVerifier` turns it into `ERROR`.
- No API key appears in `raw.request` or in the logs.
- Verisoul's score scale (`account_score × 100`?) has been confirmed against real data.

### 2C: Rate limiter and result storage (step 3c)

| Work | Files |
|---|---|
| `MySqlRateLimiter.tryConsume()` / `isOver()` | `src/server/repositories/mysql-rate-limiter.ts` |
| `VerificationRepository.save()` (one transaction) / `findByPublicId()` | `src/server/repositories/verification-repository.ts` |
| Integration tests | `tests/integration/` |

**Done when:**
- 100 parallel `tryConsume` calls with a limit of 50 give exactly 50 `true`.
- A new window resets the count.
- `save()` writes the request, every provider result and the raw responses, or nothing.
- `GET /v1/verifications/:id` returns a saved request, and only to the requester that made it.

---

## Phase 3: Browser config and loader (step 4)

Goal: the survey page learns which vendor SDKs to load, loads them, and sends the tokens to its own backend.

| Work | Files |
|---|---|
| `ClientConfigService.getConfig()`: origin check, OFF and over-limit providers left out | `src/server/application/client-config-service.ts` |
| CORS headers for the allowed origin only | `src/app/api/v1/client/config/route.ts` |
| `verification.js`: fetch the config, load the SDKs, collect tokens (3 tries, 500 ms apart) | `public/verification.js` (plain JS, no bundler) |

**Done when:**
- A wrong `Origin` gets 403.
- An OFF provider and an over-limit provider are not in the response.
- The config check never uses up rate-limit quota.
- The loader works on a test page with both SDKs, and with one SDK failing to load.

---

## Phase 4: Integration and hardening

Goal: the service is deployable, observable and safe to point a caller at.

| Work | Where |
|---|---|
| End-to-end tests against the sandboxes: all three rule sets (RD survey, Verisoul survey, Verisoul registration) | `tests/integration/` |
| Fail-open tests: provider timeout, provider error, rate limit hit, missing token, open circuit. Each returns VALID and is saved with its reason. | `tests/integration/` |
| Ops SQL scripts: switch a market's ENFORCE provider, add an API key, change a rate limit | `ops/` (new) |
| Dockerfile for the standalone build; staging deploy | repo root |
| Runbook: switch a market, add a key, read the logs, what to do when a vendor is down | `docs/RUNBOOK.md` (new) |
| Log review: no tokens, API keys or raw IPs in any log line | — |

**Done when:**
- A market switches providers by running one ops script, with no deploy, within 30 s.
- `/health` is green on staging.
- Every request on staging has a `verification_requests` row and one `provider_results` row per provider.

---

## Phase 5: Rollout

Goal: callers use the service, and the old in-browser vendor logic is gone.

1. Callers start sending requests and **log the result without acting on it**.
2. Compare the service's decisions with today's decisions for a few days. Investigate every difference.
3. Callers act on the result, one requester and market at a time.
4. A new provider always starts in **SHADOW** mode and moves to ENFORCE only after its SHADOW results have been compared.
5. **Rotate the Research Defender private key.** The current key was exposed in browser JavaScript, so the rotation must happen once no browser code uses it.
6. Remove the old client-side vendor code from the callers.

---

## Track T: Outside the code (start on day 1)

These block later phases and depend on other people, so start them first.

| Item | Blocks |
|---|---|
| Sandbox credentials and API docs for Verisoul and RD; save real responses as fixtures | Phase 2A / 2B |
| Agree the API contract (request, response, error codes) with the caller teams | Phase 5 |
| Decide: what does a caller do on a non-200 response or a timeout? (Expected: treat it as VALID.) | Phase 5 |
| Decide: unknown market → 400 (current), or quietly use `ZZ`? | Phase 1C |
| Confirm the default policies in `db/seed.sql`, marked `CONFIRM` (registration: Verisoul ENFORCE, RD OFF) | Phase 4 |
| Confirm whether RD supports a server-side lookup with a browser token | Phase 2B |
| Staging environment: a host for the container and a MySQL 8 database | Phase 4 |
