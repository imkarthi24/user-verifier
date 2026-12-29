# VerificationService: Database Schema

Status: **Final, v1.0** (2026-12-22), updated 2026-12-28: checks moved into `policies`. **Planned changes for the new verification flow are listed in §8** (agreed 2026-12-23, not yet migrated). Engine: MySQL 8.0.16+, InnoDB, `utf8mb4`.
Based on: the 13-table ER diagram, plus the Detailed Design §7 and §10.
DDL: [`db/migrations/`](../db/migrations/) (dbmate). Seed data: [`db/seed.sql`](../db/seed.sql). **If this doc and the migrations disagree, the migrations win.** Fix the doc in the same PR. Schema changes are new migration files; never edit a migration that has run anywhere.

---

## 1. Overview

11 tables in 4 groups.

| Group | Tables | Written by | Volume |
|---|---|---|---|
| **A. Admin** | `users` | Admin actions / ops scripts | Small |
| **B. Configuration** | `countries`, `requesters`, `requester_api_keys`, `providers`, `provider_rate_limits`, `policies` | Admins (rarely) | Small (< 10k rows), read on every request, cached 30 s |
| **C. Runtime state** | `rate_limit_counters` | Service, per provider call | One row per provider per window |
| **D. Transactional** | `verification_requests`, `provider_results`, `provider_raw_responses` | Service, per request | **Large.** See §6 |

```mermaid
erDiagram
    requesters ||--o{ requester_api_keys : has
    requesters ||--o{ policies : "configured for"
    countries   ||--o{ policies : "market"
    providers  ||--o{ policies : "mode in market"
    providers  ||--o{ provider_rate_limits : has
    provider_rate_limits ||--o{ rate_limit_counters : "counts per window"
    requesters ||--o{ verification_requests : sends
    countries   ||--o{ verification_requests : market
    verification_requests ||--o{ provider_results : "one per provider"
    providers  ||--o{ provider_results : produced
    provider_results ||--o| provider_raw_responses : raw
```
All master/config tables also have `created_by` / `updated_by` → `users.id`. These are omitted from the diagram for readability.

### Changes from the ER diagram

| ER diagram | This schema | Why |
|---|---|---|
| `Requester` | `requesters` + new **`requester_api_keys`** | Callers must authenticate. Several keys per requester allow rotation without downtime. |
| (missing; referenced by `Policy.country_id`) | **`countries`** | The FK target for markets. |
| `Providers` | `providers` | Adds `timeout_ms`, `max_retries`, `on_error`. |
| `Provider_profile` (api_url, **auth_token**) | **Removed.** Shared settings are env vars; each requester's keys are in Azure Key Vault (§3.B) | **No secrets in the DB.** |
| `Rate Limit` | `provider_rate_limits` + new **`rate_limit_counters`** | The counters need somewhere to live. With no Redis, MySQL holds them. |
| `Policy.threshold_value` | **`policies.checks`** (JSON) | One int can't express the score direction, country, duplicate or verdict rules. The threshold is the `cap` of the policy's SCORE check. |
| `Policy.is_active` + `is_decision_maker` | `policies.mode` ENUM(ENFORCE, SHADOW, OFF) | One column, so invalid combinations are impossible. |
| `Policy.on_threshold_reach_action` | Removed | It overlapped with `provider_rate_limits.on_limit_action`. |
| `Policy.execution_priority` | Removed | Providers are called in parallel, so order has no effect. |
| `js_assets` | **Removed.** Each provider's browser loader lives in code next to its adapter; `/v1/sdk.js` combines them | Loader code and script URLs change only with the adapter code. See §3.B. |
| `request` (joined "via code") | `verification_requests` (joins by FK) | Adds every Decision Engine input: flow, DFP score, expected country, geo-lock, IP, platform. Exposes `public_id`, not the auto-increment id. |
| `response` | Merged into `verification_requests` | There is exactly one final answer per request, so the separate table only added a join. |
| `Provider_result_log` | `provider_results` + `provider_raw_responses` | Adds mode, skip reason, normalized fields and per-check results. Raw JSON moves to its own table so it can be purged. |
| `audit_log` | **Removed.** Every group B table has `created_at`, `created_by`, `updated_at`, `updated_by` | Simpler: no extra writes in each admin change. The trade-off is no history of earlier values (§3.A). |
| `user` | `users`, plus `password_hash`, `last_login_at`, and `role` as an ENUM | |

---

## 2. Conventions

| Rule | Value |
|---|---|
| Naming | Lower `snake_case` everywhere. **Table names are plural** (`providers`, `policies`); column names are singular. PK is `id`. An FK column is the **singular** entity name + `_id` (`provider_id` → `providers.id`, `request_id` → `verification_requests.id`). |
| PK type | `INT UNSIGNED AUTO_INCREMENT` for config tables; **`BIGINT UNSIGNED`** for group D |
| Public ids | `verification_requests.public_id CHAR(26)` (ULID: sortable, not guessable). It is the only id exposed by the API. |
| Timestamps | `DATETIME(3)`, always **UTC**. `created_at DEFAULT CURRENT_TIMESTAMP(3)`; `updated_at … ON UPDATE CURRENT_TIMESTAMP(3)` |
| Audit columns | **Every group B table** has `created_at, created_by, updated_at, updated_by` (defined in §3.A). `*_by` → `users.id`, NULL when set by a seed or script. These columns are the only change tracking; there is no audit table. |
| Soft delete | Config rows are never hard-deleted. They have `is_active BOOLEAN NOT NULL DEFAULT TRUE`, and "delete" means setting it to FALSE. History rows in group D still reference them. |
| Booleans | `BOOLEAN` (MySQL stores it as `TINYINT(1)`; mysql2 returns it as `0`/`1` unless the pool's `typeCast` converts it, see CLASS-ARCHITECTURE `db/pool.ts`). Always `NOT NULL` with an explicit `DEFAULT TRUE` or `DEFAULT FALSE`, unless NULL has a real meaning, e.g. `provider_results.is_duplicate` NULL = provider did not say. Never use a TINYINT for on/off flags. Name flags with an `is_` prefix where it reads naturally. |
| Enums | MySQL `ENUM` for small fixed sets the code switches on (mode, status, flow). Mirror each one as a TS union type. |
| JSON | Only for data that is variable in shape or only read whole: a policy's checks, flags, raw responses. Never for anything filtered in a `WHERE`. |
| Scores | `DECIMAL(5,2)`, normalized to 0–100 |
| Countries | `CHAR(2)` ISO-3166 alpha-2, upper case |
| IP | `VARCHAR(45)` (fits IPv6) |

---

## 3. Tables

### A. Admin

#### `users`
Admin users of the service. They are not respondents.
| Column | Type | Null | Notes |
|---|---|---|---|
| id | INT UNSIGNED PK AI | | |
| name | VARCHAR(100) | N | |
| email | VARCHAR(255) | N | **UNIQUE** |
| password_hash | VARCHAR(255) | N | bcrypt/argon2 |
| role | ENUM('ADMIN','EDITOR','VIEWER') | N | ADMIN manages users; EDITOR changes config; VIEWER reads |
| is_active | BOOLEAN | N | default TRUE. FALSE = cannot log in |
| last_login_at | DATETIME(3) | Y | |
| created_at / updated_at | DATETIME(3) | N | |

#### Change tracking: audit columns, no `audit_logs` table
There is no separate audit table. Every group B table carries these 4 columns:

| Column | Type | Null | Notes |
|---|---|---|---|
| created_at | DATETIME(3) | N | `DEFAULT CURRENT_TIMESTAMP(3)` |
| created_by | INT UNSIGNED FK → users | Y | NULL = created by a seed or script |
| updated_at | DATETIME(3) | N | `DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)` |
| updated_by | INT UNSIGNED FK → users | Y | NULL = changed by a seed or script. **The application must set it on every update**; MySQL can't fill it in. |

**What this does and doesn't give us:**
- ✅ Who created each row, and who last changed it, and when.
- ❌ **No history of earlier values.** For example: "IN was switched to Verisoul on the 3rd and back to RD on the 10th" can't be answered from the config tables, only the latest switch is visible.
- Partial cover for the most important case, policies: every request stores `policy_snapshot` (provider, mode, version), so `verification_requests` shows which mode was **in effect** at any point in time.

If full history becomes a requirement (e.g. compliance), add an `audit_logs` table back later. No existing column changes when that happens.

---

### B. Configuration

#### `countries`
The markets. Has a special row `ZZ` = **"default for all markets"**, used as the fallback in `policies`.
| Column | Type | Null | Notes |
|---|---|---|---|
| id | INT UNSIGNED PK AI | | |
| iso_code | CHAR(2) | N | **UNIQUE**. `US`, `IN`, … and `ZZ` |
| name | VARCHAR(100) | N | |
| is_active | BOOLEAN | N | default TRUE |
| audit columns | | | |

#### `requesters`
A calling system. **One requester = one flow**: TPSWEB and MDFLSS are SURVEY; TPS_REG and MDFL_REG are REGISTRATION.
| Column | Type | Null | Notes |
|---|---|---|---|
| id | INT UNSIGNED PK AI | | |
| code | VARCHAR(32) | N | **UNIQUE**. e.g. `TPSWEB` |
| name | VARCHAR(100) | N | |
| description | TEXT | Y | |
| flow | ENUM('SURVEY','REGISTRATION') | N | What this requester verifies. Its policies' checks are written for this flow |
| allowed_origins | JSON | Y | Page origins allowed to call `POST /v1/verify` from the browser (CORS), e.g. `["https://survey.example.com"]` |
| is_active | BOOLEAN | N | default TRUE. FALSE = all its keys are rejected |
| audit columns | | | |

#### `requester_api_keys`
API keys for a requester. **Only the hash is stored.** The plain key is shown once, when it is created.
| Column | Type | Null | Notes |
|---|---|---|---|
| id | INT UNSIGNED PK AI | | |
| requester_id | INT UNSIGNED FK → requesters | N | |
| key_prefix | CHAR(8) | N | First 8 chars, used to identify the key in logs and support |
| key_hash | CHAR(64) | N | **UNIQUE**. SHA-256 hex of the full key |
| is_active | BOOLEAN | N | default TRUE |
| expires_at | DATETIME(3) | Y | NULL = never |
| last_used_at | DATETIME(3) | Y | Updated at most once a minute |
| audit columns | | | |

#### `providers`
One row per vendor. `code` must match the adapter's key in the code registry.
| Column | Type | Null | Notes |
|---|---|---|---|
| id | INT UNSIGNED PK AI | | |
| code | VARCHAR(32) | N | **UNIQUE**. `verisoul`, `research_defender` |
| name | VARCHAR(100) | N | |
| timeout_ms | INT UNSIGNED | N | default 5000 |
| max_retries | TINYINT UNSIGNED | N | default 1 |
| on_error | ENUM('VALID','INVALID') | N | default `VALID` (fail-open) |
| is_active | BOOLEAN | N | default TRUE. FALSE = globally disabled, whatever the policy says |
| audit columns | | | |

#### Provider connection settings: env vars and Key Vault, not a table
The ER diagram's `Provider_profile` table has been **removed**. Settings shared by all requesters (URLs, environment) are **environment variables**, read and validated once at startup. Each requester's vendor keys are in **Azure Key Vault** (below).

Why env vars for the shared settings: none of these values needs to change without a deploy. Each deployment (local, staging, production) is one environment, so it simply gets its own values. Adding a provider needs a deploy anyway, for its adapter code. Config that *does* change at runtime stays in tables: `policies` (with their checks) and `provider_rate_limits`.

| Variable | Secret? | Example | Used for |
|---|---|---|---|
| `VERISOUL_API_URL` | No | `https://api.sandbox.verisoul.ai` (prod: `https://api.prod.verisoul.ai`) | Server-side `session/authenticate` |
| `VERISOUL_SDK_HOST` | No | `sandbox.js.verisoul.ai` (prod: `js.verisoul.ai`) | Browser SDK script host (`https://{host}/bundle.js`) |
| `RESEARCH_DEFENDER_ENV` | No | `staging` \| `prod` | Selects `https://{env}.rtymgt.com` for both the browser script and the server search |
| `KEY_VAULT_URL` | No | `https://<vault>.vault.azure.net` | Where the vendor keys are. Not set = read them from `VENDOR_*` variables (local development) |

`config/env.ts` and `.env.example` use exactly these names.

Rules:
- **Pattern:** `<PROVIDER_CODE_UPPER>_<SETTING>`, where the provider code matches `providers.code` (`research_defender` → `RESEARCH_DEFENDER_…`).
- **Validated with zod at startup** in `src/server/config/env.ts`. If a variable is missing or malformed, the app refuses to start. Only that file reads `process.env`; everything else imports the typed config.
- **Never prefix a provider variable with `NEXT_PUBLIC_`.** Next.js bundles those into browser code. Public values reach the browser only through `/v1/sdk.js`.
- **Commit `.env.example`** with the names and dummy values. Never commit `.env`.
- An active `providers` row with no adapter or no env config is a **startup error**, not a runtime one.

#### Vendor keys: one Key Vault secret per provider and requester
Each requester has its own account at each vendor. A secret holds that account's keys as JSON:

| Secret name | Value |
|---|---|
| `vendor-verisoul-<requester>` | `{"apiKey":"…","projectId":"…"}` |
| `vendor-research-defender-<requester>` | `{"publishableKey":"…","privateKey":"…"}` |

The name is built from `providers.code` and `requesters.code`: lower case, with `_` written as `-` (Key Vault doesn't allow `_`). `TPS_REG` → `vendor-verisoul-tps-reg`. No table is needed.

- **Secret:** `apiKey` and `privateKey`. RD's private key is part of the search URL, so **never log that URL**. RD's current key was exposed in browser JS: **use a rotated key.** **Public:** `projectId` and `publishableKey`, which go into `/v1/sdk.js`.
- **Setting one:** put the JSON in a file, so the key doesn't end up in the shell history, then delete the file:
  `az keyvault secret set --vault-name <vault> --name vendor-verisoul-tpsweb --file key.json`
- **Access:** the App Service's managed identity needs the role *Key Vault Secrets User*. There is no password to configure.
- **Locally:** leave `KEY_VAULT_URL` unset and put the same JSON in `.env`. The variable is the secret's name in upper case with `_`: `VENDOR_VERISOUL_TPSWEB`.
- **Changes** are picked up within 5 minutes, with no restart. A secret that was missing is looked up again after 30 s.
- **Missing or invalid keys:** the provider is `SKIPPED / NO_CREDENTIALS` (so it counts as VALID) and an error is logged. Another requester's keys are never used.
- **Key Vault unreachable, or a new value is invalid:** the last good keys are used for up to an hour. To stop a key at once, revoke it at the vendor.

#### `provider_rate_limits`
A limit is shared by **all requesters**: Verisoul's 250,000 per day is the total, although each requester has its own vendor keys.

Optional. **No active row means no limit and no counting.** More than one row is allowed, e.g. a per-minute limit and a per-day limit.
| Column | Type | Null | Notes |
|---|---|---|---|
| id | INT UNSIGNED PK AI | | |
| provider_id | INT UNSIGNED FK → providers | N | |
| limit_max | INT UNSIGNED | N | e.g. 250000 |
| window_seconds | INT UNSIGNED | N | e.g. 86400 |
| on_limit_action | ENUM('SKIP') | N | Only SKIP for now. The enum leaves room for `ALERT_ONLY` later. |
| is_active | BOOLEAN | N | default TRUE |
| audit columns | | | |

INDEX `(provider_id, is_active)`.

#### Browser loaders: in code, not in a table
The ER diagram's `js_assets` table has been **removed**. Each provider's browser code (how to load its SDK and get a token) is a small loader kept next to its adapter in code, and its public settings come from the provider env vars and the requester's vendor keys. `GET /v1/sdk.js` combines the loaders of the providers that policy enables for a requester and market. Full design: [CLIENT-SDK.md §6](CLIENT-SDK.md#6-the-browser-script).

Why not a table: **which** providers to load already comes from `policies`; the loader code and script URLs change only with the adapter code, so a table would mean a deploy *plus* a manual SQL update that can drift out of sync. Vendor SDKs load from the vendor's own host, because vendors patch them for detection changes.

#### `policies`
**Who runs where, and with which rules.** For each requester, market and provider: the mode (ENFORCE, SHADOW or OFF) and the checks applied to the provider's result.
| Column | Type | Null | Notes |
|---|---|---|---|
| id | INT UNSIGNED PK AI | | |
| requester_id | INT UNSIGNED FK → requesters | N | |
| country_id | INT UNSIGNED FK → countries | N | `ZZ` = default for this requester |
| provider_id | INT UNSIGNED FK → providers | N | |
| mode | ENUM('ENFORCE','SHADOW','OFF') | N | |
| checks | JSON | N | The business rules: a list of `{type, params}`, run in this order (below). Validated by zod when loaded |
| version | INT UNSIGNED | N | default 1, +1 on every change, saved in each request's snapshot |
| audit columns | | | |

UNIQUE `(requester_id, country_id, provider_id)`.
CHECK `chk_policies_checks`: `checks` is an array, and is empty only when `mode` is OFF. A provider with no checks would pass everyone.

**`checks`**, e.g. for research_defender on a SURVEY requester:
```json
[
  { "type": "DUPLICATE", "params": {} },
  { "type": "SCORE", "params": { "direction": "AT_MOST", "cap": null } },
  { "type": "COUNTRY", "params": { "when": "GEO_LOCK_ONLY" } }
]
```
| type | params | Meaning |
|---|---|---|
| SCORE | `{"direction":"AT_LEAST"\|"AT_MOST","cap":75\|null}` | threshold = min(dfpScore, cap). If dfpScore is missing, use cap. If both are missing, the check is skipped. |
| COUNTRY | `{"when":"ALWAYS"\|"GEO_LOCK_ONLY"}` | Fails if country ≠ expected. Skipped when the country is unknown or `WW`. |
| DUPLICATE | `{}` | Fails if duplicate = true |
| VERDICT | `{"allowedFlags":["vpn","location_spoofing"],"requireAllAllowedFlags":true,"requireCountryMatch":true}` | Fails on FAKE, unless the raised flags are all allowed (and, with `requireAllAllowedFlags`, every allowed flag is raised) and the country matches |

- **There are no shared defaults.** Each policy holds its full list, so changing a rule everywhere means updating every policy that has it.
- **No flow in the JSON:** a policy belongs to one requester, and a requester has one flow.
- An invalid check switches the provider off for that policy, and is logged as an error.

**Seed: today's rules**, on every requester's `ZZ` policy (to change for the first release, see §8)
| flow | provider | mode | checks |
|---|---|---|---|
| SURVEY | research_defender | ENFORCE | the three above |
| SURVEY | verisoul | SHADOW | `[{"type":"VERDICT","params":{"allowedFlags":["vpn","location_spoofing"],"requireAllAllowedFlags":true,"requireCountryMatch":true}}]` |
| REGISTRATION | verisoul | ENFORCE | `[{"type":"VERDICT","params":{"allowedFlags":["vpn","location_spoofing"],"requireAllAllowedFlags":true,"requireCountryMatch":true}}]` |
| REGISTRATION | research_defender | OFF | `[]` |

**Resolution rule:** for each provider, the row for the request's market wins. If there is no such row, the `ZZ` row applies. The whole row wins, checks included; nothing is merged. If neither exists, the provider is OFF. A market can have **more than one ENFORCE** provider; any of them can fail the user.

Example: Verisoul soft launch in IN, RD everywhere else, for TPSWEB:
| requester | country | provider | mode |
|---|---|---|---|
| TPSWEB | ZZ | research_defender | ENFORCE |
| TPSWEB | ZZ | verisoul | SHADOW |
| TPSWEB | IN | verisoul | ENFORCE |
| TPSWEB | IN | research_defender | OFF |

Switching IN back to RD means 2 row updates in one transaction, each setting `mode` (and `checks`, if the row has none yet), `version = version + 1` and `updated_by`.

---

### C. Runtime state

#### `rate_limit_counters`
Fixed-window counters, one row per active window. This replaces Redis.
| Column | Type | Null | Notes |
|---|---|---|---|
| provider_rate_limit_id | INT UNSIGNED FK → provider_rate_limits | N | PK part 1 |
| window_start | DATETIME | N | PK part 2. `FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP()/window_seconds)*window_seconds)` |
| request_count | INT UNSIGNED | N | |
| updated_at | DATETIME(3) | N | |

The service reserves a call with one atomic statement **before** calling the provider:
```sql
INSERT INTO rate_limit_counters (provider_rate_limit_id, window_start, request_count)
VALUES (?, ?, LAST_INSERT_ID(1))
ON DUPLICATE KEY UPDATE request_count = LAST_INSERT_ID(request_count + 1);
SELECT LAST_INSERT_ID();   -- the new count; > limit_max ⇒ SKIP
```
Both statements **must run on the same connection** (`LAST_INSERT_ID()` is per connection), i.e. on one connection taken from the pool (`pool.getConnection()`), not two separate `pool.query()` calls. The `LAST_INSERT_ID(1)` in `VALUES` matters. Without it, the first call of a new window would read a stale value from an earlier statement.
A nightly job deletes windows older than 7 days. Windows are aligned to the clock: a daily limit resets at 00:00 UTC.

---

### D. Transactional

#### `verification_requests`
One row per verification. It holds the inputs **and** the final answer. (Planned: the row is created by `POST /v1/verifications` and completed by `POST /v1/verify`; see §8.) This merges the ER diagram's `request` and `response` tables.
| Column | Type | Null | Notes |
|---|---|---|---|
| id | BIGINT UNSIGNED PK AI | | Internal only |
| public_id | CHAR(26) | N | **UNIQUE**. ULID, returned as `verificationId` |
| requester_id | INT UNSIGNED FK → requesters | N | Taken from the API key |
| flow | ENUM('SURVEY','REGISTRATION') | N | Copied from the requester at the time of the request |
| platform | ENUM('WEB','MOBILE_WEB','APP') | N | default WEB |
| country_id | INT UNSIGNED FK → countries | N | The market sent by the caller |
| project_id | INT UNSIGNED | Y | Caller's project |
| campaign_id | INT UNSIGNED | Y | Fixes the ER typo `campion_id` |
| respondent_id | VARCHAR(64) | Y | Caller's user/panelist id |
| request_type | VARCHAR(32) | Y | Kept from the ER diagram; free label from the caller |
| dfp_score | DECIMAL(5,2) | Y | Input to the SCORE check |
| expected_country | CHAR(2) | Y | Input to the COUNTRY / VERDICT checks |
| geo_lock | BOOLEAN | N | default FALSE |
| ip_address | VARCHAR(45) | Y | Respondent IP |
| user_agent | VARCHAR(512) | Y | |
| client_retry_count | TINYINT UNSIGNED | N | Browser token retries (0–3) |
| decision | ENUM('VALID','INVALID') | N | **Final answer** |
| reasons | JSON | Y | e.g. `["verisoul:SCORE_BELOW_THRESHOLD"]` |
| resolved_country | CHAR(2) | Y | Country reported by the ENFORCE provider(s), if any |
| policy_snapshot | JSON | N | `[{provider, mode, version}]` used for this decision, so it can be explained later |
| latency_ms | INT UNSIGNED | N | Total time inside the service |
| created_at | DATETIME(3) | N | |

Indexes: UNIQUE `(public_id)`; `(requester_id, created_at)`; `(project_id, respondent_id)`; `(created_at)`.

#### `provider_results`
One row per provider that was **considered** (ENFORCE or SHADOW), including providers that were skipped. Providers in OFF mode get no row, as the Detailed Design specifies.
| Column | Type | Null | Notes |
|---|---|---|---|
| id | BIGINT UNSIGNED PK AI | | |
| request_id | BIGINT UNSIGNED FK → verification_requests | N | |
| provider_id | INT UNSIGNED FK → providers | N | |
| mode | ENUM('ENFORCE','SHADOW') | N | Mode at the time of the call |
| status | ENUM('OK','ERROR','TIMEOUT','SKIPPED') | N | |
| skip_reason | ENUM('RATE_LIMITED','NO_TOKEN','NO_CREDENTIALS','CIRCUIT_OPEN') | Y | Set only when SKIPPED |
| provider_reference | VARCHAR(128) | Y | Verisoul session id or RD request id, for looking up the call in the vendor's dashboard |
| score | DECIMAL(5,2) | Y | Normalized 0–100 |
| threshold_used | DECIMAL(5,2) | Y | The threshold the SCORE check compared against |
| country | CHAR(2) | Y | Normalized; NULL = unknown/WW |
| is_duplicate | BOOLEAN | Y | |
| verdict | ENUM('REAL','FAKE') | Y | |
| flags | JSON | Y | e.g. `["vpn"]` |
| check_results | JSON | Y | `[{"type":"SCORE","passed":false,"reason":"SCORE_BELOW_THRESHOLD"}]` |
| decision | ENUM('VALID','INVALID') | N | This provider's verdict. It only affects the final answer if mode = ENFORCE |
| http_status | SMALLINT UNSIGNED | Y | |
| attempt_count | TINYINT UNSIGNED | N | 1 + retries |
| error_message | VARCHAR(500) | Y | |
| latency_ms | INT UNSIGNED | Y | |
| created_at | DATETIME(3) | N | |

Indexes: UNIQUE `(request_id, provider_id)`; `(provider_id, created_at)` (for shadow comparison and per-provider reporting).

#### `provider_raw_responses`
The vendor's payload, kept separate so it can be purged on a different schedule from decisions.
| Column | Type | Null | Notes |
|---|---|---|---|
| provider_result_id | BIGINT UNSIGNED PK, FK → provider_results | N | 1:1 |
| request_payload | JSON | Y | What we sent, **with secrets stripped** |
| response_payload | JSON | Y | What the vendor returned |
| created_at | DATETIME(3) | N | INDEX, used by the purge job |

---

## 4. Hot-path queries (the indexes are designed for these)

| # | When | Query | Served by |
|---|---|---|---|
| Q1 | Every request: auth | `requester_api_keys WHERE key_hash=? AND is_active` → join `requesters` | UNIQUE `key_hash` (cache 60 s) |
| Q2 | Every request: policy | policy rows for `requester_id=?` and `country_id IN (market, ZZ)` (with their checks) + provider + rate limits | UNIQUE `(requester_id, country_id, provider_id)`. **Cached 30 s per requester+market** |
| Q3 | Per rate-limited provider call | Counter upsert (§3.C) | PK |
| Q4 | Every request: save | 1 insert into `verification_requests` + N into `provider_results` + N into `provider_raw_responses`, **one transaction** | — |
| Q5 | `GET /v1/verifications/{id}` | `WHERE public_id=?` + results | UNIQUE `public_id` |
| Q6 | Shadow comparison report | `provider_results WHERE provider_id=? AND created_at BETWEEN …` joined to the ENFORCE row of the same request | `(provider_id, created_at)` |

---

## 5. Example: one request as stored

TPSWEB, market IN, Verisoul ENFORCE, RD OFF, dfpScore 60, Verisoul score 52:
```
verification_requests: public_id=01JF…, requester=TPSWEB, flow=SURVEY, country=IN, dfp_score=60,
                       decision=INVALID, reasons=["verisoul:SCORE_BELOW_THRESHOLD"],
                       policy_snapshot=[{"provider":"verisoul","mode":"ENFORCE","version":3},
                                        {"provider":"research_defender","mode":"OFF","version":2}]
provider_results:      provider=verisoul, mode=ENFORCE, status=OK, score=52, threshold_used=60,
                       check_results=[{"type":"SCORE","passed":false,"reason":"SCORE_BELOW_THRESHOLD"}],
                       decision=INVALID, attempt_count=1, latency_ms=410
                       (no row for research_defender: it was OFF)
```

---

## 6. Volume, retention and growth

Assumption: **250k requests/day**, about 1.5 provider results per request.

| Table | Rows/day | Row size | Per year |
|---|---|---|---|
| verification_requests | 250k | ~0.6 KB | ~90M rows, ~55 GB with indexes |
| provider_results | ~375k | ~0.5 KB | ~135M rows, ~70 GB |
| provider_raw_responses | ~375k | **2–5 KB** | **~0.3–0.7 TB** |

Decisions:
- **Raw responses are kept for 90 days.** This is an open item; it should be confirmed with privacy/legal. A nightly job deletes by `created_at` in batches of 5k.
- **Decisions and results are kept for 13 months**, then deleted or archived.
- **No partitioning in v1.** MySQL **can't partition tables that have foreign keys**, and the indexes on `created_at` keep the purge fast enough. If it ever becomes necessary, `provider_raw_responses` is the first candidate: drop its FK and partition it by month.

---

## 7. Assumptions baked into v1.0

The schema was finalized on these assumptions. If one turns out wrong, the impact is listed.

| # | Assumption | If wrong |
|---|---|---|
| 1 | A market is a country (ISO-2). | Markets like `CA-FR` mean `countries` becomes `markets` with a longer code. It's a migration, but only `policies` and `verification_requests` reference it. |
| 2 | Policy is per requester × market (as in the ER diagram). | If it should be per market only, drop `policies.requester_id` and change the UNIQUE key. |
| 3 | Raw responses are kept 90 days; decisions 13 months (§6). | Change the purge job's settings only. No schema change. |
| 4 | DFP score is 0–100. | Normalize it in the API layer. No schema change. |
| 5 | Client tokens are not stored; only `provider_reference` is. | Add a column to `provider_results`. |

---

## 8. Planned changes (agreed 2026-12-23, not yet migrated)

From the new verification flow ([CLIENT-SDK.md](CLIENT-SDK.md)) and the first-release rules ([PENDING-DECISIONS.md](PENDING-DECISIONS.md) decisions 4 and 7). These go into a **new** migration when coding resumes; the v1.0 migration is not edited.

### `verification_requests`: created first, completed later

The caller's server creates the row (`POST /v1/verifications`) before the page is shown; the browser call (`POST /v1/verify`) completes it.

| Change | Column | Type | Notes |
|---|---|---|---|
| Add | status | ENUM('PENDING','PROCESSING','COMPLETED') | N, default PENDING. The API reports `EXPIRED` for a PENDING row past `expires_at` (no job needed). |
| Add | expires_at | DATETIME(3) | N. Created + ~15 min. `/v1/verify` only accepts unexpired PENDING rows. |
| Add | completed_at | DATETIME(3) | Y. Set when the decision is saved. |
| Add | panelist_id | INT UNSIGNED | Y. Verisoul `account.id` = `{panelistId}-{projectId}` |
| Add | sample_id | INT UNSIGNED | Y. Caller's sample (`SID`) |
| Add | unique_id | VARCHAR(64) | Y. Caller's respondent unique id (RD `sn_ud`) |
| Change | decision | ENUM('VALID','INVALID') | Now **nullable**: empty until COMPLETED |
| Change | policy_snapshot | JSON | Now **nullable**: set at completion |
| Change | latency_ms | INT UNSIGNED | Now **nullable**: time spent in `/v1/verify` |
| Review | respondent_id | VARCHAR(64) | Overlaps `unique_id` / `panelist_id`; keep or drop when migrating |

### `verification_provider_results`

| Change | Column | Type | Notes |
|---|---|---|---|
| Change | verdict | ENUM('REAL','FAKE','OTHER') | Add `OTHER`: a verdict the adapter didn't recognise. `VerdictCheck` fails it. The code already uses it (task 2a). |

Single-use claim, in `/v1/verify`:
```sql
UPDATE verification_requests
   SET status = 'PROCESSING'
 WHERE public_id = ? AND status = 'PENDING' AND expires_at > UTC_TIMESTAMP(3);
-- 1 row changed → proceed; 0 rows → 404 (unknown/expired) or 409 (already used)
```
`ip_address` and `user_agent` are filled in at this step from the browser's request (`X-Azure-ClientIP`).

Indexes: add `(status, expires_at)` for the purge and for reports on verifications that never completed.

Hot paths change accordingly: Q4 becomes **one insert** at creation, plus at completion one claim `UPDATE`, then one transaction that updates the row and inserts the provider results and raw responses. Q5 (`GET /v1/verifications/{id}`) is unchanged.

### Seed changes for the first release

| Change | Rows |
|---|---|
| COUNTRY check removed from the RD policies | Geo lock stays in TPS and MDFL for now |
| Registration requesters | `TPS_REG`, `MDFL_REG` and their policies removed (or all OFF) |
| `allowed_origins` | Filled with the callers' real page origins |

`VERDICT` params gain `requireAllAllowedFlags` (true = Fake passes only if **every** allowed flag is raised and no other flag is, as TPS and MDFL do today).
