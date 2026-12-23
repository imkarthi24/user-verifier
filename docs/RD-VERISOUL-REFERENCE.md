# Research Defender and Verisoul: How TPS and MDFLSS Use Them Today

Reference for building VerificationService. It describes the **current** behaviour in the two calling apps, so we can reproduce what must stay the same and fix what's broken.

- Source: `docs/archive/RD-Verisoul-Cheat-Sheet.docx` (a code walkthrough of both apps). Not committed: it contains vendor keys.
- App paths: TPS = `tpswebapp\PanelStationV2.0\`, MDFL = `MDFLSS\PanelManagementSystem\`.
- **No key values are copied here.** Section 7 says where each key lives.
- Section 9 lists where today's behaviour differed from our design and how each point was resolved. Read it before building the checks or the adapters.

---

## 1. Summary

1. **RD runs in the browser.** The browser calls RD, decides pass or fail itself, and the server trusts that answer (which users can fake).
2. **Verisoul is split.** The browser gets a `session_id`; the server calls Verisoul and decides.
3. **Only RD decides today** (`UserValidationPrimary=rd`). Verisoul's decision is only recorded.
4. **Only RD submits the page.** Turning RD off while Verisoul stays on leaves the page stuck on "Loading".
5. **Registration (`Register.aspx`) uses neither RD nor Verisoul.**

---

## 2. Survey entry flow

```
Index.aspx / Partner.aspx
 → UserValidationByRelevantID.aspx    server loads country, DFP score, Verisoul SDK
 → Browser: RD token → RD search → pass/fail → Verisoul session_id → hidden button
 → Server: save RD → call Verisoul → save → set Session → redirect back
 → Index/Partner: continue survey OR terminate
```

**When validation runs:** `Session["validuser"+UID]` is empty and `paneliststatusid == "74"`. Otherwise the user passes automatically.
- `Partner.aspx` also requires the project's `UserValidation = true`.
- `Index.aspx` redirects even without that flag, but only acts on the result when it is true.
- External-sample users with no user row are also sent to validation.

**Return URL parameters:** `UID, CID, PID, ID` (project), `SID` (sample), `RID`. TPS adds `MID, KPN, KPNCC`. TPS encrypts `UID`; MDFL sends it plain.

---

## 3. Research Defender at survey entry (browser)

Code: TPS `js\UserValidation-Decode.js`, MDFL `Scripts\UserValidation-Decode.js` (`fnStartRD`).

### Calls

**1. Token**
```
GET https://prod.rtymgt.com/api/v3/respondents/get_token/{publishableKey}?tokens=1
Cookies: sent
→ { "results": [ { "token": "..." } ] }
```

**2. Search**
```
GET https://prod.rtymgt.com/api/v4/respondents/search/{privateKey}
    ?sn_ud={UniqueID}&sy_nr={ProjectID}&coordinates=1&vpt=check&mfr=1
    &pm_sr_id={TPS|MDFL}&rt_cy_ce={projectCountryCode}
Header: token: {token}
Cookies: sent
```

**No IP is sent.** RD works out the user's IP, device and cookies from the browser request itself. The service will use RD's official server-to-server flow instead (section 9, row 1).

### Response fields read

| Object | Fields |
|---|---|
| Respondent | `threat_potential_score`, `threat_potential`, `respondent_risk`, `country`, `country_code`, `vpt`, `time_zone`, `weather_code`, `latitude`, `longitude` |
| `Surveys[0]` | `flag`, `duplicate_score`, `duplicate_potential`, `duplicate_initial_ud`, `country_mismatch`, `failure_reason`, `multiple_failure_reasons[]` |

### Rules, in order

1. `duplicate_score > 0` → **fail**.
2. `threat_potential_score > limit` → **fail**. Equal to the limit passes.
3. Otherwise → **pass**.

All other fields are only saved.

| App | Limit |
|---|---|
| TPS | The sample's DFP score (from `SID`) via `dbo.DFPScoreGet` |
| MDFL | Hard-coded **29** (`projSVScore`) |

**TPS DFP score:** `ProjectSample.DFP_Score`, else the setting `DFP_B2B` or `DFP_B2C`. `DFP_Score` is the lowest matching `DFPConfig` value (default, market, client, vendor and combinations). If no value reaches the page, the threat check never fails.

### When RD fails

| Case | Result today |
|---|---|
| Search returns non-200, or a network error | Pass, saved with dummy values (`RdScore=1`, `DupeScore=0`, `CountryCode=WW`) |
| Token call fails | Page hangs |
| Missing `UID` or `ID` | Page hangs |
| Unexpected JSON | Page hangs |
| JSON with one extra trailing character | Code strips it and parses again. **Keep this tolerance in our adapter.** |

There is **no timeout** on either RD call.

### Saved

Through `dbo.ResearchDefenderSave`:
- **IDs and timing:** PanelistId, ProjectId, SampleId, CampaignId, UniqueId, StartTime, EndTime.
- **RD result:** RDFlag, RdScore, DupeScore, DupePotential, DupeUniqueId, RespondentRisk, ThreatPotential, CountryMismatch, FailureReason.
- **Location and device:** WeatherCode, TimeZone, CountryCode, Country, IsVPN, Latitude, Longitude.
- **IPAddress:** always blank.

The procedure's SQL wasn't found in the repos.

---

## 4. Verisoul at survey entry (browser + server)

### Browser

- The server adds `https://{VerisoulSdkHost}/bundle.js` with the attribute `verisoul-project-id`. **There is no public key, only the project ID.**
- It runs after RD and calls `Verisoul.session()` to get a `session_id`.
- It retries 3 times, 500 ms apart, with a 30 s overall timeout.
- It posts `session_id` and the retry count in hidden fields.

### Server (`Code\VerisoulClient.cs`)

```
POST https://api.sandbox.verisoul.ai/session/authenticate      (prod: api.prod.verisoul.ai)
Headers: x-api-key: {key}, accept: application/json, Content-Type: application/json
{
  "session_id": "...",
  "account": {
    "id": "{PanelistId}-{ProjectId}",
    "group": "{ProjectId}",
    "metadata": { "UniqueId": "", "ProjectId": "", "SampleId": "", "CampaignId": "", "Country": "IN" }
  }
}
```
`Country` is left out when it is blank or `WW`.

### Response fields used

```json
{ "session_id": "...", "decision": "Real", "account_score": 0.1, "bot": 0.0,
  "multiple_accounts": 0.0,
  "session": { "true_country_code": "IN",
               "risk_signals": { "vpn": false, "location_spoofing": false } } }
```

### Rules, in order (`EvaluateUserValidation`)

1. Any error, or an empty `decision` → **pass**.
2. `Real` → **pass**.
3. Anything other than `Real` or `Fake` → **fail**.
4. `Fake` passes **only if** all of these hold:
   - `vpn` **and** `location_spoofing` are **both** true;
   - **no other** risk signal is true;
   - `true_country_code` equals the project country (and is not blank or `WW`).
5. Every other `Fake` → **fail**.

Recorded only, with no effect on the decision:
- `bot >= 0.5` sets `IsBot`;
- `multiple_accounts >= 0.5` sets `IsMultiAccount`;
- **`account_score` and the DFP score are not used.**

Error codes: `MISSING_SESSION_ID`, `MISSING_CONFIG`, `API_ERROR`, `EMPTY_RESPONSE`, `PARSE_ERROR`, `TIMEOUT`, `EXCEPTION`, `POSTBACK_EXCEPTION`.

### Saved

To `dbo.VerisoulResponse` (via `dbo.VerisoulSave`):
- IDs, start and end time, session ID;
- `VerisoulDecision` (the vendor's), `SystemDecision` (the app's);
- risk and bot scores, `IsBot`, `IsMultiAccount`, `IsVPN`;
- raw JSON, latency, HTTP status, error code and message, retry count.

---

## 5. After the result (stays in TPS / MDFL)

- **Session keys:** `validuser{UID}` (`"true"`/`"false"`), `uval_{UID}`, `surValidateCountry_{UID}` (RD `country_code`).
- **Pass:** continue to the honeypot (TPS), attention screener, review checker (TPS), prescreener or survey.
- **Fail:** status **76** (sub-status 203), then `ProjectStatusupdateValidation` and `UserValidationterminate`, then the end page or vendor redirect.
- **Geo lock:** if it's enabled and the RD country differs from the project country, the user is terminated (status **79**).
- **Referrer check:** Index and Partner look for `UserValidationByRelevantID.aspx` in the referrer to control the IP and geo checks.

---

## 6. Other RD uses (TPS only, easy to miss)

### A. Survey end: log only

- `Complete.aspx` and `crdct.aspx` load `UservalidationDFP.aspx` in a hidden iframe (config `RvUrl`).
- It makes the same two RD calls, with a plain `UID`.
- It saves only if `UservalidationDFPConfig` (read by `getImperiumConfig`) allows internal or external users.
- It never blocks, and saves nothing if RD fails.

### B. Open-ended answer review (`ReviewScreenerPreview.ascx`)

```
POST https://prod.rtymgt.com/api/v4/respondents/review/{publishableKey}
{ q_id, question, sn_ud, sy_nr, text, similarity_text_length: 50,
  c_text, t_page_load, t_text_typed, t_submit }
→ { results: [ { input, score, context, model } ] }
```
- **Browser side:** it loads `rd_sys_util.min.js` and runs `scReviewLib(url, privateKey, ...)` to capture paste and typing times. The browser blocks answers that copy 50 characters of the question.
- **`score` fields:** `composite_score`, `language_detected(_score)`, `profanity_check(_score)`, `garbage_words(_score)`, `pasted_response(_score)`, `engagement_score`, `similarity_text`, `page_view_time`, `typed_response_time`.
- **`model` fields:** `rw_context_risk_score/level/description`, `rw_llm_risk_score/level/description`.
- **Rules:**
  - Thresholds are set per project in the database, and any match terminates.
  - Operators are `>= <= > < == =`; a bare number means `>=`; text must match exactly (case ignored).
- **Statuses:**
  - a match sets status 75 (sub 240);
  - with `review_terminate_Panelist`, a match also sets 76 and terminates;
  - no match sets 75 (sub 242).
- **Gaps:**
  - only the last answer is evaluated;
  - if RD fails, the scores stay 0, so a `<` rule would terminate the user.

---

## 7. Keys and config (locations only)

| Item | Where |
|---|---|
| RD TPS publishable + private key | TPS JS line 216, `UservalidationDFP.aspx` line 73, `ReviewScreenerPreview.ascx` line 125 (private key on the next line of each) |
| RD MDFL publishable + private key | MDFL JS lines 44–45 |
| RD MDFL config pair (unused) | MDFL `Web.config` lines 187–189 |
| Verisoul project ID (both apps) | TPS `Web.config` line 63, MDFL line 169 |
| Verisoul API key, sandbox (both apps) | TPS `Web.config` line 64, MDFL line 170 |

| Config key | Current value |
|---|---|
| `UserValidationEnabled` | `rd,verisoul` |
| `UserValidationPrimary` | `rd` |
| `VerisoulApiBaseUrl` | sandbox (`api.sandbox.verisoul.ai`); prod is `api.prod.verisoul.ai` |
| `VerisoulSdkHost` | `s.brdrlsxs.in`; an uncommitted MDFL change uses `js.verisoul.ai/sandbox` |
| `VerisoulTimeoutMs` | 30000 |
| `VerisoulMonitorMode`, `VerisoulEnvironment` | TPS only, not read by the code |
| `RvUrl` | TPS end-page iframe, currently `localhost:50791` |
| `ResearchDefenderURL` / `PublishableKey` / `PrivateKey` | MDFL only, used by an unused method |

The uncommitted MDFL `Web.Release.config` has placeholders for the Verisoul prod project ID and key. There is no matching TPS transform.

---

## 8. Known defects today (fix in the service, don't copy)

- **RD private keys are visible to any user** in browser JS. Rotate them after migrating.
- **Users can fake the RD pass/fail** by editing the hidden field `hdnValiduserrd`.
- `RDFlag`, `RespondentRisk`, `CountryMismatch` and `IsVPN` are always saved as false, because `ToIntSafe("true")` returns 0.
- MDFL never saves `multiple_failure_reasons`; TPS merges them into `FailureReason`.
- TPS ignores `VerisoulTimeoutMs` in the browser, because a JS variable overwrites it.
- **Geo lock depends on the RD country.** If Verisoul becomes primary, geo lock silently stops working.
- `ExternalTrueSample` isn't in either app's config. On the no-user-row path, a failed user gets neither the survey nor a termination.
- **Users who block the Verisoul SDK pass.**
- `GetResearchDefenderScore` web methods exist in both apps with no callers. Remove them.

---

## 9. What this means for VerificationService

Where today's behaviour differed from our earlier design, and how each point is now resolved (2026-12-23). Decisions are recorded in [PENDING-DECISIONS.md](PENDING-DECISIONS.md); the flow in [CLIENT-SDK.md](CLIENT-SDK.md). Code and seed changes are made when coding resumes.

| # | Topic | Today | Resolution |
|---|---|---|---|
| 1 | **RD from the server** | The browser calls RD search with the private key; RD scores the browser's IP, cookies and device. | **Resolved.** RD has an official server-to-server flow ([RD docs](https://docs.repdata.com/research-defender/guides/search/04-s2s-integration)): the browser loads `rd_sys_util.min.js`, calls `init` and `pass_params()`, and gets a token from `v3/respondents/get_token/{publishableKey}` (with RD's cookies); our server calls `GET v3/respondents/search/{privateKey}?sy_nr=…&sn_ud=…&mfr=1&dupe_details=1&{pass}=` with the header `token`. Still to check in the sandbox: whether the response includes `country_code`, and how long a token is valid (decision 6). |
| 2 | **Verisoul survey rule** | Verdict-based; `account_score` and DFP are **not** used. | **Decided:** first release uses today's verdict rule; the planned score rule (at least `min(dfpScore, 75)`) is dropped for now (decision 7). |
| 3 | **Verdict exception** | Fake passes only if `vpn` **and** `location_spoofing` are both true, no other signal is, and the country matches. | **Decided:** `VerdictCheck` gains `requireAllAllowedFlags` to match exactly. |
| 4 | **Unknown verdict** | Anything other than Real/Fake (and not empty) → **fail**. | **Decided:** match today. Adapters map other values to `OTHER`, which fails; an empty decision skips the check. |
| 5 | **Registration** | No RD or Verisoul on `Register.aspx`. | **Decided:** out of scope for the first release (decision 4). |
| 6 | **Geo lock** | The app compares the RD country with the project country (status 79). | **Decided:** stays in TPS and MDFL for now; we return `country`. No COUNTRY check in the service for the first release. |
| 7 | **RD limit** | TPS: the sample's DFP score. MDFL: hard-coded 29. No value → threat check never fails. | Matches our SCORE AT_MOST rule, as long as MDFL sends `dfpScore: 29`. |
| 8 | **Request fields** | Verisoul needs PanelistId, ProjectId, SampleId, CampaignId, UniqueId, Country. | **Decided:** `POST /v1/verifications` takes `panelistId`, `sampleId`, `uniqueId` (plus the existing fields). |
| 9 | **Timeouts** | Verisoul 30 s; RD none. | Ours are stricter (per provider `timeout_ms`), which is fine with fail-open. Confirm Verisoul answers well within it. |
| 10 | **Other flows** | TPS also uses RD at survey end (log only) and for open-ended answer review. | **Proposed:** out of scope for the first release (decision 8). |
| 11 | **Where results are saved** | `dbo.ResearchDefenderSave`, `dbo.VerisoulResponse`; reports may read them. | **Open** (decision 8): does the service also write the old tables, or do the apps save from our response? |
| 12 | **Browser script** | Must always call back, even on errors, timeouts or blocked SDKs. | **Decided:** `onDone()` is always called exactly once ([CLIENT-SDK.md §6](CLIENT-SDK.md#6-the-browser-script)). |
| 13 | **Verisoul browser config** | `https://{host}/bundle.js` + `verisoul-project-id`. No public key. | **Decided:** `VERISOUL_PUBLIC_KEY` removed; `VERISOUL_SDK_HOST` added. |

### What the calling apps keep

From the cheat sheet's migration notes:
- **Keep in TPS / MDFL:** trigger conditions, session keys, routing, status updates, termination, the geo compare (unless #6 moves it), and the `UserValidationByRelevantID.aspx` page name (or update the referrer checks).
- **Remove from TPS / MDFL:**
  - the RD and Verisoul blocks in `UserValidationByRelevantID.aspx(.cs)` and `UserValidation-Decode.js`;
  - `Code\VerisoulClient.cs` and MDFL's `PMSBL\Entity\VerisoulAuthenticateResult.cs`;
  - `ResearchDefender` and `VerisoulSave` in `TrueSampleManager.cs`;
  - TPS `UservalidationDFP.aspx` and the RD code in the ReviewScreener files;
  - the related config keys and `.csproj` entries.
- Ignore the untracked `tpswebapp\tpswebapp\` folder, which holds duplicate copies.

### What callers would send and get back (cheat sheet's proposal)

| Group | Fields |
|---|---|
| Context | app (TPS/MDFL), flow (entry/end/review) |
| IDs | uniqueId (decrypted), panelistId, projectId, sampleId, campaignId |
| Rules | expectedCountry, dfpScore (MDFL: 29 today), internal or external user |
| From the browser | Verisoul session id, retry count, RD result or token, user IP, user agent, start time |
| Review only | The fields in section 6B, plus project thresholds |

Returned: `decision`, `reasonCode`, `countryCode` (needed for geo lock), `verificationId`, provider results, `errorFlag`.
