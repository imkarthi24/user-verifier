# VerificationService: Verification Flow and Browser SDK

Status: **agreed design** (2026-12-23), not yet built. Settles [pending decision 1](PENDING-DECISIONS.md#1-browser-sdk-and-verification-flow-decided).
Related: [README.md](README.md) (overview), [CLASS-ARCHITECTURE.md](CLASS-ARCHITECTURE.md), [DB-SCHEMA.md](DB-SCHEMA.md), [RD-VERISOUL-REFERENCE.md](RD-VERISOUL-REFERENCE.md).

This document describes how a calling app (TPS, MDFLSS) gets a respondent verified: what its server does, what its page does, what our script does in the browser, and how we keep it safe from tampering and spam.

---

## 1. The idea in one paragraph

The calling app **does not know which providers are used**. Its server registers a verification with us (with the inputs that decide the outcome), puts the returned `verificationId` and one `<script>` tag in the page, and later reads the decision from us. **Our script** decides, from policy, which vendor SDKs to load, collects their tokens and calls `/v1/verify` itself. Our server then calls the vendors server to server and saves the decision. The browser never sees an API key, a vendor secret or the decision.

---

## 2. Flow

```mermaid
sequenceDiagram
    participant CS as Caller server (TPS / MDFL)
    participant B as Browser (caller page + our script)
    participant FD as Azure Front Door
    participant VS as VerificationService
    participant V as Vendors (Verisoul, RD)

    CS->>FD: POST /v1/verifications (API key, inputs)
    FD->>VS: forward
    VS-->>CS: 201 { verificationId, expiresAt, sdkUrl }   (saved as PENDING)
    CS->>B: page with verificationId + <script src=sdkUrl>
    B->>FD: GET /v1/sdk.js?requester=TPSWEB&market=US
    FD-->>B: cached script (or from VS on a cache miss)
    B->>V: load the vendor SDKs the policy needs, get tokens
    B->>FD: POST /v1/verify { verificationId, tokens }
    FD->>VS: forward (+ X-Azure-ClientIP)
    VS->>VS: id PENDING and unexpired? mark PROCESSING (once only)
    VS->>V: server-to-server lookups, in parallel
    VS->>VS: decide, save → COMPLETED
    VS-->>B: 200 { status: "COMPLETED" }   (no decision)
    B->>CS: onDone() → page posts back to its own server
    CS->>FD: GET /v1/verifications/:id (API key)
    FD->>VS: forward (never cached)
    VS-->>CS: { status, decision, reasons, country, providers[] }
    CS->>CS: continue the survey or terminate
```

Step by step:

| # | Who | What |
|---|---|---|
| 1 | **Caller server** | `POST /v1/verifications` with its API key and the inputs. We validate them, check the market, save the row as `PENDING` (valid ~5 min) and return `verificationId` and `sdkUrl`. |
| 2 | **Caller server** | Renders the validation page with the `verificationId` and `<script src="{sdkUrl}">`. |
| 3 | **Browser** | Loads `/v1/sdk.js?requester=…&market=…`, served from the Front Door cache. The script contains only the loaders for providers that policy enables for that requester and market. |
| 4 | **Our script** | Loads those vendor SDKs in parallel and collects their tokens (Verisoul `session_id`; RD `token` + `pass` value). A provider whose SDK fails just has no token. |
| 5 | **Our script** | `POST /v1/verify { verificationId, tokens }`. |
| 6 | **Our server** | Checks the id is `PENDING` and unexpired and marks it `PROCESSING` in one statement, so it can be used only once. Takes the visitor's IP from `X-Azure-ClientIP` and the user agent from the request. Runs the normal pipeline: policy → gates → vendors in parallel → decision → save as `COMPLETED`. Returns `{ status: "COMPLETED" }`, **without the decision**. |
| 7 | **Our script** | Calls the page's `onDone()`. It is **always called exactly once**: on success, on errors, on timeouts and when SDKs are blocked. |
| 8 | **Caller page** | Posts back to its own server (like today's hidden button). |
| 9 | **Caller server** | `GET /v1/verifications/:id` with its API key. `COMPLETED` → act on `decision`. Anything else (`PENDING`, `PROCESSING`, `EXPIRED`, or an error) → treat as **VALID** (fail-open). |

---

## 3. Endpoints

| Endpoint | Called by | Auth | Cached at Front Door |
|---|---|---|---|
| `POST /v1/verifications` | Caller server | Our API key (`Authorization: Bearer …`) | No |
| `GET /v1/sdk.js?requester=&market=` | Browser (`<script>`) | None (public) | **Yes**, keyed on `requester` + `market` only |
| `POST /v1/verify` | Our script in the browser | A `PENDING` `verificationId` (one use) | No |
| `GET /v1/verifications/:id` | Caller server | Our API key; a requester sees only its own | **No** (must be excluded explicitly) |
| `GET /health` | App Service health check | None | No |

### 3.1 `POST /v1/verifications`

Request (unknown fields are rejected):
```json
{
  "market": "US",
  "platform": "WEB",
  "projectId": 123,
  "panelistId": 98765,
  "sampleId": 456,
  "campaignId": 45,
  "uniqueId": "abc-123",
  "dfpScore": 29,
  "expectedCountry": "US",
  "geoLock": true,
  "requestType": "SURVEY_ENTRY"
}
```

Response `201`:
```json
{
  "verificationId": "01JF8Z3K7Q2M5N9P4R6S8T0V1W",
  "expiresAt": "2026-12-23T10:05:00.000Z",
  "sdkUrl": "https://<front-door-host>/v1/sdk.js?requester=TPSWEB&market=US"
}
```

**Required:** `market`, `projectId`, `panelistId` and `uniqueId` for a survey requester; `market` and `uniqueId` for a registration requester. The rest is optional, but without `dfpScore` RD's score check is skipped (we log a warning).

Errors: `401` bad key, `400` invalid body or deactivated market, `500` if we can't save it. On any error the caller shows the page without verification and treats the respondent as VALID.

### 3.2 `GET /v1/sdk.js?requester=TPSWEB&market=US`

- Built from policy: providers with mode ENFORCE or SHADOW for that requester and market (market row beats `ZZ`), if the requester has keys for that vendor. A provider over its rate limit is still included: the server then records `RATE_LIMITED`, and `NO_TOKEN` keeps meaning that the visitor's browser couldn't get a token.
- Contains our small runtime plus one loader per included provider, with that provider's **public** browser config (Verisoul project ID and SDK host; RD publishable key and environment). Never a secret.
- `Content-Type: application/javascript`, `Cache-Control: public, max-age=60`, `ETag`.
- Unknown requester, deactivated market, or an error: still returns valid JavaScript (a runtime with no providers), so the page never breaks and `onDone()` still fires. Logged as a warning, or as an error if something failed; a script built during a failure is sent with `no-store`, so no cache keeps it.
- In the app, the built script is cached in memory per requester + market (rebuilt at most every 30 s, one rebuild at a time, last good copy kept if the DB is down). Together with the 30 s policy cache and the 60 s browser and Front Door caches, a policy change can take a few minutes to reach every visitor.

### 3.3 `POST /v1/verify`

Request:
```json
{
  "verificationId": "01JF8Z3K7Q2M5N9P4R6S8T0V1W",
  "tokens": {
    "verisoul": { "sessionId": "..." },
    "research_defender": { "token": "...", "pass": "..." }
  }
}
```

- Body limit 8 KB (`413`); at most one entry per provider; each value at most 4096 characters.
- CORS: any page may call it. An address list would add little (outside a browser the address is easily faked) and could silently leave visitors unchecked when an address is missing from it. The one-use id is the protection. `OPTIONS` preflight is handled.
- If the result can't be saved: `500`. The caller then finds no `COMPLETED` result and treats the respondent as VALID.
- Single use: `UPDATE verification_requests SET status = 'PROCESSING' … WHERE public_id = ? AND status = 'PENDING' AND expires_at > NOW()`. Zero rows changed → `404` (unknown or expired) or `409` (already used). Junk ids never reach a vendor.
- Waits for the vendors (bounded by each provider's timeout and retries), saves, then returns `200 { "status": "COMPLETED" }`.
- A vendor failure is never an error response: the provider is recorded as `ERROR` / `TIMEOUT` / `SKIPPED` and counts as VALID (fail-open).

### 3.4 `GET /v1/verifications/:id`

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
    { "provider": "verisoul", "mode": "SHADOW", "policyVersion": 1, "status": "OK",
      "skipReason": null, "decision": "VALID", "score": null, "country": "US", "reasons": [] }
  ],
  "createdAt": "2026-12-23T10:00:00.000Z",
  "completedAt": "2026-12-23T10:00:04.210Z"
}
```

`status` is `PENDING`, `PROCESSING`, `COMPLETED` or `EXPIRED` (a `PENDING` row past `expiresAt`). `decision`, `reasons` and `providers` are present only when `COMPLETED`.

---

## 4. Keys: who holds what

| Key | Held by | Seen by the browser? |
|---|---|---|
| **Our API key** (one or more per requester; we store only a SHA-256 hash) | The caller's **server** (Azure Key Vault or app settings) | **Never.** Used only server to server over HTTPS. |
| Verisoul API key, RD private key (each requester has its own) | **Our server** (Azure Key Vault) | **Never** |
| Verisoul project ID, RD publishable key | Put into `sdk.js` | Yes. Public by design. |

Rules for callers:
- The `POST /v1/verifications` and `GET /v1/verifications/:id` calls **must be made from server code** (code-behind), never from page JavaScript.
- Never log the `Authorization` header; never commit the key.
- Keys are rotated by issuing a second key, switching over, then deactivating the old one (no downtime).

---

## 5. Why this is safe

| Threat | Protection |
|---|---|
| User edits the inputs (`dfpScore`, `geoLock`, ids) | Inputs come only from the caller's server, with its API key. The browser sends nothing but vendor tokens. |
| User fakes the result | The browser never receives the decision. The caller's server reads it from us. (Today a user can fake RD's result by editing `hdnValiduserrd`.) |
| User replays an old, clean verification | Each `verificationId` works once, expires in ~5 min, and is tied to the panelist and project the caller registered. |
| Spam on `sdk.js` | Served from the Front Door cache; junk query parameters are not part of the cache key. |
| Spam on `/v1/verify` | Without a real `PENDING` id: fast `404`, no vendor call, no write. Vendor calls can't exceed the pages callers render. WAF rate limit per client IP on top. |
| Leaked or stolen API key | Never in the browser; stored as a hash; rotatable; optional WAF rule allowing only the callers' server IPs on the server-to-server endpoints. |
| Vendor secrets exposed | Vendors are called only from our server, through their official server-to-server flows. |
| Our service is down or slow | Callers treat anything other than `COMPLETED` as VALID; the script always calls `onDone()`; the page never hangs. |

---

## 6. The browser script

### 6.1 Contract with the caller page

```html
<script src="https://<front-door-host>/v1/sdk.js?requester=TPSWEB&market=US" async></script>
<script>
  function startVerification(verificationId) {
    var finished = false;
    function done() { if (!finished) { finished = true; postBackToServer(); } }  // e.g. click the hidden button
    setTimeout(done, 30000);                                   // safety net if our script never loads
    if (window.UserVerifier) window.UserVerifier.run({ verificationId: verificationId, onDone: done });
    else window.addEventListener('userverifier:ready', function () {
      window.UserVerifier.run({ verificationId: verificationId, onDone: done });
    });
  }
</script>
```

- `UserVerifier.run({ verificationId, onDone })` starts everything.
- `onDone({ verificationId, status })` is called **exactly once**. `status` (`SUBMITTED`, `FAILED`, `TIMEOUT`) is for logging only; the caller's server always asks us for the decision.
- The script dispatches `userverifier:ready` on `window` when loaded.
- The caller keeps its own safety-net timeout in case the script is blocked or never loads.

### 6.2 What the script does

1. Starts one loader per included provider, **in parallel**, each with its own time limit.
2. Each loader produces that provider's token data, or nothing if the SDK fails, is blocked or times out.
3. Posts all collected tokens to `/v1/verify` (one try, with a time limit).
4. Calls `onDone()`.

Time limits (in `src/server/sdk/runtime.ts`): each loader 10 s; the `/v1/verify` call 15 s; whole run capped at 25 s.

To try it locally, `npm run sdk:test-page` acts as a calling app (needs the service running and `TEST_PAGE_API_KEY`). Research Defender's browser code is disabled there unless `--with-rd` is given.

### 6.3 Provider loaders

| Provider | Browser steps (from the vendor docs and today's apps) | Sends to `/v1/verify` |
|---|---|---|
| Verisoul | Load `https://{VERISOUL_SDK_HOST}/bundle.js` with attribute `verisoul-project-id`; call `Verisoul.session()`; up to 3 tries, 500 ms apart | `{ sessionId }` |
| Research Defender | Import `https://{env}.rtymgt.com/static/js/rd_sys_util.min.js`; `init({ key: publishableKey, env })`; wait ~1 s; `pass_params()`; `GET /api/v3/respondents/get_token/{publishableKey}` with `credentials: "include"` | `{ token, pass }` |

Each loader is a small piece of plain JavaScript kept next to its adapter (`src/server/domain/providers/<code>/browser-loader.ts`, exported as source text). Adding a provider means its adapter, its browser loader and its config, as before.

### 6.4 What our server does with the tokens

| Provider | Server-to-server call |
|---|---|
| Verisoul | `POST {VERISOUL_API_URL}/session/authenticate`, header `x-api-key`, body `{ session_id, account: { id: "{panelistId}-{projectId}", group: "{projectId}", metadata: {...} } }` |
| Research Defender | `GET https://{env}.rtymgt.com/api/v3/respondents/search/{privateKey}?sy_nr={projectId}&sn_ud={uniqueId}&mfr=1&dupe_details=1&{pass}=`, header `token: {token}`. **Never log this URL: it contains the private key.** |

A missing token → that provider is `SKIPPED / NO_TOKEN` (fail-open), as before.

---

## 7. Hosting: Azure Front Door + Azure App Service

### 7.1 Front Door

| Route | Caching | WAF |
|---|---|---|
| `/v1/sdk.js` | **On.** Cache key includes only the `requester` and `market` query parameters. Honours our `Cache-Control` (60 s). | Rate limit per client IP |
| `/v1/verify` | Off | Rate limit per client IP (e.g. 20/min) |
| `/v1/verifications`, `/v1/verifications/*` | **Off** (explicitly) | Optional: allow only the callers' server IPs |
| `/health` | Off | — |

- WAF managed rules on. The bot-protection rule set needs the **Premium** tier; check which tier we have.
- Don't log request headers (the `Authorization` header) in diagnostics.

### 7.2 App Service

- **Only accept traffic from our Front Door:** access restriction on the `AzureFrontDoor.Backend` service tag **and** a check that the `X-Azure-FDID` header equals our Front Door's ID (the service tag alone covers every Front Door, including other people's).
- Read the visitor's IP from `X-Azure-ClientIP` (trusted only because of the rule above).
- At least **2 instances**; **Always On**; **health check** on `/health`; **ARR affinity off** (nothing is tied to an instance).
- Runs the Next.js standalone build as a long-running Node server. Vendor keys live in Azure Key Vault, read with the App Service's managed identity, never in code or app settings.

---

## 8. Failure handling

| What fails | What happens |
|---|---|
| `POST /v1/verifications` fails (our service down, bad input, deactivated market) | Caller skips verification for this respondent: VALID |
| `sdk.js` doesn't load (blocked, network) | Caller's safety-net timeout posts back; the row stays `PENDING` → `EXPIRED`; caller treats it as VALID |
| One vendor SDK fails in the browser | That provider has no token → `SKIPPED / NO_TOKEN` → VALID for that provider; others still decide |
| `/v1/verify` slow or failing | Script's time limit → `onDone()`; if the server finishes later, the caller may still see `COMPLETED` on its GET; otherwise VALID |
| A vendor errors or times out on our side | `ERROR` / `TIMEOUT` → VALID for that provider (fail-open) |
| A requester's vendor keys are missing or invalid | `SKIPPED / NO_CREDENTIALS` → VALID for that provider, plus an error in our log |
| Caller's GET fails | VALID |

Users who block vendor SDKs pass, as they do today. That is an accepted trade-off of fail-open.

---

## 9. Rules for the first release

Match today's behaviour exactly, so SHADOW comparisons are like-for-like (see [RD-VERISOUL-REFERENCE.md §9](RD-VERISOUL-REFERENCE.md)):

| Provider | Mode | Checks (SURVEY) |
|---|---|---|
| Research Defender | **ENFORCE** | DUPLICATE (`duplicate_score > 0` fails); SCORE at most `dfpScore` (equal passes) |
| Verisoul | **SHADOW** | VERDICT: Real passes; Fake passes only if `vpn` **and** `location_spoofing` are both true, no other signal is true, and the country matches |

- **Geo lock stays in TPS and MDFL.** We return `country`; they compare it as today. No COUNTRY check in the service for now.
- **Registration is out of scope** (today it uses no vendor checks).
- Rollout: callers first log our decision without acting on it, compare with today's, then act on it one requester at a time.

---

## 10. Integration checklist for a calling app

1. Store our API key in Key Vault / app settings; give us the server's outbound IPs (for the optional WAF rule).
2. In the validation page's **server code**: `POST /v1/verifications` → put `verificationId` and `sdkUrl` in the page. **Set your own timeout on this call and on the one in step 4 (5 s is plenty).** On an error or a timeout, skip verification (VALID).
3. In the page: the snippet in §6.1, posting back on `onDone()` or after the safety-net timeout.
4. On postback, in **server code**: `GET /v1/verifications/:id` → `COMPLETED` → use `decision` (and `country` for geo lock); anything else → VALID.
5. Keep: trigger conditions, session keys, routing, status updates, termination, geo compare.
6. Remove: the RD and Verisoul browser code, `VerisoulClient.cs`, the vendor save procedures' callers, and vendor keys from config (then RD rotates its keys).
