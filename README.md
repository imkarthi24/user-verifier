# VerificationService

One shared service that checks whether a survey or registration request is genuine, using pluggable providers (Verisoul, Research Defender, …). Callers send one request and get back `VALID` or `INVALID`.

Read these first, in this order:
1. [docs/README.md](docs/README.md): how the service works, how the code is organised, the plan
2. [docs/CLIENT-SDK.md](docs/CLIENT-SDK.md): the verification flow (caller server → our browser script → result), Azure setup
3. [docs/WORK-PLAN.md](docs/WORK-PLAN.md): the phases still to build and when each is finished
4. [docs/CLASS-ARCHITECTURE.md](docs/CLASS-ARCHITECTURE.md): every class, its contract and its tests
5. [docs/DB-SCHEMA.md](docs/DB-SCHEMA.md): the 11 tables and why they look like this
6. [docs/PENDING-DECISIONS.md](docs/PENDING-DECISIONS.md): open questions and recent decisions
7. [docs/RD-VERISOUL-REFERENCE.md](docs/RD-VERISOUL-REFERENCE.md): how TPS and MDFL use the vendors today

## Run it locally

Prerequisites: Node 22.18+, Docker.

```bash
npm install
cp .env.example .env          # dummy provider values are fine until you have sandbox keys
docker compose up -d          # MySQL 8.4 on localhost:3306
npm run db:up                 # apply migrations (dbmate)
npm run db:seed               # providers, today's rules, requesters, default policies
npm run key:create -- TPSWEB  # an API key for local calls; printed once
npm run dev                   # http://localhost:3000
curl localhost:3000/health
```

Startup refuses to run if the env is invalid, the DB is unreachable, or an active provider has no adapter. That's deliberate.

## Scripts

| Command | What it does |
|---|---|
| `npm run check` | typecheck + lint + unit tests. **Run before every PR.** |
| `npm test` / `npm run test:watch` | Unit tests (no DB) |
| `npm run test:integration` | Tests in `tests/integration/` against the docker MySQL |
| `npm run db:new -- <name>` | New migration file. Never edit a migration that has run anywhere. |
| `npm run sdk:test-page` | A page that acts as a calling app, to try the whole flow in a browser. Needs the service running and `TEST_PAGE_API_KEY`. |
| `npm run build` / `npm start` | Production build, in `.next/standalone` / run it. The build never contains `.env`: a deployment gets its settings from real environment variables. |

## Where things are

```
src/app/                HTTP routes only (thin; ≤ ~20 lines each)
src/server/application/ VerificationService (the pipeline), auth, the browser script, request schemas
src/server/domain/      Policy, Orchestrator, verifier (BaseVerifier, circuit breaker), providers (adapters), DecisionEngine + checks
src/server/repositories/ ConfigRepository, VerificationRepository, MySqlRateLimiter: ALL SQL lives here
src/server/db/          mysql2 pool + withTransaction
src/server/clients/     HttpClient (outbound calls to vendors)
src/server/config/      env.ts: the only reader of process.env
src/server/logging/     Logger interface + pino implementation
src/server/sdk/         The browser script's runtime (plain JavaScript as text)
src/server/shared/      Clock, ids, cache, errors
src/server/container.ts The only place objects are created and wired
db/migrations/          Schema (dbmate)        db/seed.sql   Seed data
```

Lint enforces the architecture rules: nothing in `src/server` imports `next`; only `db/` and `repositories/` may import `mysql2`; domain code may not use the pool; file and folder names are kebab-case.

## What's done and what's open

Phases 1 and 2, the rate limiter and storage (3c), the server endpoints (4a) and the browser script (4b) are done. A caller's server creates a verification (`POST /v1/verifications`), the browser completes it (`GET /v1/sdk.js`, then `POST /v1/verify`), and the caller's server reads the result (`GET /v1/verifications/:id`). Research Defender still has to be confirmed with real responses. Next is the admin UI (Phase 5, [docs/ADMIN-UI.md](docs/ADMIN-UI.md)). The rules for the first release are set there too, instead of in the seed data (4c).

The phases still to build, and when each one is finished, are in [docs/WORK-PLAN.md](docs/WORK-PLAN.md).

## Rules of thumb

- A provider adapter **never throws**: failures come back as `ERROR` / `TIMEOUT` / `SKIPPED`, and they never block a respondent (fail-open).
- The `DecisionEngine` and checks are **pure**: no DB, no clock. Test them exhaustively.
- SQL uses `?` placeholders only. Never concatenate SQL strings.
- Never log tokens, API keys or IPs. Never prefix an env var with `NEXT_PUBLIC_`.
- Only `src/server/config/env.ts` reads `process.env`.
- File and folder names are **kebab-case** (`score-check.ts`, `verification-service.test.ts`); the class inside stays PascalCase (`ScoreCheck`). Lint enforces this. Windows ignores case in file names, so `Logger.ts` and `logger.ts` would overwrite each other.
