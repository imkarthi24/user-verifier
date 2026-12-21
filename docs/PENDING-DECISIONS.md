# Pending Decisions

Decisions that are still open. Each one says what it blocks, what we know, and the options. When a decision is made, record the answer here and update the affected documents.

| # | Decision | Priority | Blocks |
|---|---|---|---|
| 1 | [Browser SDK delivery and spam protection](#1-browser-sdk-delivery-and-spam-protection) | **High** | Phase 3, parts of Phase 2 and 4 |
| 2 | [What callers do when `/v1/verify` fails](#2-what-callers-do-when-v1verify-fails) | High | Phase 5 |
| 3 | [Unknown market: 400 or use `ZZ`](#3-unknown-market-400-or-use-zz) | Medium | Phase 1C |
| 4 | [Default policy for registration requesters](#4-default-policy-for-registration-requesters) | Medium | Phase 4 |
| 5 | [Smaller simplifications](#5-smaller-simplifications) | Low | Phase 1B |

---

## 1. Browser SDK delivery and spam protection

**Priority: high.** This changes the API contract (`/v1/verify` body), adds endpoints, and decides how Phase 3 is built. Settle it before Phase 3 starts and before the API contract is agreed with the caller teams.

### Agreed direction

The caller does **not** know which providers are in use. Our server decides:

1. The caller's page includes one script from us, for example `<script async src="https://<service>/v1/sdk.js?requester=TPSWEB&market=US">`.
2. Our server resolves the policy for that requester and market and returns JavaScript that loads only the vendor SDKs needed, with their browser config.
3. The script collects the vendor tokens and turns them into one `sessionId`.
4. The caller's backend sends `sessionId` (not one token per provider) to `/v1/verify`.

This replaces the earlier design, where the page fetched `/v1/client/config` and the caller passed `tokens: { verisoul: ..., research_defender: ... }`.

### Constraints we know

- **No CDN and no reverse proxy** will sit in front of the service. All spam protection has to be inside the app.
- `/v1/sdk.js` and the session endpoint are public (no API key), so they can be requested by anyone, as often as they like.
- **Verisoul's browser SDK has no public key**, only a project ID. The code currently assumes a `VERISOUL_PUBLIC_KEY` (`config/env.ts`, `.env.example`, DB-SCHEMA env list); that must be removed.
- Whether Research Defender's browser key can be restricted to certain domains is unknown.

### Proposed protections (not yet agreed)

| Layer | What |
|---|---|
| Cached script | One built script per requester and market, held in memory and rebuilt every 30–60 s; one rebuild at a time; keep serving the last good copy if the DB is down; `ETag` and `Cache-Control: public, max-age=300`. No DB access and no writes per request. |
| Input checks | Strict format check, then an in-memory list of active requesters and markets; unknown pairs rejected without touching the DB. |
| Per-IP limits | In-memory fixed-window counters with a size cap (oldest entries dropped), e.g. 60/min for `sdk.js`, 10/min for sessions; `429` with `Retry-After`. |
| Load shedding | When the event loop is overloaded, public endpoints return `503` quickly so `/v1/verify` keeps working. |
| Request limits | Session endpoint rejects bodies over about 8 KB; caps on the number and size of tokens; server timeouts for slow connections; spam counted, not logged line by line. |
| Session id | **Self-contained** (recommended): `POST /v1/sessions` encrypts tokens, requester, market and expiry into the id and writes nothing to the DB. Alternative: store sessions in a table with expiry. |
| Value gate | Only `/v1/verify` (API key) calls vendors. Add a per-requester rate limit there, and replay protection (hash of each vendor token; reuse = `DUPLICATE`). |
| Vendor side | Reject Verisoul sessions that are too old or (if Verisoul returns it) from a domain the requester doesn't allow. Load the script only on pages that need verification. |
| Outage behaviour | Callers load `sdk.js` with `async` and a time limit, and treat a failed `/v1/verify` as VALID. Run at least 2 instances. |

### Open questions

1. **Where will the service run, and what handles HTTPS** (cloud load balancer, Kubernetes ingress, or Node itself)? This decides how we get the visitor's real IP. With nothing in front, `X-Forwarded-For` is set by the client and can be faked, so the per-IP limit must use the connection's IP (possibly via a small custom server file).
2. **Self-contained session id or stored sessions?** The self-contained id needs the page to wait (up to about 3 s) for vendor tokens before it gets the id; stored sessions allow tokens to arrive later but add a public endpoint that writes to the DB. The self-contained id is also longer (about 1–2 KB), so caller fields must accept that.
3. **Is the market always known when the page loads the script?** The proposal assumes it is passed in the URL.
4. **Questions for Verisoul:** do they bill per browser session or per server-side lookup; can a project be restricted to domains; does the session API return a creation time and page URL/domain; how long is a session id valid?
5. **Question for Research Defender:** can the browser key be restricted to domains, and does RD support a server-side lookup with a browser token?

### What changes once decided

- New `docs/CLIENT-SDK.md` with the final design.
- `/v1/verify` body: `sessionId` replaces `tokens` (`application/schemas.ts`, `domain/types.ts`, developer guide, class architecture).
- `/v1/client/config` and `ClientConfigService` are replaced by `/v1/sdk.js` and a script builder; each provider gains a browser loader next to its adapter.
- New `POST /v1/sessions`; DB-SCHEMA changes only if sessions are stored.
- Work plan Phase 3 rewritten; per-IP limiter and load shedding added to Phase 4.

---

## 2. What callers do when `/v1/verify` fails

On a non-200 response (401, 400, 500) or a timeout, should the caller treat the respondent as VALID (fail-open)? Decision 1's outage plan depends on "yes". This must be agreed with the caller teams and written into the API contract.

## 3. Unknown market: 400 or use `ZZ`

Today an unknown or inactive market returns 400 (`UnknownMarketError`). The alternative is to quietly use the `ZZ` default policy. The 400 keeps data clean but relies on decision 2 so it never blocks a respondent.

## 4. Default policy for registration requesters

`db/seed.sql` sets registration requesters to Verisoul ENFORCE and Research Defender OFF (RD has no registration checks, so RD ENFORCE would always pass). Marked `CONFIRM`: the business needs to confirm before go-live.

## 5. Smaller simplifications

- Replace the rolling-window `CircuitBreaker` with a simpler "N failures in a row" version.
- Lower the default provider timeout to 3000 ms.
- Drop `providers.on_error` (only VALID should ever be used, so fail-open could be hard-coded).
