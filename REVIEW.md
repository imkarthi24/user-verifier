# Code review, 2026-12-30

Reviewed: everything under `src/`, `db/`, `scripts/`, `tests/`, the config files, and the docs against the code, at commit `9a75ca5`. No code was changed.
"Tried" means it was reproduced on the production build (`.next/standalone`) against the local MySQL, with a stand-in for Verisoul.

There is no `CLAUDE.md` (only `AGENTS.md`), no payments and no background jobs in this project, so those parts of the brief don't apply.

> **Status:** everything in A, B and C is done on the branch `review-fixes`. D and E are still open. File links below point to where things were at `9a75ca5`; some have since moved or gone.

## Baseline

| Check | Result |
|---|---|
| Typecheck, lint | Clean |
| Unit tests | 291 passed |
| Database tests | 26 passed |
| Production build | Passes |
| `npm audit` | 1 moderate, `minimatch`, used only by the lint tools; not in the running service |
| Vendor keys in git history | None of the RD private keys or the Verisoul API key |

---

## A. Confirmed problems

### A1. After a failed start, the app stays up and answers 500 until someone restarts it (critical)
- **Where:** [src/instrumentation.ts:6](src/instrumentation.ts#L6), [src/server/startup.ts:9](src/server/startup.ts#L9)
- **Problem:** the comments and docs say a failing startup check stops the app. It doesn't. Next.js logs the error and keeps the process running, broken for good.
- **Evidence (tried):** started with the database unreachable: `/health` gave 500 and the process kept running. After the database came back, every request, including `/health`, still gave 500. A short database outage during a restart or deploy therefore takes an instance down until it is restarted. By the same path, so should an active provider without an adapter and any bad env value.
- **Effect:** callers let every visitor through unchecked.
- **Fix:** catch the error in `register()`, log it, and `process.exit(1)`, so App Service restarts the instance until it works.
- **Risk:** low. **Confidence:** high.

### A2. The build copies `.env`, with the vendor keys, into the deployable folder (high)
- **Where:** [package.json:11](package.json#L11), [next.config.ts:6](next.config.ts#L6)
- **Problem:** with `output: 'standalone'`, `next build` puts a copy of `.env` in `.next/standalone`.
- **Evidence:** the file is there and identical to `.env`, vendor private keys included. Next.js documents this and says to delete it.
- **Effect:** a deployment built on a developer's machine ships the secrets, and its server reads them.
- **Fix:** delete the copy as the last step of `npm run build`.
- **Risk:** low; settings must come from real environment variables, as planned. **Confidence:** high.

### A3. Every endpoint is also reachable under `/api/...`, outside the planned Front Door rules (high once deployed)
- **Where:** [next.config.ts:12](next.config.ts#L12)
- **Problem:** the routes live in `src/app/api/v1` and are rewritten to `/v1`. The original address keeps working.
- **Evidence (tried):** `POST /api/v1/verifications` gave 201 and `POST /api/v1/verify` gave 200. The rate limit and IP rules in CLIENT-SDK §7.1 are written for `/v1/...` only.
- **Fix:** move the folders to `src/app/v1/...` and `src/app/health`, and delete the rewrites. Fewer moving parts, and one address per endpoint. The public URLs stay the same.
- **Risk:** low. **Confidence:** high that both addresses work. The bypass itself depends on how Front Door is set up, which isn't done yet.

### A4. When the database hangs, `/health` and `sdk.js` never answer (high)
- **Where:** [src/app/api/health/route.ts:10](src/app/api/health/route.ts#L10), [src/server/application/sdk-script-service.ts:48](src/server/application/sdk-script-service.ts#L48), [src/server/db/pool.ts:15](src/server/db/pool.ts#L15)
- **Problem:** no query has a time limit. A refused connection fails fast; a stalled one waits.
- **Evidence (tried):** with connections stalled, `/health` had not answered after 22 s and `sdk.js` after 20 s. `POST /v1/verifications` failed after 10 s.
- **Effect:** the platform learns nothing useful from the health check, and pages wait for their own 30 s timer.
- **Fix:** give `/health` 2 s, then 503. Give the `sdk.js` build 3 s, then use the last good script, or one without providers (it already has both paths). Add to the integration checklist that a caller must set its own timeout on our two server calls; it isn't mentioned today.
- **Risk:** low. **Confidence:** high.

### A5. `/health` hides why the database is unreachable (low)
- **Where:** [src/app/api/health/route.ts:12](src/app/api/health/route.ts#L12)
- **Problem:** the error is swallowed; a 503 leaves nothing in the log.
- **Fix:** log it, together with A4. **Risk:** none. **Confidence:** high.

### A6. `npm start` doesn't match the build (medium)
- **Where:** [package.json:12](package.json#L12), [README.md](README.md)
- **Evidence (tried):** `next start` prints that it *does not work* with `output: standalone`. It happened to answer in our tests, but it isn't what will run on Azure.
- **Fix:** `node --env-file-if-exists=.env .next/standalone/server.js`. **Risk:** low. **Confidence:** high.

### A7. `providers.on_error = 'INVALID'` is a trap (medium; needs a schema change)
- **Where:** [db/migrations/20261222000000_init.sql:91](db/migrations/20261222000000_init.sql#L91), [src/server/domain/decision/decision-engine.ts:35](src/server/domain/decision/decision-engine.ts#L35)
- **Problem:** the value applies to every result that isn't `OK`, so also to a missing token and a full rate limit. Setting it on an `ENFORCE` provider would reject every visitor with an ad blocker. Our docs already say never to use it, and every row has `VALID`.
- **Fix:** remove the column and the field, and make "let through" fixed in the engine.
- **Risk:** low; touches `init.sql`, the repository, types and the engine. **Confidence:** high.

---

## B. Code and config to remove

Each was searched for in code, scripts, tests, config, SQL and docs, and checked against the admin UI plan.

| # | What | Where | Notes |
|---|---|---|---|
| B1 | `NotImplementedError`, its check and the 501 answer | [errors.ts:62](src/server/shared/errors.ts#L62), [http.ts:36](src/server/application/http.ts#L36) | For the skeleton. Nothing throws it now |
| B2 | `VerifyContext.publicId`, `ip`, `userAgent` | [types.ts:96](src/server/domain/types.ts#L96), [verification-service.ts:91](src/server/application/verification-service.ts#L91) | No adapter reads them. The visitor's IP needn't be handed around. It is still saved |
| B3 | `PolicyRow.countryId`, the `id` from `findCountry`, `TtlCache.clear()`, `Logger.debug` | [config-repository.ts:16](src/server/repositories/config-repository.ts#L16), [ttl-cache.ts:45](src/server/shared/ttl-cache.ts#L45), [logger.ts:7](src/server/logging/logger.ts#L7) | Never read or called |
| B4 | `clientRetryCount` in `POST /v1/verify` | [schemas.ts:45](src/server/application/schemas.ts#L45) | **Public API.** Our script never sends it, so 0 is always stored |
| B5 | `provider_rate_limits.on_limit_action` | [init.sql:108](db/migrations/20261222000000_init.sql#L108) | **Schema.** One possible value, never read |

**Outdated docs and comments**

| # | What | Where |
|---|---|---|
| B6 | Instructions about `it.todo` tests and `NotImplementedError`, neither of which is in use | WORK-PLAN lines 10, 71 and 85, docs/README line 214, CLASS-ARCHITECTURE §4 and §8 |
| B7 | "`db/seed.sql` still has … Verisoul SCORE": it has the verdict rule | docs/README line 121 |
| B8 | "client config" in the folder list | README line 46 |
| B9 | §8 "Build order" and most of §10 "Planned changes": a history of finished work, repeating WORK-PLAN | CLASS-ARCHITECTURE |
| B10 | Broken comment (steps 1, 2, 4; unfinished sentence) | [startup.ts:4](src/server/startup.ts#L4) |

---

## C. Missing tests

| # | What isn't tested | Why it matters |
|---|---|---|
| C1 | Startup: a failing check, a provider without an adapter | A1 went unnoticed because of this |
| C2 | `GET /v1/verifications/:id` at HTTP level: 401, 404, another requester's id | The only endpoint that returns decisions. The database query is tested; the route isn't |
| C3 | `/health`: 200 and 503 | The platform acts on it |
| C4 | An automated run through the real app (create → verify → read) | Done by hand so far. Planned as 6b; a small version against local MySQL would fit now |

---

## D. Suspicions, not confirmed

| # | Suspicion | How to find out | Confidence |
|---|---|---|---|
| D1 | One provider's bad token stops all checks. A value over 4096 characters, or one that isn't text, gets the whole request refused with 400 (tried), so the other provider's good token is lost and the visitor passes. RD's `pass` value has never been seen for real | Look at a real RD token. If it can happen, drop the bad value instead of refusing the request | Medium |
| D2 | One clean Verisoul session can be used again for other visitors. We accepted the same session for two verifications (tried with a stand-in). Whether Verisoul flags it is unknown. CLIENT-SDK §5 claims replay is prevented; that is only true for our own ids | Score one sandbox session twice under different accounts | Medium |
| D3 | On a fresh instance with Key Vault down, reading the keys one provider after another can use up most of the script's 15 s | Read them at the same time; measure in Phase 6 | Low |
| D4 | A caller that sends `UK` instead of `GB` as the expected country would fail country checks | Ask TPS and MDFL which codes they send | Low |

---

## E. Known and accepted; please keep in mind

- **A visitor can skip the checks.** Blocking our script or sending no tokens gives `NO_TOKEN` and `VALID`, also for `ENFORCE` providers. That is the agreed fail-open rule and matches today. Count `NO_TOKEN` after launch.
- **4c is skipped.** Until the rules are set in the admin UI, RD's country check still runs when a caller sends `geoLock`, and the two registration requesters have Verisoul in `ENFORCE`.
- **Personal data is kept without a limit** (IP, browser, raw vendor responses) until the purge job in 6c exists.

---

## F. Solid; leave alone

- **Keys and access:** API keys stored only as hashes, one answer for every rejected key; a requester can only read its own results; the decision never reaches the browser.
- **One use per verification:** a single atomic update, tested with 20 parallel attempts.
- **Saving:** decision, provider results and raw responses in one transaction, tested with a failure halfway.
- **Rate limiter:** atomic, tested with 100 parallel calls.
- **SQL:** placeholders everywhere, no loops of queries on reads, and indexes that match the queries.
- **Vendor calls:** timeout, retry and circuit breaker in one place; secrets kept out of errors, logs and saved data, with tests.
- **Checks and decision engine:** pure and well tested.
- **`VendorCredentials` and `SdkScriptService`** look alike (both keep the last good value) but have different rules for failures. Merging them would make both harder to follow.
- **Small interfaces** (`Clock`, `RateLimiter`, `SecretStore`, `HttpClient`): each has a fake in the tests, or two real versions.
- **Both test pages:** the Verisoul one is still needed to capture a real `Fake` sample.

---

## Proposed order

1. **Fixes:** A1 + C1, A2, A3, A4 + A5 + C3, A6
2. **Tests:** C2, C4
3. **Removals:** B1–B3, B6–B10
4. **Only with an explicit yes:** A7 and B5 (database schema), B4 (public API)
