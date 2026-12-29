# Pending Decisions

Open decisions, and decisions made recently with their outcome. Each entry says what it affects. When a decision is made, record the answer here and update the affected documents.

## Open

| # | Decision | Priority | Blocks |
|---|---|---|---|
| 2 | [What callers do when we fail or have no result](#2-what-callers-do-when-we-fail-or-have-no-result) | **High** | Phase 6 (rollout) |
| 6 | [Questions for callers, vendors and Azure](#6-questions-for-callers-vendors-and-azure) | **High** | Tasks 3a, 3b, 5a; Phase 6 |
| 8 | [Old reporting tables and other RD flows](#8-old-reporting-tables-and-other-rd-flows) | Medium | Phase 6 (rollout) |
| 5 | [Smaller simplifications](#5-smaller-simplifications) | Low | Nothing |

## Decided

| # | Decision | Decided | Outcome |
|---|---|---|---|
| 1 | [Browser SDK and verification flow](#1-browser-sdk-and-verification-flow-decided) | 2026-12-23 | Caller server registers the verification; our script calls `/v1/verify`; caller server reads the result. Full design: [CLIENT-SDK.md](CLIENT-SDK.md) |
| 3 | [Unknown market: 400 or use `ZZ`](#3-unknown-market-400-or-use-zz-decided) | 2026-12-24 | Use the `ZZ` policies; 400 only for a deactivated market |
| 4 | [Registration requesters](#4-registration-requesters-decided) | 2026-12-23 | Out of scope for the first release |
| 9 | [Admin UI: who uses it, and how they sign in](#9-admin-ui-who-uses-it-and-how-they-sign-in-decided) | 2026-12-23 | Admins who manage all configuration; sign-in with the `users` table; no change history |
| 10 | [Which Verisoul API](#10-which-verisoul-api-decided) | 2026-12-28 | Keep `/session/authenticate` for now. **It stops working after 2027-03-31** |
| 11 | [Vendor keys per requester](#11-vendor-keys-per-requester-decided) | 2026-12-28 | Each requester's keys in Azure Key Vault; rate limits shared by all requesters |
| 7 | [Rules for the first release](#7-rules-for-the-first-release-decided) | 2026-12-23 | Match today's behaviour exactly |

---

## 1. Browser SDK and verification flow (decided)

**Decided 2026-12-23.** Full design in [CLIENT-SDK.md](CLIENT-SDK.md).

1. The caller's **server** calls `POST /v1/verifications` with our API key and the inputs (market, project, panelist, sample, DFP score, expected country, geo lock). We save it as `PENDING` and return a `verificationId` and the script URL.
2. The page includes `<script src="/v1/sdk.js?requester=…&market=…">`. The script is built from policy, contains only the loaders for the providers needed, and is cached at Azure Front Door.
3. **Our script** collects the vendor tokens and calls `POST /v1/verify { verificationId, tokens }`. The id works once and expires in about 5 minutes. Our server calls the vendors server to server and saves the decision. The browser never sees the decision.
4. The caller's **server** reads the decision with `GET /v1/verifications/:id` (our API key).

Why this design:
- Users can't change the inputs (they come from the caller's server) or fake the result (the browser never sees it).
- No signed tickets or crypto code for callers; the existing API key protects the server-to-server calls, and a one-use id protects the browser call.
- Spam can't reach the vendors without a real `PENDING` id; `sdk.js` is served from the Front Door cache.
- We see the visitor's real IP (`X-Azure-ClientIP`) and user agent directly.

Options considered and rejected:
- **Caller passes one token per provider to `/v1/verify`** (the original design): the caller would have to know which providers are in use.
- **Script returns a session id; caller's server calls `/v1/verify`**: works, but adds a public session endpoint and passes tokens through the caller.
- **Our script calls `/v1/verify` with inputs from the browser**: users could edit `dfpScore` or `geoLock`. Would need signed tickets from the callers.

Facts that shaped it:
- **Hosting:** Azure Front Door (CDN + WAF) in front of Azure App Service. (An earlier note here said there would be no CDN or proxy; that was wrong.)
- **Research Defender supports server-to-server search** ([RD docs](https://docs.repdata.com/research-defender/guides/search/04-s2s-integration)): the browser gets a token with the publishable key; our server calls the v3 search with the private key and the `token` header.
- **Verisoul's browser SDK has no public key**, only a project ID.

---

## 2. What callers do when we fail or have no result

The design assumes callers treat **anything other than `COMPLETED`** (`PENDING`, `PROCESSING`, `EXPIRED`, an error, a timeout, or a failed `POST /v1/verifications`) as **VALID** (fail-open). This must be agreed with the TPS and MDFL teams and written into the integration guide.

## 3. Unknown market: 400 or use `ZZ` (decided)

**Decided 2026-12-24:** a market that isn't in `countries` uses the requester's `ZZ` policies, so those visitors are still checked. With a 400 the caller would skip verification, so forgetting to add a country would quietly turn off fraud checks there.

- A market that **is** in `countries` but was deactivated still gives 400 (`UNKNOWN_MARKET`).
- The request is saved with `ZZ` as its country. The real market is only in the logs, including a warning each time such a policy is loaded.

## 4. Registration requesters (decided)

**Decided 2026-12-23: out of scope for the first release.** Today `Register.aspx` uses no vendor checks, so adding them would be new behaviour. The seed's registration requesters and their policies (Verisoul ENFORCE) are to be removed or set to OFF when the seed is next changed.

## 5. Smaller simplifications

- Replace the rolling-window `CircuitBreaker` with a simpler "N failures in a row" version. (Task 2b built the rolling window as specified; swapping it later only touches `circuit-breaker.ts` and its tests.)
- Lower the default provider timeout to 3000 ms.
- Drop `providers.on_error` (only VALID should ever be used, so fail-open could be hard-coded).

## 6. Questions for callers, vendors and Azure

| Question | Ask | Blocks |
|---|---|---|
| Can TPS and MDFL make one server call (`POST /v1/verifications`) before showing the validation page? | TPS / MDFL teams | Phase 6 |
| Callers' page origins (for `allowed_origins`) and server outbound IPs (for the optional WAF rule) | TPS / MDFL teams | Task 5a |
| Do RD v3 search responses include `country_code` (needed for geo lock)? RD documents it for v4 only. (Answered by RD's docs: a token works **once**.) | RD (or staging) | Finishing 3b |
| Does Verisoul bill per browser session or per server-side lookup? Can a project be restricted to domains? (Answered by their docs: a session can be scored for 48 hours.) | Verisoul | Phase 6 |
| Front Door tier (Premium is needed for WAF bot rules) | Azure / ops | Task 5a |

## 7. Rules for the first release (decided)

**Decided 2026-12-23: match today's behaviour exactly**, so SHADOW comparisons are like-for-like. Details in [CLIENT-SDK.md §9](CLIENT-SDK.md#9-rules-for-the-first-release) and [RD-VERISOUL-REFERENCE.md §9](RD-VERISOUL-REFERENCE.md#9-what-this-means-for-verificationservice).

- RD **ENFORCE**: duplicate, then threat score at most `dfpScore` (equal passes).
- Verisoul **SHADOW**: today's verdict rule (Fake passes only if `vpn` **and** `location_spoofing` are both true, no other signal, country matches). The planned score rule (at least `min(dfpScore, 75)`) is dropped for now.
- **Geo lock stays in TPS and MDFL**; we return `country`.
- Registration out of scope (decision 4).

Code and seed changes this implies (when coding resumes): `VerdictCheck` gains a "require all allowed flags" option and treats an unknown verdict as failing; the seed's Verisoul SURVEY check becomes VERDICT (done in 3a); the RD COUNTRY check row is removed.

## 8. Old reporting tables and other RD flows

From [RD-VERISOUL-REFERENCE.md §9](RD-VERISOUL-REFERENCE.md#9-what-this-means-for-verificationservice), rows 10 and 11:

- **Old tables.** TPS and MDFL save vendor results to `dbo.ResearchDefenderSave` and `dbo.VerisoulResponse`, and reports may read them. Options: (a) the apps keep writing those tables from our `GET /v1/verifications/:id` response; (b) reports move to our database; (c) the service writes the old tables too (not recommended: it ties us to their schema). Needs input from whoever owns the reports.
- **Other RD flows** (TPS only): RD at survey end (log only, hidden iframe) and RD's open-ended answer review. **Proposed:** out of scope for the first release; they keep working as today until moved. Note: they also use the exposed RD keys, so the key rotation must wait for them too, or they must move first.

## 9. Admin UI: who uses it, and how they sign in (decided)

**Decided 2026-12-23**, for Phase 7 in [WORK-PLAN.md](WORK-PLAN.md#phase-7-admin-ui):

- **Who:** an admin who manages the configuration of the whole service. Access is not split by requester, and the calling teams don't get logins.
- **Sign-in:** email and password, using the existing `users` table.
- **Change history:** not needed. The audit columns show who last changed a row, and when; earlier values are not kept. `policy_snapshot` on each verification still shows which modes were in effect at the time.

## 10. Which Verisoul API (decided)

**Decided 2026-12-28: keep using `POST /session/authenticate`**, the API the calling apps use today, so results are like-for-like.

- **Deadline:** Verisoul supports this API [until 31 March 2027](https://docs.verisoul.ai/integration/migration). After that every call fails, and with fail-open every respondent passes the Verisoul check. The adapter must move to `POST /v1/predict/user` (host `api.verisoul.com`) before then.
- **Effort:** the change stays inside `providers/verisoul/` plus `VERISOUL_API_URL`. API keys and project IDs stay the same, and v1 accepts sessions from the current script tag.
- **What needs care:** v1 has no true/false risk signals, only scores and different signal names, so the verdict rule (`vpn` and `location_spoofing`, nothing else) needs a cut-off. Compare both APIs on the same sessions first.

## 11. Vendor keys per requester (decided)

**Decided 2026-12-28.** Each requester has its own Verisoul and RD keys, stored in **Azure Key Vault**: one secret per provider and requester. Details in [DB-SCHEMA.md §3.B](DB-SCHEMA.md#b-configuration).

- **Rate limits stay shared:** the 250,000 per day for Verisoul is the total across all requesters. We stop at 240,000, because a retry is a second call but is counted once. Our day starts at 00:00 UTC; **ask Verisoul when theirs resets**.
- **Not chosen:** one env variable per requester (every new requester needs a deploy), and encrypted keys in our database.
- **To check with the vendors, if it matters:** with separate accounts, a vendor may not recognise the same person across two requesters.
