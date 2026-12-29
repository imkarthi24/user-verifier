# VerificationService: Work Plan

What has been built, what is left, and in what order.

## How to read this plan

- The work is split into **7 phases**, done in order, except that Phase 7 can run alongside Phases 3–6.
- Each phase has one or more **tasks**, labelled with the phase number and a letter: **2a, 2b, 2c**, and so on.
- **Tasks in the same phase can be built at the same time** by different people. They touch different files. (Exception: 7a comes before the rest of Phase 7.)
- **The same labels are used in the code.** Every unfinished method throws `NotImplementedError('<what>', '<task>')`, for example `NotImplementedError('CircuitBreaker.canCall', '2b')`. To list everything still open:
  ```bash
  grep -rn "NotImplementedError(" src --include=*.ts | grep -v errors.ts
  ```
- Each task says **what to build**, **which files**, and **when it is done**.

Related: [README.md](README.md) (how the service works) · [CLIENT-SDK.md](CLIENT-SDK.md) (the verification flow) · [CLASS-ARCHITECTURE.md](CLASS-ARCHITECTURE.md) (class contracts) · [DB-SCHEMA.md](DB-SCHEMA.md) (tables) · [PENDING-DECISIONS.md](PENDING-DECISIONS.md) (open questions)

> **Where we are (2026-12-30):** Phases 1 and 2 are done, and so is 3c: verifications are rate limited and saved. 3a and 3b are written; Verisoul is confirmed with a real sandbox session, **Research Defender is not confirmed yet**. Phase 4 is next.

---

## At a glance

| Phase | What it delivers | Tasks | Needs first | Status | Rough size |
|---|---|---|---|---|---|
| **1** | Skeleton: types, wiring, pipeline with fake providers, routes, database | 1 | — | **Done** | — |
| **2** | Core logic that needs no vendor | 2a Checks · 2b Calling a vendor safely · 2c Config, policy and auth | Phase 1 | **Done** | 3 days |
| **3** | Real vendors and real storage | 3a Verisoul adapter · 3b RD adapter · 3c Rate limiter and storage | 2b (for 3a, 3b), 2c (for 3c), sandbox access (for 3a, 3b) | **Next** | 2–3 days |
| **4** | The new verification flow | 4a Server endpoints · 4b Browser script and loaders · 4c Config and seed | Phase 3 | Designed | 2–3 days |
| **5** | Live on Azure, tested end to end | 5a Azure setup · 5b End-to-end tests · 5c Ops scripts and runbook | Phase 4 | | 2 days |
| **6** | Callers switched over | 6 Rollout | Phase 5 | | after staging |
| **7** | Admin UI for all configuration | 7a Foundation · 7b Requesters and API keys · 7c Providers, rate limits · 7d Countries, policies, checks | 2c; 5a to go live | | not sized yet |

Work that depends on other people (vendor sandboxes, caller teams, Azure) is listed in [Outside the code](#outside-the-code-start-now). **Start it now**: it blocks Phases 3, 5 and 6.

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
    P4 --> P5[Phase 5<br/>Azure + end-to-end]
    P5 --> P6[Phase 6<br/>Rollout]
    P2c --> P7[Phase 7<br/>Admin UI]
    P5 -. to go live .-> P7
    O[Outside the code:<br/>sandboxes, callers, Azure] -.-> P3a
    O -.-> P3b
    O -.-> P5
    O -.-> P6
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
- `MySqlRateLimiter.tryConsume()` and `isOver()`.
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

### 4a: Server endpoints

**Build:**
- `POST /v1/verifications` (API key): validate, save as PENDING, return `verificationId`, `expiresAt`, `sdkUrl` → `VerificationService.create()`.
- `POST /v1/verify` (and `OPTIONS`): claim the id once, check the page's origin, read the visitor's IP from `X-Azure-ClientIP`, run the pipeline, save → `VerificationService.complete()`.
- `GET /v1/verifications/:id`: `status`, `completedAt` and `EXPIRED` are done (3c).
- `GET /v1/sdk.js`: the script built from policy, cached per requester and market, with `ETag` and `Cache-Control: public, max-age=60` → `SdkScriptService`.
- Request schemas: split today's body into `VerificationInput` and `VerifyRequest`. Required fields depend on the requester's flow; a missing one is a 400, so callers notice it while testing:
  - **Survey:** `market`, `projectId`, `panelistId`, `uniqueId`. A missing `dfpScore` is logged as a warning, because RD's score check is then skipped.
  - **Registration:** `market`, `uniqueId`. The Verisoul adapter then uses `uniqueId` as the account id.

**Files:** `src/app/api/v1/verifications/route.ts`, `src/app/api/v1/verify/route.ts`, `src/app/api/v1/sdk/route.ts` (+ rewrite in `next.config.ts`), `application/verification-service.ts`, `application/sdk-script-service.ts`, `application/schemas.ts`, `domain/types.ts`

**Done when:**
- A verification id works once: a second `/v1/verify` gets 409; an expired or unknown id gets 404, without any vendor call.
- A wrong `Origin` on `/v1/verify` gets 403.
- The browser never receives the decision; `GET /v1/verifications/:id` returns it only to the requester that created it.
- `sdk.js` contains only the providers the policy enables, no secrets, and is valid JavaScript even for an unknown requester or market.

### 4b: Browser script and loaders

**Build:**
- The browser runtime: `UserVerifier.run({ verificationId, onDone })`; runs the provider loaders in parallel with time limits; posts the tokens to `/v1/verify`; calls `onDone` exactly once.
- A local test page that acts as a caller: create → page → `onDone` → read the result.

**Files:** `src/server/sdk/` (runtime source), a test page (e.g. `tests/manual/`)

**Done when:**
- `onDone` fires exactly once on success, when a vendor SDK is blocked, when `/v1/verify` fails, and on timeout (checked on the test page).

### 4c: Config and seed

**Build:**
- Env variables `PUBLIC_BASE_URL` and `VERIFICATION_TTL_SECONDS`.
- Seed changes for the first release ([DB-SCHEMA.md §8](DB-SCHEMA.md)): no RD country check, no registration requesters.

**Files:** `config/env.ts`, `.env.example`, `db/seed.sql`

**Done when:** the app starts with the new variables, and the seeded rules match [CLIENT-SDK.md §9](CLIENT-SDK.md#9-rules-for-the-first-release).

---

## Phase 5: Live on Azure, tested end to end

**Goal:** the service runs on staging in Azure, is tested through the full flow, and is safe to point a caller at.
**Needs first:** Phase 4, and the Azure items in [Outside the code](#outside-the-code-start-now). The three tasks can be built at the same time.

### 5a: Azure setup

**Build** ([CLIENT-SDK.md §7](CLIENT-SDK.md#7-hosting-azure-front-door--azure-app-service)):
- **App Service:** deploy the standalone build; at least 2 instances; Always On; health check on `/health`; ARR affinity off; **accept traffic only from our Front Door** (service tag + `X-Azure-FDID` check).
- **Front Door:** `/v1/sdk.js` cached on `requester` + `market` only; everything else not cached; WAF rate limits on `/v1/verify` and `/v1/sdk.js`; optional IP allow-list for the server-to-server endpoints.
- **Key Vault** for staging and production: a managed identity on the App Service with the role *Key Vault Secrets User*, `KEY_VAULT_URL` in the app settings, and one secret per vendor and requester ([DB-SCHEMA.md §3.B](DB-SCHEMA.md#b-configuration)).
- **MySQL** for staging and production (e.g. Azure Database for MySQL).

**Done when:** `/health` is green on staging, vendor keys are read from Key Vault there, and requests that don't come through our Front Door are refused.

### 5b: End-to-end tests

**Build:**
- Tests through the full flow (create → script → verify → read) against the vendor sandboxes: RD's survey rules (ENFORCE) and Verisoul's verdict rule (SHADOW).
- Fail-open tests: provider timeout, provider error, rate limit reached, missing token, open circuit. Each must give VALID and be saved with its reason.
- A log review: no tokens, API keys or raw IPs in any log line.

**Files:** `tests/integration/`

**Done when:** every verification on staging has a `verification_requests` row and one `provider_results` row per provider, and all the tests above pass.

### 5c: Ops scripts and runbook

**Build:**
- SQL scripts: switch a market's ENFORCE provider; change a rate limit. (Adding an API key: `npm run key:create`, done in 2c.)
- Purge job: raw responses after 90 days; abandoned PENDING rows.
- Runbook: switch a market, add or rotate a key, read the logs, what to do when a vendor is down.

**Files:** `ops/` (new), `docs/RUNBOOK.md` (new)

**Done when:** a market switches providers by running one script, with no deploy, within 30 s.

---

## Phase 6: Rollout

**Goal:** callers use the service, and the old in-browser vendor code is gone.
**Needs first:** Phase 5, and the caller items in [Outside the code](#outside-the-code-start-now).

Steps:
1. TPS and MDFL integrate the flow ([CLIENT-SDK.md §10](CLIENT-SDK.md#10-integration-checklist-for-a-calling-app)) and **log our decision without acting on it**.
2. Compare our decisions with today's for a few days. Investigate every difference.
3. Callers act on our decision, one requester and market at a time.
4. Remove the old vendor code from the callers.
5. **Rotate the Research Defender keys** once no browser code uses them (they were exposed in browser JavaScript).

A provider added later always starts in **SHADOW** and moves to ENFORCE only after its results have been compared.

---

## Phase 7: Admin UI

**Goal:** an admin can view and change all configuration, for every requester, in a web UI, with no SQL and no deploy.
**Needs first:** 2c (it reads the same tables), and 5a to go live. Access was settled in [decision 9](PENDING-DECISIONS.md#9-admin-ui-who-uses-it-and-how-they-sign-in-decided). It doesn't block the rollout and can be built alongside Phases 3–6. **7a comes first**; 7b, 7c and 7d can then be built at the same time.

**Until then, configuration is fixed:** it is whatever `db/seed.sql` puts in the config tables, changed only by script (5c). The service already reads those tables, so the UI adds screens on top and the verification code doesn't change.

**Rules for every screen:**
- **Deactivate, never delete.** Old verifications point at these rows. A policy is switched off with mode `OFF`.
- **Codes are fixed once created** (`requesters.code`, `providers.code`, `countries.iso_code`): callers, adapters and logs use them.
- **The server validates every change**, with the same zod schemas the service uses. The UI's own validation is only for convenience.
- **Every change sets `updated_by`** (and `created_by` on new rows). There is no history of earlier values (decision 9).
- **Changes are not instant:** up to 30 s for configuration and 60 s for API keys, because of the caches. The UI says so after saving.

### 7a: Foundation

**Build:**
- Sign-in with email and password against the `users` table. Passwords are stored only as a slow, salted hash (scrypt from `node:crypto`; plain SHA-256 is fine for random API keys, not for passwords).
- Sessions: a signed, `HttpOnly`, `Secure`, `SameSite` cookie that expires. Needs a new `SESSION_SECRET` env variable. The user's row is checked on every request.
- Only active users with role `ADMIN` can sign in. `EDITOR` and `VIEWER` stay in the schema, unused for now.
- A script that creates the first admin and resets a forgotten password (there is no "forgot password" email).
- Admin layout and navigation; shared table, form and confirmation components.
- The pattern for admin writes: route → admin service → admin repository. Access check, validation and audit columns are handled in one place.
- A screen to add and deactivate admins, and to change a password.

**Files:** `src/app/admin/`, `src/app/api/admin/`, `src/server/application/admin/`, `src/server/repositories/` (new write repositories; `ConfigRepository` stays read-only)

**Done when:**
- Nothing under `/admin` or `/api/admin` works without signing in, except the sign-in page and its endpoint. **The server** checks this on every request; hiding things in the UI is not enough.
- Deactivating a user or changing their password ends their sessions. The last active admin can't be deactivated.
- A failed sign-in gives the same answer for an unknown email and a wrong password. No password or hash is ever logged or returned.
- Requests from other sites can't make changes (CSRF protection), and repeated failed sign-ins are slowed down.
- Front Door never caches `/admin` or `/api/admin`.

### 7b: Requesters and API keys

**Build:**
- List, add, edit and deactivate requesters: code, name, description, flow, allowed origins.
- **Adding a requester** also creates its first API key and its default (`ZZ`) policies. A provider with no policy row is OFF, so without them nothing would be verified.
- **API keys:** list (prefix, created, expires, last used), create, revoke, and **cycle**. Cycling creates a new key and sets the old one to expire after a chosen overlap (e.g. 7 days), so the caller can switch without downtime. For a leaked key, the overlap can be zero.
- Keys are generated the same way as in `scripts/create-api-key.mjs`.
- **Vendor keys:** set or replace a requester's Verisoul and RD keys. They are saved to Key Vault, not our database, and secret values are never shown again. The app's identity then needs write access to the vault (*Key Vault Secrets Officer*). Until then, use `az keyvault secret set`.

**Done when:**
- The full key is shown **once**, right after it is created. Only its hash and prefix are stored, and it appears in no log and no later response.
- After cycling, both keys work during the overlap; afterwards only the new one does.
- A requester added in the UI can make a successful request with no SQL.

### 7c: Providers and rate limits

**Build:**
- List, add, edit and deactivate providers: name, timeout, retries.
- Rate limits per provider: several are allowed (e.g. per minute and per day); no limit is also valid.

**A new vendor still needs code first:** its adapter, its browser loader and its env variables. The UI therefore offers only providers whose adapter is registered (`VerifierRegistry.codes()`) and that have no row yet. Vendor secrets stay in env variables and are never shown in the UI.

**Done when:**
- An active provider without an adapter can't be saved. It would stop the app from starting at the next restart.

### 7d: Countries and policies

**Build:**
- List, add, edit and deactivate countries. A new country uses the `ZZ` policies until it gets its own.
- Policy grid for each requester: countries × providers, showing the mode, the checks, and whether a value is the country's own or comes from `ZZ`.
- Edit a policy's mode and checks: add, remove and reorder checks, with a form for each check type's params (no raw JSON).
- Add a country's own policy. It starts as a copy of the requester's `ZZ` policy, checks included. A requester's first policies start from the standard checks for that provider and flow.
- Show which other policies of the same provider have the same checks, and offer to apply a change to them too. There are no shared defaults, so a rule change is otherwise easy to miss somewhere.
- A confirmation showing before and after for any change that involves ENFORCE.

**Done when:**
- The grid shows exactly what `PolicyService.resolve()` returns (tested against it).
- Every save adds 1 to `version`. If someone else changed the policy meanwhile, the save is refused and nothing is overwritten.
- Invalid checks can't be saved. At run time they would switch the provider off. An ENFORCE or SHADOW policy needs at least one check.
- `ZZ` can't be deactivated.
- The UI warns when a requester and country end up with no ENFORCE provider: every request would be VALID.
- A provider's first policy starts in SHADOW, or needs an extra confirmation.

---

## Outside the code (start now)

These depend on other people and block later phases, so start them first. The open questions themselves are tracked in [PENDING-DECISIONS.md](PENDING-DECISIONS.md).

| Item | Who | Needed by |
|---|---|---|
| Can TPS and MDFL send `projectId`, `panelistId`, `uniqueId` and `dfpScore` from their server before the page is shown? Which ids would other callers have? | TPS / MDFL teams | 4a |
| Sandbox credentials for Verisoul and RD; save real responses as fixtures | Vendors | 3a, 3b |
| RD: does the v3 search return `country_code`? | RD | Finishing 3b |
| Verisoul: billing basis | Verisoul | Phase 6 |
| App Service plan, Front Door tier (Premium for WAF bot rules), MySQL | Azure / ops | 5a |
| Callers' page origins and server outbound IPs | TPS / MDFL teams | 5a |
| Agree the integration: one server call before the page, fail-open on anything but `COMPLETED` (decisions 2 and 6) | TPS / MDFL teams | Phase 6 |
| Old reporting tables: keep them filled, or move reports (decision 8) | Report owners | Phase 6 |
