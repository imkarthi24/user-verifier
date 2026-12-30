# Admin UI: screens and rules

What the admin UI contains and how it behaves. The build order and finish criteria are in [WORK-PLAN.md, Phase 5](WORK-PLAN.md#phase-5-admin-ui).

**For:** admins who manage the configuration of the whole service ([decision 9](PENDING-DECISIONS.md#9-admin-ui-who-uses-it-and-how-they-sign-in-decided)). Calling teams don't get logins.

**Goal:** add a requester, give it keys and choose its rules, for every country, with no SQL and no deploy.

---

## 1. Screens

| Menu | Screen | What an admin does there |
|---|---|---|
| – | Sign in | Email and password |
| **Requesters** | List | Find a requester; see its flow, whether it is active, and anything missing (no API key, no vendor keys, nothing in ENFORCE) |
| | Add | Code, name, flow, description. Also creates the first API key and the default policies |
| | One requester | Tabs: **Details**, **API keys**, **Vendor keys**, **Policies** |
| **Countries** | List | Add, rename, deactivate |
| **Providers** | List | Timeout, retries, rate limits, on or off everywhere |
| **Admins** | List | Add or deactivate an admin; change your own password |

The start page is the requester list. Policies have no menu item of their own, because every policy belongs to one requester.

---

## 2. Rules for every screen

- **Deactivate, never delete.** Old verifications point at these rows. A policy is switched off with mode `OFF`.
- **Codes are fixed once created** (`requesters.code`, `providers.code`, `countries.iso_code`): callers, adapters, vendor key names and logs use them.
- **The server validates every change**, with the same zod schemas the service uses. Checks in the browser are only for convenience.
- **Every change sets `updated_by`** (and `created_by` on new rows). Screens show who changed a row last, and when. Earlier values are not kept.
- **Changes are not instant**, because of the caches. After saving, the UI says how long it can take:

| Change | Reaches every visitor within |
|---|---|
| Policy, country, provider | 30 s for the decision; about 2 minutes for the browser script |
| API key revoked, requester deactivated | 60 s |
| Vendor keys | 5 minutes |

- **Anything that can switch checks off for real visitors asks for confirmation** and says what will happen (§3–§7).

---

## 3. Requesters

**Fields:** code (`A–Z`, `0–9`, `_`; up to 32), name, flow (`SURVEY` or `REGISTRATION`), description, active.

- **The flow is fixed once created.** It decides which fields the caller must send and which rules make sense.
- **Adding** creates the requester, its first API key and its `ZZ` policies in one transaction. Without policies nothing would be verified. They start from the standard checks for the flow (§6), in `SHADOW`.
- **After adding**, the page lists what is left: copy the API key, set the vendor keys, review the policies, and switch a provider to `ENFORCE` when ready.
- **Deactivating** makes all its API keys stop working. The caller then lets every visitor through unchecked; the confirmation says so.

---

## 4. API keys (tab)

**Shown per key:** first 8 characters, created (when, by whom), last used, expires, state (active, expiring, expired, revoked).

| Action | What happens |
|---|---|
| **Create** | A new key, with an optional expiry date |
| **Regenerate** | A new key; the old one keeps working for an overlap the admin picks: none, 1 day, **7 days** (default) or 30 days. "None" is for a leaked key |
| **Revoke** | The key stops working. The confirmation shows when it was last used |

- The full key is shown **once**, with a copy button. We store only its hash, so nobody can look it up later.
- Revoking the last working key warns that the requester can't create verifications any more.

---

## 5. Vendor keys (tab)

One card per provider, with the fields that provider needs:

| Provider | Public (shown) | Secret (never shown again) |
|---|---|---|
| Verisoul | Project ID | API key |
| Research Defender | Publishable key | Private key |

- **State:** set, missing, or can't be read. A missing key means that provider is skipped for this requester (`NO_CREDENTIALS`) and the visitor passes.
- **Replace** asks for all fields of that vendor together, so a public and a secret value from different accounts can't be mixed by accident.
- Saved to **Azure Key Vault**, never to our database and never to a log.
- **On a developer machine** (no `KEY_VAULT_URL`) the keys come from `.env`. The tab then shows the state only and says where to change them.
- Each provider's fields are declared next to its adapter, so a new provider gets its card without UI work.

---

## 6. Policies (tab)

A grid for one requester. Countries without a row of their own use the default, `ZZ`:

```
 TPSWEB · Policies                                     [+ Add country policy]

 Country          Research Defender            Verisoul
 ---------------  ---------------------------  -------------------------
 Default (ZZ)     ENFORCE                      SHADOW
                  Duplicate · Score ≤ caller   Verdict
 India (IN)       (default)                    ENFORCE  own rule
                                               Score ≤ 25
 United States    (default)                    (default)
```

**Editing one cell:** the mode, the checks in order, and for each check a small form. No raw JSON.

| Check | In words | Fields |
|---|---|---|
| Score | "Pass if the score is at most / at least the limit" | Direction; our own limit (0–100, optional). The lower of our limit and the caller's `dfpScore` is used; with neither, the check is skipped |
| Duplicate | "Fail if the vendor saw this visitor before" | None |
| Verdict | "Real passes; Fake fails unless only the allowed warnings were raised" | Allowed warnings; all of them needed; country must match |
| Country | "Fail if the visitor is in another country" | Always, or only when the caller asks for geo lock |

- **Only checks that the provider can answer are offered.** For example, Research Defender gives no verdict, so a Verdict check there would never run.
- **Add country policy** copies the default row, checks included. **Back to default** removes the country's own rule from use. This is the one place where a row is deleted: a policy row holds only settings, and nothing refers to it.
- **Same rule elsewhere:** the editor lists other policies of this provider with the same checks and offers to change them too. There are no shared defaults, so otherwise a rule change is easy to miss somewhere.
- **Confirmation with before and after** for every change to or from `ENFORCE`, and for every rule change on a policy in `ENFORCE`. It says in words what changes for visitors.
- **Warning** when a requester and country end up with nothing in `ENFORCE`: every visitor passes.
- **Two admins at once:** a save is refused if the policy changed after the page was opened (`version`).
- **Standard checks** for a requester's first policies are the ones in [CLIENT-SDK.md §9](CLIENT-SDK.md#9-rules-for-the-first-release).

---

## 7. Countries, providers, admins

**Countries**
- Add from the ISO list (code and name filled in), rename, deactivate.
- A country that isn't in the list still works: it uses the `ZZ` policies. Add one only to give it its own policy or to block it.
- **Deactivating blocks the country:** requests for it get a `400`, so the caller lets those visitors through unchecked. The confirmation says so. `ZZ` can't be deactivated.

**Providers**
- Edit the name, timeout, retries and rate limits (none, one or several, e.g. per minute and per day). Turn a provider off everywhere.
- The timeout is limited so that the longest wait (timeout × tries) stays within the browser script's 15 s.
- **A new vendor needs code first** (adapter and browser loader). The UI only offers providers whose adapter exists and that have no row yet.
- Shared vendor settings (URLs, environment) stay in env variables.

**Admins**
- Add an admin with a first password, deactivate one, change your own password.
- The last active admin can't be deactivated.

---

## 8. How it is built

| Topic | Choice | Why |
|---|---|---|
| Where | Same app, under `/admin` | One deploy; it reuses the service's schemas, checks and key generation |
| Pages | Next.js server components; forms post to Server Actions | No separate admin API to build and protect. Next.js compares `Origin` with the host, which blocks other sites |
| Layers | Page or action → admin service → admin repository | The same layering as the service. Nothing in `src/server` imports Next.js |
| Look | CSS Modules and a few shared components; no UI library | A handful of tables and forms doesn't justify one |
| Session | Signed cookie (`HttpOnly`, `Secure`, `SameSite=Lax`), 8 hours | No session table. It carries a fingerprint of the password hash, so a password change ends every session |
| Passwords | scrypt (`node:crypto`) | Built in, slow and salted |
| Vault access | A separate writer behind an interface; the app's identity gets *Key Vault Secrets Officer* | The service itself only ever reads |

Every page **and every action** checks the session on the server; hiding a button is not protection.

New env variables: `SESSION_SECRET`, and `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (the same value for every instance).

**Not included:** browsing verifications, reports, change history, "forgot password" emails, roles other than `ADMIN`, logins for calling teams.
