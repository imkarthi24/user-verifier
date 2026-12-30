# VerificationService: Work Plan

What has been built, what is left, and in what order.

## How to read this plan

- The work is split into **7 phases**, done in order. (Phase 5 needs only 2c, so it doesn't wait for open vendor questions in Phase 3.)
- Each phase has one or more **tasks**, labelled with the phase number and a letter: **2a, 2b, 2c**, and so on.
- **Tasks in the same phase can be built at the same time** by different people. They touch different files. (Exception: Phase 5 is built in order: 5a, 5b, 5c; 5d any time after 5a.)
- **The same labels are used in the code.** Every unfinished method throws `NotImplementedError('<what>', '<task>')`, for example `NotImplementedError('CircuitBreaker.canCall', '2b')`. To list everything still open:
  ```bash
  grep -rn "NotImplementedError(" src --include=*.ts | grep -v errors.ts
  ```
- Each task says **what to build**, **which files**, and **when it is done**.

Related: [README.md](README.md) (how the service works) · [CLIENT-SDK.md](CLIENT-SDK.md) (the verification flow) · [CLASS-ARCHITECTURE.md](CLASS-ARCHITECTURE.md) (class contracts) · [DB-SCHEMA.md](DB-SCHEMA.md) (tables) · [ADMIN-UI.md](ADMIN-UI.md) (admin screens) · [PENDING-DECISIONS.md](PENDING-DECISIONS.md) (open questions)

> **Where we are (2026-12-30):** Phases 1 and 2 are done, and so are 3c (rate limiter, storage), 4a (server endpoints) and 4b (`sdk.js` and the browser script). 3a and 3b are written; Verisoul is confirmed with a real sandbox session, **Research Defender is not confirmed yet**. The admin UI (Phase 5) is next. 4c is skipped: its rules are set in the admin UI once 5b is done.

---

## At a glance

| Phase | What it delivers | Tasks | Needs first | Status | Rough size |
|---|---|---|---|---|---|
| **1** | Skeleton: types, wiring, pipeline with fake providers, routes, database | 1 | — | **Done** | — |
| **2** | Core logic that needs no vendor | 2a Checks · 2b Calling a vendor safely · 2c Config, policy and auth | Phase 1 | **Done** | 3 days |
| **3** | Real vendors and real storage | 3a Verisoul adapter · 3b RD adapter · 3c Rate limiter and storage | 2b (for 3a, 3b), 2c (for 3c), sandbox access (for 3a, 3b) | 3c done; 3b to be confirmed with RD | 2–3 days |
| **4** | The new verification flow | 4a Server endpoints · 4b Browser script and loaders · 4c Config and seed | Phase 3 | 4a, 4b done | 2–3 days |
| **5** | Admin UI for all configuration | 5a Foundation and sign-in · 5b Countries and policies · 5c Requesters, API keys, vendor keys · 5d Providers, rate limits, admins | 2c | **Next** | not sized yet |
| **6** | Live on Azure, tested end to end | 6a Azure setup · 6b End-to-end tests · 6c Purge job and runbook | Phases 4 and 5 | | 2 days |
| **7** | Callers switched over | 7 Rollout | Phase 6 | | after staging |

Work that depends on other people (vendor sandboxes, caller teams, Azure) is listed in [Outside the code](#outside-the-code-start-now). **Start it now**: it blocks Phases 3, 6 and 7.

```mermaid
flowchart LR
    P1[Phase 1<br/>Skeleton<br/><b>done</b>] --> P2a[2a Checks]
    P1 --> P2b[2b Calling a<br/>vendor safely]
    P1 --> P2c[2c Config,<br/>policy, auth]
    P2b --> P3a[3a Verisoul]
    P2b --> P3b[3b RD]
    P2c --> P3c[3c Rate limiter,<br/>storage]
    P2a --> P4[Phase 4<br/>New flow]
    P3a --> P4
    P3b --> P4
    P3c --> P4
    P2c --> P5[Phase 5<br/>Admin UI]
    P4 --> P6[Phase 6<br/>Azure + end-to-end]
    P5 --> P6
    P6 --> P7[Phase 7<br/>Rollout]
    O[Outside the code:<br/>sandboxes, callers, Azure] -.-> P3a
    O -.-> P3b
    O -.-> P6
    O -.-> P7
```

---

## Phase 1: Skeleton (done)

**Goal:** the whole request pipeline exists and runs end to end with fake providers, so the other phases only fill in pieces.

What's in place:
- Shared types (`domain/types.ts`), interfaces (`Verifier`, `Check`, `RateLimiter`, `Logger`), errors and their HTTP codes.
- `VerificationService` runs the pipeline; `Orchestrator`, `DecisionEngine` (combining rules), `VerifierRegistry`, `FakeVerifier` are implemented.
- Routes (earlier flow): `POST /v1/verify`, `GET /v1/verifications/:id`, `GET /health`. Phase 4 changes them.
- `container.ts` wiring, startup checks, env validation, mysql2 pool, pino logger, lint rules.
- Database: the migration and seed run against MySQL 8.4 in Docker (`docker compose up -d`, `npm run db:up`, `npm run db:seed`); the app starts against it and `/health` returns 200.

`npm run check` passes; the remaining tests are `it.todo`, waiting for the tasks below.

---

## Phase 2: Core logic

**Goal:** everything that doesn't need a vendor is built and unit-tested.
**Needs first:** Phase 1. The three tasks can be built at the same time.

### 2a: Checks (done)

**Build:**
- `run()` for `ScoreCheck`, `CountryCheck`, `DuplicateCheck`, `VerdictCheck`. Rules: [CLASS-ARCHITECTURE.md §4.3](CLASS-ARCHITECTURE.md) (the "Check" table).
- For the first release, `VerdictCheck` also needs the `requireAllAllowedFlags` option and must fail an `OTHER` verdict ([CLASS-ARCHITECTURE.md §10.4](CLASS-ARCHITECTURE.md#104-domain-layer)).
- Replace the `it.todo` entries with table-driven tests.

**Files:** `src/server/domain/decision/checks/*-check.ts`, `checks/checks.test.ts`, `decision/decision-engine.test.ts`

**Done when:**
- Every rule has a test, including the Detailed Design's examples A–D and today's Verisoul verdict rule.
- Each check's skip conditions are tested, not only pass and fail.
- No check reads the clock, the database or env: checks are pure functions.

This is the most important test suite in the project: a wrong check either blocks real people or lets fraud through.

### 2b: Calling a vendor safely (done)

**Build:**
- `BaseVerifier.verify()`: timeout, retry, mapping the response, never throws.
- `CircuitBreaker`: rolling window, open, half-open.
- `FetchHttpClient`: `fetch` with an abort signal and JSON parsing.

**Files:** `src/server/domain/verifier/base-verifier.ts`, `circuit-breaker.ts`, `src/server/clients/http-client.ts`, and their tests

**Done when:**
- Tests cover: success; a timeout; a 5xx then success on retry; a 4xx with no retry; `mapResponse` throwing; an open breaker giving `SKIPPED / CIRCUIT_OPEN`.
- Breaker tests use `FakeClock` and cover every state change.
- `verify()` can't throw, even when `callApi` throws something that isn't an `Error`.

### 2c: Config, policy and auth (done)

**Build:**
- The remaining `ConfigRepository` queries.
- `PolicyService.resolve()`: the market's row beats the `ZZ` row; checks come from the policy row; 30 s cache.
- `ApiKeyAuthenticator.authenticate()`: SHA-256 lookup, 60 s cache.
- `npm run key:create -- <CODE>`: creates an API key for a requester, prints it once and stores only its hash.

**Files:** `src/server/repositories/config-repository.ts`, `src/server/domain/policy/policy-service.ts`, `src/server/application/api-key-authenticator.ts`; integration tests in `tests/integration/`

**Done when:**
- Policy tests: a market row overrides `ZZ`; with no market row, `ZZ` applies; a market we don't have gets the `ZZ` policies; a deactivated market gives 400; invalid or missing checks drop that provider; cache hit and expiry.
- Auth tests: unknown key, inactive key, expired key, inactive requester, malformed header.
- Every repository method has an integration test against the Docker MySQL.

---

## Phase 3: Real vendors and real storage

**Goal:** a real request reaches the Verisoul and RD sandboxes, and the result is saved.
**Needs first:** 2b (for 3a and 3b), 2c (for 3c), and sandbox credentials ([Outside the code](#outside-the-code-start-now)). The three tasks can be built at the same time.

### 3a: Verisoul adapter · 3b: Research Defender adapter (built, not yet confirmed in the sandboxes)

**Still to do, once `.env` has real sandbox credentials (`VENDOR_*`, one line per vendor and requester):**
- **Verisoul:** a real session with decision `Real` maps correctly (`sandbox-real.json`). Still needed: a real `Fake` response, e.g. through a VPN. `npm run verisoul:test-page` scores a real browser session and saves the response as a sample.
- **RD:** replace the documented sample in `__fixtures__/` with a real response, and fix the mapping if it differs.
- Run both browser loaders on a real page (with 4b).
- Confirm that RD's v3 search returns `country_code`.
- **Before 2027-03-31:** move Verisoul to its v1 API ([decision 10](PENDING-DECISIONS.md#10-which-verisoul-api-decided)).

**Build, for each vendor:**
- `callApi` and `mapResponse`. The browser's token data arrives as `ctx.clientData`.
- `browser-loader.ts`: the vendor's browser code (load the SDK, get a token). See [CLIENT-SDK.md §6.3](CLIENT-SDK.md#63-provider-loaders).
- `types.ts` with the vendor's request and response types; real sandbox responses saved in `__fixtures__/`.
- The vendor's shared settings in `config/env.ts`; each requester's keys through `VendorCredentials`, from Azure Key Vault or `.env` ([DB-SCHEMA.md §3.B](DB-SCHEMA.md#b-configuration)).

**Vendor calls** (details in [RD-VERISOUL-REFERENCE.md](RD-VERISOUL-REFERENCE.md)):
- **Verisoul:** `POST /session/authenticate` with `account.id = "{panelistId}-{projectId}"`.
- **RD:** the official server-to-server search, v3 `search/{privateKey}`, with the browser's `token` header and `pass` value. **Never log the search URL**: it contains the private key.

**Files:** `src/server/domain/providers/verisoul/`, `src/server/domain/providers/research-defender/`

**Done when:**
- Every fixture maps to the expected `NormalizedResult`; a malformed body makes `mapResponse` throw (which becomes `ERROR`).
- No API key appears in `raw.request` or in any log line.
- Confirmed against real data: RD returns `country_code` (needed for geo lock); Verisoul's `decision` values and risk-signal names.

### 3c: Rate limiter and storage (done)

**Build:**
- `MySqlRateLimiter.tryConsume()`.
- `verification_requests` with the caller's input as JSON, and a shorter `provider_results` ([DB-SCHEMA.md §3.D](DB-SCHEMA.md#d-transactional)). Changed in `init.sql` itself.
- `VerificationRepository`: `create()`, `claim()`, `complete()` (one transaction) and `findByPublicId()`.

**Files:** `src/server/repositories/mysql-rate-limiter.ts`, `src/server/repositories/verification-repository.ts`, `db/migrations/`, `tests/integration/`

**Done when:**
- 100 parallel `tryConsume` calls with a limit of 50 give exactly 50 `true`; a new window resets the count.
- `claim()` succeeds exactly once for a PENDING, unexpired id, even with parallel calls; expired and used ids are refused.
- `complete()` writes the decision, every provider result and the raw responses, or nothing.
- A saved verification can be read back, only by the requester that created it.

---

## Phase 4: The new verification flow

**Goal:** a caller's server creates a verification, the page runs our script, the script calls `/v1/verify`, and the caller's server reads the decision.
**Needs first:** Phase 3. Design: [CLIENT-SDK.md](CLIENT-SDK.md); class changes: [CLASS-ARCHITECTURE.md §10](CLASS-ARCHITECTURE.md#10-planned-changes-for-the-new-verification-flow). Tasks 4a and 4b can be built at the same time; 4c is small and goes with either.

### 4a: Server endpoints (done)

**Build:**
- `POST /v1/verifications` (API key): validate, save as PENDING, return `verificationId`, `expiresAt`, `sdkUrl` → `VerificationService.create()`.
- `POST /v1/verify` (and `OPTIONS`): claim the id once, read the visitor's IP from `X-Azure-ClientIP`, run the pipeline, save → `VerificationService.complete()`.
- `GET /v1/verifications/:id`: `status`, `completedAt` and `EXPIRED` are done (3c).
- Request schemas: `CallerInput` and `VerifyRequest`. Required fields depend on the requester's flow; a missing one is a 400, so callers notice it while testing:
  - **Survey:** `market`, `projectId`, `panelistId`, `uniqueId`. A missing `dfpScore` is logged as a warning, because RD's score check is then skipped.
  - **Registration:** `market`, `uniqueId`. The Verisoul adapter then uses `uniqueId` as the account id.

**Files:** `src/app/api/v1/verifications/route.ts`, `src/app/api/v1/verify/route.ts`, `application/verification-service.ts`, `application/http.ts`, `application/schemas.ts`, `domain/types.ts`

**Done when:**
- A verification id works once: a second `/v1/verify` gets 409; an expired or unknown id gets 404, without any vendor call.
- The browser never receives the decision; `GET /v1/verifications/:id` returns it only to the requester that created it.

### 4b: `sdk.js` and the browser script (done)

**Build:**
- `GET /v1/sdk.js`: the script built from policy, cached per requester and market, with `ETag` and `Cache-Control: public, max-age=60` → `SdkScriptService` ([CLASS-ARCHITECTURE.md §10.2](CLASS-ARCHITECTURE.md#102-application-layer)).
- The browser runtime: `UserVerifier.run({ verificationId, onDone })`; runs the provider loaders in parallel with time limits; posts the tokens to `/v1/verify`; calls `onDone` exactly once.
- A local test page that acts as a caller: create → page → `onDone` → read the result.

**Files:** `src/app/api/v1/sdk/route.ts` (+ rewrite in `next.config.ts`), `application/sdk-script-service.ts`, `src/server/sdk/` (runtime source), the test page `scripts/sdk-test-page.mjs`

**Done when:**
- `sdk.js` contains only the providers the policy enables, no secrets, and is valid JavaScript even for an unknown requester or market.
- `onDone` fires exactly once on success, when a vendor SDK is blocked, when `/v1/verify` fails, and on timeout (checked on the test page).

### 4c: Config and seed (skipped)

**Decided 2026-12-30:** not done in the seed file. An admin sets these rules in the admin UI once 5b is done, and **before rollout (Phase 7)**.

**What to set:**
- The rules for the first release ([DB-SCHEMA.md §8](DB-SCHEMA.md)): no RD country check, no registration requesters.

**Done when:** the rules in the admin UI match [CLIENT-SDK.md §9](CLIENT-SDK.md#9-rules-for-the-first-release).

---

## Phase 5: Admin UI

**Goal:** an admin can view and change all configuration, for every requester, in a web UI, with no SQL and no deploy.
**Needs first:** 2c (it reads the same tables). Phase 6 puts it live together with the service.
**Screens, fields and rules:** [ADMIN-UI.md](ADMIN-UI.md). The tasks below say what to build and when it is done. **5a comes first**, then 5b, because a new requester (5c) needs the standard policies. 5d can be built any time after 5a.

Until a screen exists, its configuration is whatever `db/seed.sql` puts in the tables. The verification code reads the same tables and doesn't change.

### 5a: Foundation and sign-in

**Build:**
- Sign-in, sign-out and the session cookie ([ADMIN-UI.md §8](ADMIN-UI.md#8-how-it-is-built)). Only active users with role `ADMIN` can sign in; their row is checked on every request.
- `npm run admin:create -- <email>`: creates the first admin, or resets a forgotten password.
- Layout, menu, and the shared parts: table, form with errors per field, confirmation dialog, "saved, active within …" message.
- The pattern for every change: action → admin service → admin repository, with the session check, validation and audit columns each in one place.

**Files:** `src/app/admin/`, `src/server/application/admin/`, `src/server/repositories/admin-*.ts` (`ConfigRepository` stays read-only), `scripts/create-admin.mjs`

**Done when:**
- No page or action under `/admin` works without signing in, except the sign-in page. Each action is tested without a session.
- Deactivating a user or changing their password ends their sessions.
- A failed sign-in gives the same answer for an unknown email and a wrong password, and repeated failures are slowed down. No password or hash is ever logged or returned.
- A form posted from another site is refused.
- `/v1` and `/health` behave exactly as before.

### 5b: Countries and policies

**Build:**
- Countries: list, add from the ISO list, rename, deactivate ([§7](ADMIN-UI.md#7-countries-providers-admins)).
- The policy grid, the policy editor with a form per check type, country policies, "back to default", and "same rule elsewhere" ([§6](ADMIN-UI.md#6-policies-tab)).
- Each adapter declares which checks it can answer, and the standard checks per provider and flow move into code, for new requesters.

**Done when:**
- The grid shows exactly what `PolicyService.resolve()` returns (tested against it).
- Invalid checks can't be saved, and an ENFORCE or SHADOW policy needs at least one. At run time an invalid check would switch the provider off.
- Every save adds 1 to `version`; a save based on an older version is refused and overwrites nothing.
- Changes that involve ENFORCE show before and after first. The UI warns when nothing is left in ENFORCE.
- `ZZ` can't be deactivated, and its policies can't be removed.

### 5c: Requesters, API keys and vendor keys

**Build:**
- Requesters: list with "what's missing", add, edit, deactivate ([§3](ADMIN-UI.md#3-requesters)).
- API keys: create, regenerate with an overlap, revoke ([§4](ADMIN-UI.md#4-api-keys-tab)). Key generation moves into one shared function, also used by `npm run key:create`.
- Vendor keys: state and replace, written to Key Vault ([§5](ADMIN-UI.md#5-vendor-keys-tab)). `SecretStore` stays read-only; writing gets its own interface.

**Done when:**
- A requester added in the UI can make a successful request with no SQL.
- The full API key is shown **once**. Only its hash and prefix are stored, and it appears in no log and no later response.
- After regenerating, both keys work during the overlap; afterwards only the new one does.
- No secret vendor value ever reaches the browser again after saving (tested on the page's HTML), or a log.
- Tested with a fake vault. The real one is confirmed in 6a.

### 5d: Providers, rate limits and admins

**Build:**
- Providers: edit settings and rate limits, add one whose adapter exists, turn one off everywhere ([§7](ADMIN-UI.md#7-countries-providers-admins)).
- Admins: list, add, deactivate, change your own password.

**Done when:**
- An active provider without an adapter can't be saved. It would stop the app from starting at the next restart.
- A timeout and retry count that together don't fit in the browser script's 15 s can't be saved.
- The last active admin can't be deactivated.

---

## Phase 6: Live on Azure, tested end to end

**Goal:** the service runs on staging in Azure, is tested through the full flow, and is safe to point a caller at.
**Needs first:** Phases 4 and 5, and the Azure items in [Outside the code](#outside-the-code-start-now). The three tasks can be built at the same time.

### 6a: Azure setup

**Build** ([CLIENT-SDK.md §7](CLIENT-SDK.md#7-hosting-azure-front-door--azure-app-service)):
- **App Service:** deploy the standalone build; at least 2 instances; Always On; health check on `/health`; ARR affinity off; **accept traffic only from our Front Door** (service tag + `X-Azure-FDID` check).
- **Front Door:** `/v1/sdk.js` cached on `requester` + `market` only; everything else not cached, `/admin` included; `/admin` reachable only from the office or VPN addresses, if we have fixed ones; WAF rate limits on `/v1/verify` and `/v1/sdk.js`; optional IP allow-list for the server-to-server endpoints.
- **Key Vault** for staging and production: a managed identity on the App Service with the role *Key Vault Secrets Officer* (the admin UI writes vendor keys), `KEY_VAULT_URL` in the app settings, and one secret per vendor and requester ([DB-SCHEMA.md §3.B](DB-SCHEMA.md#b-configuration)).
- **MySQL** for staging and production (e.g. Azure Database for MySQL).

**Done when:** `/health` is green on staging, vendor keys are read from Key Vault there and can be replaced in the admin UI, and requests that don't come through our Front Door are refused.

### 6b: End-to-end tests

**Build:**
- Tests through the full flow (create → script → verify → read) against the vendor sandboxes: RD's survey rules (ENFORCE) and Verisoul's verdict rule (SHADOW).
- Fail-open tests: provider timeout, provider error, rate limit reached, missing token, open circuit. Each must give VALID and be saved with its reason.
- A log review: no tokens, API keys or raw IPs in any log line.

**Files:** `tests/integration/`

**Done when:** every verification on staging has a `verification_requests` row and one `provider_results` row per provider, and all the tests above pass.

### 6c: Purge job and runbook

**Build:**
- Purge job: raw responses after 90 days; abandoned PENDING rows.
- Runbook: switch a market and regenerate a key (both in the admin UI), read the logs, what to do when a vendor is down.

**Files:** `ops/` (new), `docs/RUNBOOK.md` (new)

**Done when:** the purge job has run on staging, and someone who didn't write the runbook can switch a market's provider with it.

---

## Phase 7: Rollout

**Goal:** callers use the service, and the old in-browser vendor code is gone.
**Needs first:** Phase 6, and the caller items in [Outside the code](#outside-the-code-start-now).

Steps:
1. TPS and MDFL integrate the flow ([CLIENT-SDK.md §10](CLIENT-SDK.md#10-integration-checklist-for-a-calling-app)) and **log our decision without acting on it**.
2. Compare our decisions with today's for a few days. Investigate every difference.
3. Callers act on our decision, one requester and market at a time.
4. Remove the old vendor code from the callers.
5. **Rotate the Research Defender keys** once no browser code uses them (they were exposed in browser JavaScript).

A provider added later always starts in **SHADOW** and moves to ENFORCE only after its results have been compared.

---

## Outside the code (start now)

These depend on other people and block later phases, so start them first. The open questions themselves are tracked in [PENDING-DECISIONS.md](PENDING-DECISIONS.md).

| Item | Who | Needed by |
|---|---|---|
| Can TPS and MDFL send `projectId`, `panelistId`, `uniqueId` and `dfpScore` from their server before the page is shown? Which ids would other callers have? | TPS / MDFL teams | 4a |
| Sandbox credentials for Verisoul and RD; save real responses as fixtures | Vendors | 3a, 3b |
| RD: does the v3 search return `country_code`? | RD | Finishing 3b |
| Verisoul: billing basis | Verisoul | Phase 7 |
| Fixed office or VPN addresses, to restrict `/admin`? | Azure / ops | 6a |
| App Service plan, Front Door tier (Premium for WAF bot rules), MySQL | Azure / ops | 6a |
| Callers' server outbound IPs | TPS / MDFL teams | 6a |
| Agree the integration: one server call before the page, fail-open on anything but `COMPLETED` (decisions 2 and 6) | TPS / MDFL teams | Phase 7 |
| Old reporting tables: keep them filled, or move reports (decision 8) | Report owners | Phase 7 |
