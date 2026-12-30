# FocusGuard

Goal-aware focus sessions with an optional AI study assistant.

A user defines **what they want to accomplish**, commits to a period of work, and FocusGuard protects that commitment by judging pages against the goal instead of blocking domains blindly.

The working product name is **FocusGuard**; it is configurable and not a permanently approved brand.

> **AI advises, the deterministic policy engine decides.** The browser extension enforces locally and keeps working offline, without the backend or the AI provider.

---

## Table of contents

- [What is in this repository](#what-is-in-this-repository)
- [Feature overview](#feature-overview)
  - [Core focus sessions](#core-focus-sessions)
  - [Study Focus Mode (AI)](#study-focus-mode-ai)
- [Technology](#technology)
- [Repository layout](#repository-layout)
- [Prerequisites](#prerequisites)
- [Quick start](#quick-start)
- [Loading the extension](#loading-the-extension)
- [Environment variables](#environment-variables)
- [AI / classifier configuration](#ai--classifier-configuration)
  - [Providers](#providers)
  - [Running with Ollama (local, free)](#running-with-ollama-local-free)
  - [Heuristic fallback](#heuristic-fallback)
- [Database and migrations](#database-and-migrations)
- [API surface](#api-surface)
- [Architecture](#architecture)
- [Extension internals](#extension-internals)
- [Security model](#security-model)
- [Privacy model](#privacy-model)
- [Testing and evaluation](#testing-and-evaluation)
- [Scripts reference](#scripts-reference)
- [Documentation](#documentation)
- [Honest limitations](#honest-limitations)

---

## What is in this repository

FocusGuard is a **pnpm monorepo** with three deployable apps, four shared packages and one evaluation harness.

| Project | Package | Purpose |
|---|---|---|
| [`apps/extension`](apps/extension) | `@focusguard/extension` | Chrome/Edge Manifest V3 extension. Owns local enforcement: DNR rules, navigation classification, block page, countdown, emergency release, offline queue, heartbeats. |
| [`apps/web`](apps/web) | `@focusguard/web` | Next.js (App Router) dashboard: auth, goals, restrictions, guided session creation, active session, history, summaries, analytics, settings, data export/deletion, and the Study Focus Mode wizard. |
| [`apps/backend`](apps/backend) | `@focusguard/backend` | NestJS modular monolith: auth, devices, goals, restrictions, sessions, Ed25519 policy signing, classification, study AI, events, analytics, account, flags, health. |
| [`packages/contracts`](packages/contracts) | `@focusguard/contracts` | Shared Zod schemas and types used by all three apps. |
| [`packages/policy-schema`](packages/policy-schema) | `@focusguard/policy-schema` | Signed policy/release schemas, canonical JSON, Ed25519 sign/verify. |
| [`packages/policy-engine`](packages/policy-engine) | `@focusguard/policy-engine` | Pure, deterministic `evaluateActivity(policy, now, activity)` decision function. |
| [`packages/test-fixtures`](packages/test-fixtures) | `@focusguard/test-fixtures` | Shared policy test vectors. |
| [`ai/eval`](ai/eval) | `@focusguard/ai-eval` | Labelled classifier evaluation harness (metrics, not marketing claims). |

---

## Feature overview

### Core focus sessions

- Goals and manual restrictions (domains plus four categories: **social media, games, streaming, shopping**).
- Sessions are **prepared**, **previewed**, then **committed**. The backend issues a signed Ed25519 policy with a server-controlled end time.
- Fixed decision priority: essential browser functions → manual rules → locked session rules → AI classification → uncertainty.
- A manual block is never reopened by AI during an active session.
- Uncertain/unavailable classification **allows** the page and prompts; it never blocks on a guess.
- Strict sessions cannot be paused, shortened, edited, or moved; early exit requires a reason, a cooldown, and a **signed** server release.
- Offline sessions continue enforcing from the locally stored, verified policy. Events queue and upload later.
- Enforcement health is reported honestly: `ok` only when the policy verified and rules are installed.
- Analytics are labelled **behavioural indicators**, never a productivity score.

### Study Focus Mode (AI)

A guided, four-step wizard at [`/study`](apps/web/src/app/study/page.tsx) that turns a plain-language study objective into an enforceable focus session. It is **additive** — it reuses the existing goal / session / policy pipeline rather than introducing a parallel enforcement path.

1. **Describe** — the user writes what they want to accomplish in natural language (10–4000 chars), optionally with subject, topic, deadline and priority.
2. **Understand** — `POST /study/understanding` extracts a strict structured understanding: `subject`, `topic`, `learningObjectives`, `deadlineAt`, `priority`, `expectedOutcomes`, `relevantCategories`, `recommendedRestrictions`, `potentialDistractions`.
3. **Strategize** — `POST /study/strategy` produces a deadline-aware plan: `summary`, `activities`, `milestones`, `resources`, `focusSessionMinutes`, `sessionsPerDay`, `suggestedBreakMinutes`, `recommendedRestrictions`, `expectedOutcomes`, `warnings`, `deadlineAware`.
4. **Prepare & commit** — `POST /study/sessions/prepare` creates a `configuring` session and preview; the user then commits through the **same** signed-policy path as any other session.

Study-specific session options:

- **Completion modes** — `fixed_duration` (ends exactly at the committed end time), `task_completion` (ends when the user reports the objective done, force-ended at a maximum), `combined` (requires at least half the committed time **and** the objective reported done, capped by the maximum).
- **Session-scoped restrictions** — AI-recommended restrictions approved by the user are baked into the signed policy and **expire with the session**; they are never added to the account's standing restriction list.
- **Objective storage** — an understanding can be saved as a reusable *study objective* (a goal plus study metadata) and listed later via `GET /study/objectives`.
- **Report & history** — `GET /study/sessions/:id/report` and `GET /study/history` return focused time, blocks, overrides, uncertain decisions, top blocked domains and completion status.

**Provenance is always honest.** Every AI response carries `modelVersion`, `source` (`llm` or `heuristic`) and `degraded`. When no LLM is configured, or the model fails or returns output that fails strict validation, a deterministic heuristic produces the result and the response is flagged `degraded: true` with `source: "heuristic"`. The heuristic never claims to be a model.

---

## Technology

TypeScript (strict) · Chrome Manifest V3 · NestJS 11 · Next.js (App Router) · PostgreSQL 17 · Drizzle ORM · Zod · Ed25519 (tweetnacl) · pnpm workspace · tsx · Vitest 2 · Docker · GitHub Actions.

- **Backend** — NestJS modular monolith, `tsx watch` in dev, `tsc` build for production. Heavy use of explicit `@Inject(...)` (see the dependency-injection note under [Testing and evaluation](#testing-and-evaluation)).
- **Web** — Next.js App Router, client-rendered app shell with token refresh. Styling is **plain CSS** via [`globals.css`](apps/web/src/app/globals.css) (no Tailwind).
- **Extension** — MV3, bundled with esbuild ([`build.mjs`](apps/extension/build.mjs)).
- **Database** — PostgreSQL with Drizzle ORM + `drizzle-kit`; hand-written hardening SQL (triggers, partial indexes, CHECKs) alongside generated migrations.

---

## Repository layout

```text
Focus-platform/
├─ apps/
│  ├─ backend/                 # NestJS API
│  │  ├─ drizzle/              # SQL migrations (0000–0007) + meta journal
│  │  ├─ src/
│  │  │  ├─ common/            # guards, interceptors, filters, pipes, audit, rate limit
│  │  │  ├─ config/            # env loading (CONFIG token, AppConfig)
│  │  │  ├─ db/                # schema, migrate, seed, db.module
│  │  │  ├─ modules/           # account analytics auth classification devices
│  │  │  │                     # events flags goals health restrictions sessions
│  │  │  │                     # study summaries
│  │  │  └─ ops/               # kill-switch CLI
│  │  └─ Dockerfile
│  ├─ web/                     # Next.js dashboard
│  │  ├─ src/app/              # goals history login register restrictions
│  │  │                        # sessions/[id] sessions/new settings study
│  │  ├─ src/components/       # countdown, site-header
│  │  ├─ src/lib/              # api, auth, require-auth
│  │  └─ Dockerfile
│  └─ extension/               # MV3 extension
│     ├─ manifest.json
│     ├─ build.mjs
│     └─ src/
│        ├─ background/        # classifier-client, event-queue, heartbeat, rules,
│        │                     # session-api, session-store, index
│        ├─ block/             # block page (html/css/ts)
│        ├─ content/           # page signal extraction
│        ├─ popup/             # session control popup
│        └─ shared/            # api, block-context, config, messages,
│                              # storage, storage-keys, time, types
├─ packages/
│  ├─ contracts/src/           # account analytics auth categories classification
│  │                           # devices domain errors events goals index
│  │                           # restrictions sessions study task-plans
│  ├─ policy-engine/src/       # evaluateActivity + tests
│  ├─ policy-schema/src/       # canonical, encoding, policy, sign, verify
│  └─ test-fixtures/src/
├─ ai/eval/src/                # dataset.ts, run.ts
├─ docs/                       # architecture, api, database, security,
│                              # development, privacy, decisions/
├─ scripts/generate-keys.mjs
├─ docker-compose.yml          # local postgres:17-alpine
├─ pnpm-workspace.yaml
├─ tsconfig.base.json
└─ .github/workflows/ci.yml
```

---

## Prerequisites

- **Node.js >= 22** (see `engines` in [`package.json`](package.json))
- **pnpm 10** — `corepack enable`
- **Docker + Docker Compose** (local PostgreSQL) — or an external PostgreSQL connection string
- Optional: **Ollama** for local LLM inference (see [Running with Ollama](#running-with-ollama-local-free))

---

## Quick start

```bash
# 1. Environment
cp .env.example .env
# Replace the database password placeholders in .env (POSTGRES_PASSWORD,
# APP_DATABASE_PASSWORD and the matching URLs). Both roles are provisioned
# locally; the API connects as the non-superuser focusguard_app role.
# Generate the Ed25519 signing keypair AND the JWT/refresh secrets (the template
# placeholders are not valid). This writes apps/backend/.env, apps/extension/.env
# and updates the root .env. Existing real secrets are never overwritten.
pnpm keys:generate --write

# 2. Install dependencies and start PostgreSQL
pnpm install
docker compose up -d

# 3. Database
pnpm db:migrate              # applies migrations as MIGRATION_DATABASE_URL
pnpm db:provision-app-role   # sets the app role password from APP_DATABASE_PASSWORD
pnpm db:seed                 # optional demo account, credentials printed once

# 4. Run everything (packages + backend :4000 + web :3000 + extension watch)
pnpm dev
```

- API: <http://localhost:4000/api/v1>
- Swagger UI: <http://localhost:4000/api/docs>
- Web: <http://localhost:3000>

`pnpm dev` builds the shared packages first, then runs the backend, web and extension in parallel.

---

## Loading the extension

```bash
pnpm --filter @focusguard/extension build
```

In Chrome/Edge: `chrome://extensions` → **Developer mode** → **Load unpacked** → choose `apps/extension/dist`.

Sign in inside the extension popup with the same account, then start a session either from the popup or from **Start session** in the dashboard. The extension adopts a session committed from the web on its next wake, popup open, or minute heartbeat.

---

## Production deployment and web install

1. **Database.** Provision managed PostgreSQL (Neon works). Set `MIGRATION_DATABASE_URL` (admin/owner) for migrations and `DATABASE_URL` to a non-superuser application role without `BYPASSRLS`. Set `APP_DATABASE_USER`/`APP_DATABASE_PASSWORD` and run `pnpm db:provision-app-role` after migrations to set its credentials and DML-only grants.
2. **Secrets.** Run `pnpm keys:generate` (without `--write`) to print a signing keypair, and generate `JWT_ACCESS_SECRET` and `REFRESH_TOKEN_PEPPER` with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. Store them in the host's secret store, never in the repository.
3. **Backend image.** `docker build -f apps/backend/Dockerfile -t focusguard-api .` Set `NODE_ENV=production`, `CORS_ORIGINS` (the dashboard origin plus `chrome-extension://*`), `API_PUBLIC_URL` and `WEB_PUBLIC_URL`. The container does not migrate on start: run `pnpm db:migrate` (or `docker run --rm <image> pnpm --filter @focusguard/backend db:migrate`) as a release step. `GET /api/v1/health` is the readiness probe.
4. **AI provider.** Set `CLASSIFIER_PROVIDER` (`openai` needs `CLASSIFIER_API_KEY`; production boot fails without it), `CLASSIFIER_MODEL`, `CLASSIFIER_BASE_URL`, and the budget variables. With no provider reachable the product still enforces manual rules and treats pages as uncertain (allowed with a prompt).
5. **Dashboard image.** `docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_BACKEND_URL=https://api.example.com -t focusguard-web .` The backend URL is fixed at build time.
6. **Extension.** Set `VITE_API_BASE_URL` (your public API URL), `VITE_WEB_BASE_URL` (your dashboard URL) and `VITE_POLICY_PUBLIC_KEYS` (`{"<keyId>":"<publicKeyHex>"}`) in `apps/extension/.env`, then `pnpm --filter @focusguard/extension build`. Zip the *contents* of `apps/extension/dist` for the Chrome Web Store, or share the folder for "Load unpacked". Keep the extension's public keys in step with the backend signing key (key rotation: keep the previous public key in the keyring).

### Vercel (single project, backend + dashboard)

The root [`vercel.json`](vercel.json) deploys both deployables from one Vercel project as Services. Set the Vercel project's **Root Directory** to the repository root (empty) and its Framework Preset to **Services**; do not point the project at `apps/backend` or override the install/build commands in the dashboard. Each service runs `pnpm install --frozen-lockfile` from the workspace root and builds the internal packages before its app:

- `backend` (`apps/backend`, NestJS) is private and receives public traffic only on `/api/*`.
- `web` (`apps/web`, Next.js) is private and receives every other path. The dashboard is client-rendered and calls `/api/v1` on the same origin through the `/api/*` rewrite.
- `web` has a service binding to `backend`, injected as `BACKEND_URL` into its runtime functions. The current browser code does not need it; server-side Next.js code can use it to call the backend privately. Do not set `BACKEND_URL` manually.

Configure the Vercel project's environment variables (secrets as Sensitive):

- `DATABASE_URL` — the least-privilege `focusguard_app` connection. Run migrations and role provisioning separately with `MIGRATION_DATABASE_URL` before deploying; deployment does not migrate.
- `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_PEPPER` — 32+ byte random values.
- `POLICY_SIGNING_KEY_ID`, `POLICY_SIGNING_PRIVATE_KEY`, `POLICY_SIGNING_PUBLIC_KEY` (plus the `POLICY_PREVIOUS_*` pair while rotating keys).
- `CORS_ORIGINS` — `https://<your-domain>,chrome-extension://*` so the extension can call the API; the dashboard itself is same-origin.
- `API_PUBLIC_URL` and `WEB_PUBLIC_URL` — set both to `https://<your-domain>` when you use a custom domain. If omitted, the backend derives them from `VERCEL_PROJECT_PRODUCTION_URL` or `VERCEL_URL` so the signed policy keeps the dashboard/API reachable.
- `CLASSIFIER_PROVIDER` and its provider settings. Use `openai` with `CLASSIFIER_API_KEY`/`CLASSIFIER_MODEL` (or `heuristic`); `ollama` requires a publicly reachable `OLLAMA_BASE_URL` because Vercel Functions cannot reach your local machine.
- `TRUST_PROXY_HOPS=1` behind Vercel's proxy so rate limiting uses the forwarded client IP.
- Leave `NEXT_PUBLIC_BACKEND_URL` unset on Vercel: production builds default to the same-origin `/api/v1` path. Vercel supplies `PORT` to the backend; it falls back to `API_PORT` locally.

Rebuild the extension with `VITE_API_BASE_URL=https://<your-domain>` and `VITE_WEB_BASE_URL=https://<your-domain>` after deploying. `GET /api/v1/health` is the readiness probe.

---

## Environment variables

Copied from [`.env.example`](.env.example). Important groups:

| Group | Variables |
|---|---|
| Database | `DATABASE_URL` (app role), `MIGRATION_DATABASE_URL` (migrations/admin), `APP_DATABASE_USER`, `APP_DATABASE_PASSWORD`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` (local compose) |
| API | `API_PORT`, `PORT` (Vercel Functions), `API_PUBLIC_URL`, `WEB_PUBLIC_URL`, `CORS_ORIGINS` |
| Auth | `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_PEPPER`, `ACCESS_TOKEN_TTL_SECONDS`, `REFRESH_TOKEN_TTL_DAYS` |
| Policy signing | `POLICY_SIGNING_KEY_ID`, `POLICY_SIGNING_PRIVATE_KEY`, `POLICY_SIGNING_PUBLIC_KEY`, `POLICY_PREVIOUS_SIGNING_KEY_ID`, `POLICY_PREVIOUS_SIGNING_PUBLIC_KEY` |
| Session | `EMERGENCY_COOLDOWN_SECONDS` (provisional, ADR-0009) |
| Classifier | `CLASSIFIER_PROVIDER`, `CLASSIFIER_MODEL`, `CLASSIFIER_BASE_URL`, `CLASSIFIER_API_KEY`, `CLASSIFIER_TIMEOUT_MS`, `CLASSIFIER_MIN_CONFIDENCE`, `CLASSIFIER_DAILY_CALL_BUDGET`, `CLASSIFIER_DAILY_COST_BUDGET_USD`, `CLASSIFIER_INPUT_COST_PER_1K`, `CLASSIFIER_OUTPUT_COST_PER_1K`, `CLASSIFIER_RATE_LIMIT_PER_MINUTE`, `CLASSIFIER_KILL_SWITCH` |
| Ollama | `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_KEEP_ALIVE` |
| Retention | `ACTIVITY_RETENTION_DAYS` (ADR-0010), `CLASSIFICATION_CACHE_TTL_DAYS` |
| Observability | `SENTRY_DSN`, `LOG_LEVEL` |
| Web | `NEXT_PUBLIC_BACKEND_URL` (build-time), `BACKEND_URL` (Vercel binding, runtime-only) |
| Extension (build only) | `VITE_API_BASE_URL`, `VITE_WEB_BASE_URL`, `VITE_POLICY_PUBLIC_KEYS` |

`apps/backend/src/config/env.ts` loads `apps/backend/.env` first, then the repository-root `.env`, without overriding platform variables. The extension build reads `apps/extension/.env` and injects values with esbuild `define`.

> The signing **private** key never belongs in the web app or the extension. `pnpm keys:generate --write` writes it only to the backend env and the public key to the extension env. After regenerating keys, rebuild the extension or existing policies will no longer verify.

---

## AI / classifier configuration

The classifier sits behind a `ClassifierProvider` interface ([`providers/classifier-provider.interface.ts`](apps/backend/src/modules/classification/providers/classifier-provider.interface.ts)) and is selected by `CLASSIFIER_PROVIDER`. Switching providers never touches the policy engine or the extension.

### Providers

| `CLASSIFIER_PROVIDER` | Implementation | Notes |
|---|---|---|
| `openai` | [`openai.provider.ts`](apps/backend/src/modules/classification/providers/openai.provider.ts) | OpenAI-compatible `/chat/completions`. Requires `CLASSIFIER_API_KEY`. |
| `ollama` | [`ollama.provider.ts`](apps/backend/src/modules/classification/providers/ollama.provider.ts) | Local Ollama via `POST {OLLAMA_BASE_URL}/api/chat`. No API key, free inference. |
| `heuristic` | [`heuristic.provider.ts`](apps/backend/src/modules/classification/providers/heuristic.provider.ts) | Deterministic non-LLM fallback. Labelled `source=heuristic`. |
| `mock` | [`mock.provider.ts`](apps/backend/src/modules/classification/providers/mock.provider.ts) | Fixed responses for tests. |

All provider output is validated against the strict shared Zod schema; unknown keys are rejected and invalid output becomes uncertainty (allow-with-prompt), never a block on a guess.

### Running with Ollama (local, free)

```bash
# 1. Install Ollama
winget install Ollama.Ollama          # Windows
# or download from https://ollama.com

# 2. Pull a model (llama3.2 and mistral are recommended)
ollama pull llama3.2

# 3. Point the backend at it (already the default in .env.example)
#    CLASSIFIER_PROVIDER=ollama
#    OLLAMA_BASE_URL=http://localhost:11434
#    OLLAMA_MODEL=llama3.2
```

The Ollama provider calls `/api/chat` with `format: 'json'`, `temperature: 0`, `num_predict: 220` and `stream: false`, strips any code fence, then validates the result. The study assistant and the page classifier share the **same** provider configuration, so one setting drives both. While no Ollama instance is reachable, both automatically fall back to the heuristic and mark the response `degraded`.

### Heuristic fallback

The heuristic provider is a **deterministic, non-LLM** fallback:

- Used when `CLASSIFIER_PROVIDER=heuristic|mock`, when the kill switch is on, when `openai` has no API key, or when a configured LLM fails or returns invalid output.
- Every decision is recorded with `source=heuristic`; it is **not** presented as production-grade AI quality.
- `ai/eval` measures it against the labelled datasets and prints real metrics via `pnpm test:classifier` (default provider) or an explicit `--provider`/`--dataset` run.

**Kill switch.** `CLASSIFIER_KILL_SWITCH=true` (or `pnpm --filter @focusguard/backend flags:kill-switch on`) disables LLM calls without a redeploy; classification degrades to rules/cache/heuristic.

---

## Database and migrations

PostgreSQL is the single source of truth: UUID primary keys, UTC timestamps (`timestamptz`), Drizzle ORM, committed SQL migrations in `apps/backend/drizzle`.

```bash
pnpm db:generate             # after editing apps/backend/src/db/schema.ts
pnpm db:migrate              # apply migrations (admin role)
pnpm db:provision-app-role   # set/refresh app role password and DML-only grants
pnpm db:seed                 # optional demo data (prints credentials once)
```

Migrations committed so far:

| File | Purpose |
|---|---|
| `0000_sloppy_bloodscream.sql` | Initial schema |
| `0001_hardening.sql` | Triggers, partial indexes, CHECK constraints, invariants |
| `0002_account_deletion.sql` | Snapshot-delete bypass scoped to the deletion transaction |
| `0003_activity_fields.sql` | Activity event fields |
| `0004_goal_fields.sql` | Goal metadata fields |
| `0005_task_plans_multidevice.sql` | Task plans / multi-device support |
| `0006_study_mode.sql` | Study Focus Mode (objectives, study metadata) |
| `0007_session_breaks.sql` | Planned breaks (the plan chosen before commit) |
| `0008_least_privilege_app_role_and_fk_indexes.sql` | Non-superuser app role (DML-only grants) and missing FK indexes |

**Database-enforced invariants** (from `0001_hardening.sql` / `0002_account_deletion.sql`):

1. **One active session per user** — partial unique index `WHERE status = 'active'`.
2. **Policy snapshots are append-only** — a trigger raises on UPDATE/DELETE; account deletion opts in for its own transaction only.
3. **Legal session transitions only** — `configuring → ready|active|completed`, `ready → active|completed`, `active → completed|unlocked`.
4. **Committed timing is immutable** — once active/completed/unlocked, `start_at`, `scheduled_end_at`, `duration_minutes` and `strictness` cannot change.

Local development runs the `postgres:17-alpine` container in [`docker-compose.yml`](docker-compose.yml). Production uses managed PostgreSQL (a Neon-compatible connection string works; `prepare: false` is already set for pooled endpoints). See [`docs/database.md`](docs/database.md) for the full table list, relationships, indexes and retention.

---

## API surface

Base path `/api/v1`. JSON in/out. Protected routes require `Authorization: Bearer <access token>`. Interactive OpenAPI at `GET /api/docs`.

**Errors** return `{ code, message, requestId, details }`. Retriable writes accept an `Idempotency-Key` header; replayed requests return the stored response with `idempotent-replay: true`.

| Group | Endpoints (see [`docs/api.md`](docs/api.md) for full detail) |
|---|---|
| Auth | `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me` |
| Devices | `POST /devices/register`, `POST /devices/heartbeat`, `GET /devices` |
| Goals | `GET/POST /goals`, `GET/PATCH/DELETE /goals/:id` |
| Restrictions | CRUD on `/restrictions`, `GET /restrictions/categories` |
| Sessions | `POST /sessions/prepare`, `POST /sessions/:id/start`, `GET /sessions/active`, `GET /sessions/:id`, `GET /sessions/:id/summary`, `POST /sessions/:id/complete`, `POST /sessions/:id/emergency-exit`, `GET /sessions/history` |
| Classification | `POST /classify`, `POST /feedback`, `GET /feedback/stats` |
| Study | `POST /study/understanding`, `POST /study/strategy`, `GET/POST /study/objectives`, `POST /study/sessions/prepare`, `GET /study/sessions/:id/report`, `GET /study/history` |
| Activity | `POST /activity/batch` (1–100 idempotent events) |
| Analytics | `GET /analytics/summary`, `GET /analytics/history` |
| Account | `GET /account/privacy`, `POST /account/export`, `DELETE /account` |
| Flags / health | `GET /flags`, `GET /health` |

**Authorisation rules.**

- Every protected endpoint derives the user from the access token; user ids are never accepted from the body.
- Every ownership lookup is scoped by `userId`; cross-user access returns **404** to avoid resource enumeration.
- Session operations additionally verify the bound `deviceId`.

---

## Architecture

```text
Chrome / Edge extension ──HTTPS/JSON──► NestJS API ──► PostgreSQL
        │                                   │
        │                                   └──► LLM provider (optional: OpenAI / Ollama)
        │
        └── local: signed policy + DNR rules + policy engine + storage + alarms
```

- The backend **never blocks a navigation in real time**. It prepares sessions, issues signed policies, classifies pages when asked, and records events. The extension is the enforcement client and must keep working when the backend is unreachable.
- **Modular monolith** — one deployable NestJS app; modules communicate through typed service interfaces, not each other's tables. Layering: controller → validation/auth → service → repository → PostgreSQL.
- **Signed policy** — on commit, a versioned `SessionPolicy` is serialised with canonical JSON and signed with Ed25519. The private key is backend-only; the public key is bundled into the extension. Key ids support rotation.
- **Deterministic policy engine** — `evaluateActivity(policy, now, activity)` is a pure function with no database, network, browser API, storage, or AI access.
- **Classification pipeline** — (1) deterministic rules, (2) goal-scoped cache, (3) provider call only when needed, (4) controls: per-user rate limit, daily budget, timeout, circuit breaker, kill switch.
- **Time integrity** — server time is authoritative; the extension stores a server/local offset and a monotonic high-water mark. Backward clock movement never grants extra elapsed time; a forward jump while offline is detected on reconnect and recorded as a tamper event.

Full detail: [`docs/architecture.md`](docs/architecture.md).

---

## Extension internals

- **Service worker** — owns the active session and is reconstructable from storage (MV3 may terminate it at any time). It verifies/commits policies, installs DNR rules, handles navigation classification, schedules content-end alarms, queues/uploads events, and heartbeats.
- **Declarative Net Request** — enforces manual domain/category blocks in the network stack before the page loads (`||domain` filters, main-frame only, well under the 5000 dynamic-rule cap).
- **Content script** — runs only during an active session and extracts minimal page signals. Manual blocks never reach it (DNR handles them); AI blocks redirect to the extension's block page.
- **Popup** — creates sessions, shows the committed countdown and status, and exposes emergency release. It never exposes pause/shorten/edit controls.
- **Block page** — distinguishes manual from AI blocks. AI blocks offer a one-click "This page is relevant" override that is recorded; manual blocks deliberately have no bypass.
- **Persistence** — `chrome.storage.local` for the active session, signed policy, installed-rule status, high-water time mark, overrides, classification cache, and queued events.
- **Resilience** — re-verify and reinstall rules on wake/startup/update; alarms for session end; offline event queue; honest degraded reporting when permissions/rules/policy fail.

See the manual test checklist in [`docs/development.md`](docs/development.md).

---

## Security model

- Passwords hashed with **argon2id**; short-lived JWT access tokens; opaque refresh tokens stored only as a peppered hash, rotated on every refresh with reuse (family) detection.
- A global auth guard requires a bearer token on every route except explicit `@Public()` routes; all repository lookups are scoped by `userId`.
- Session policies and emergency releases are **Ed25519-signed**; verification order is schema/identity/version/time-window. An unverifiable policy is never enforced — it is surfaced as degraded.
- All extracted page text is treated as **untrusted data**. The classifier receives no tools and cannot modify policy; output is validated with a strict schema; invalid output becomes uncertainty.
- Structured logging with an explicit field allow-list; tokens, keys, passwords and page extracts are never logged.

Full detail: [`docs/security.md`](docs/security.md).

---

## Privacy model

- During **active sessions only**, the extension sends a minimal signal: URL, hostname, path, title, a short extract (max ~1200 chars), and YouTube video title/channel/description where available.
- **Never collected**: screenshots, keystrokes, passwords, form contents, private messages, full page bodies, or browsing history outside active sessions.
- **Retention** — raw activity events default to `ACTIVITY_RETENTION_DAYS=30`; classification cache defaults to `CLASSIFICATION_CACHE_TTL_DAYS=14`; summaries keep aggregates.
- **User controls** — Settings offers full JSON **export** and password-confirmed **account deletion** (removes all owned rows in one transaction, including append-only snapshots via a sanctioned bypass).

Full detail: [`docs/privacy.md`](docs/privacy.md). This describes technical behaviour, **not legal certification** — Ghana Data Protection Act / GDPR review is required before public launch.

---

## Testing and evaluation

```bash
pnpm typecheck          # TypeScript across every workspace package
pnpm test:unit          # contracts, policy schema/engine, backend unit tests
pnpm test:integration   # real Nest app + PostgreSQL journey/isolation tests
pnpm test:classifier    # labelled evaluation harness; prints measured metrics
pnpm build              # all packages + backend + extension + web
```

- `pnpm test:integration` requires `DATABASE_URL` and applied migrations (it creates real users and cleans them up). The Study Focus Mode has its own integration suite at [`apps/backend/src/study.integration.ts`](apps/backend/src/study.integration.ts) and unit tests at [`apps/backend/src/modules/study/study-ai.service.test.ts`](apps/backend/src/modules/study/study-ai.service.test.ts).
- `pnpm test:classifier` builds the backend, then runs the labelled harness in `ai/eval` and prints real precision/recall-style metrics. It defaults to the `heuristic` provider and the original dataset; select a live provider and dataset explicitly, for example `pnpm --filter @focusguard/ai-eval exec tsx src/run.ts --provider ollama --dataset regression` or `--dataset destination` for the search-to-destination cases. It takes a `--gate` flag (`pnpm --filter @focusguard/ai-eval gate`).
- `pnpm test:e2e` runs the extension in a real Chromium against the real backend (sign in, start a session, pause page, uncertain-page question, override, early stop). It needs Postgres with migrations applied and Playwright's Chromium (`pnpm --filter @focusguard/extension exec playwright-core install chromium`). Behaviour it cannot reach in a short run, such as a planned break starting, is covered by fake-`chrome` unit tests and the manual checklist in [`docs/development.md`](docs/development.md).

**Dependency injection note.** Backend constructors use **explicit `@Inject(...)`** for every dependency. This is deliberate: `tsx`/esbuild (used by `pnpm dev` and Vitest) does not emit `design:paramtypes`, so implicit constructor type injection would be `undefined` at runtime. The compiled `tsc` build emits metadata, but explicit injection keeps development, tests and production consistent.

---

## Scripts reference

Root scripts ([`package.json`](package.json)):

| Command | What it does |
|---|---|
| `pnpm dev` | Build shared packages, then run backend, web and extension watchers in parallel. |
| `pnpm build` | Build packages, backend (`tsc`), extension (esbuild), web (`next build`). |
| `pnpm build:packages` | Build `contracts`, `policy-schema`, `policy-engine`, `test-fixtures`. |
| `pnpm typecheck` | TypeScript across every workspace package. |
| `pnpm lint` | Run each workspace package's lint script, if present. |
| `pnpm test` / `test:unit` / `test:integration` / `test:e2e` / `test:classifier` | Test and evaluation suites (see above). |
| `pnpm db:generate` / `db:migrate` / `db:seed` | Drizzle schema generation / migrations / demo seed. |
| `pnpm keys:generate --write` | New Ed25519 keypair, written to the right env files. |
| `pnpm --filter @focusguard/backend flags:kill-switch on` | Flip the classifier kill switch without redeploying. |

---

## Documentation

- [Architecture](docs/architecture.md)
- [API](docs/api.md)
- [Database](docs/database.md)
- [Security](docs/security.md)
- [Development](docs/development.md)
- [Privacy](docs/privacy.md)
- [Architecture decision records](docs/decisions/README.md)

---

## Honest limitations

- A consumer extension **cannot** prevent uninstall, disablement, a browser reset, or use of another browser profile/device. It provides friction and detectable tamper signals, not impossible protection.
- Moving the system clock forward while fully offline can end local enforcement early. This is detected and reported when connectivity returns; it is not fully preventable.
- YouTube page-level decisions depend on the site's DOM for title/channel/description extraction; selectors can change.
- Rate limiting and classification budgets are **per backend process** (no Redis in the MVP).
- The `heuristic` classifier is a non-LLM fallback. Its measured evaluation results are printed by `pnpm test:classifier`; it is not presented as production-grade AI quality.
- When no LLM is reachable (e.g. Ollama not installed), page classification **and** the Study Focus Mode assistant fall back to the deterministic heuristic and are flagged `degraded` / `source: "heuristic"`.
- There is **no Windows desktop agent** in this repository; enforcement is browser-extension only.
- No staging/production deployment, Chrome Web Store submission, or pilot has been performed by this repository. Those remain manual, external steps.
- Technical privacy controls are not a legal certification. Ghana Data Protection Act / GDPR review is required before public launch.
