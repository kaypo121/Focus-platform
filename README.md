# FocusGuard

Goal-aware focus sessions. A user defines what they want to accomplish, commits to a period of work, and FocusGuard protects that commitment by judging pages against the goal instead of blocking domains blindly.

The working product name is **FocusGuard**; it is configurable and not a permanently approved brand.

> **AI advises, the deterministic policy engine decides.** The browser extension enforces locally and keeps working offline, without the backend or the AI provider.

## What is in this repository

| App | Purpose |
|---|---|
| `apps/extension` | Chrome/Edge Manifest V3 extension. Owns local enforcement: DNR rules, navigation classification, block page, countdown, emergency release, offline queue, heartbeats. |
| `apps/web` | Next.js dashboard: auth, goals, restrictions, guided session creation, active session, history, summaries, analytics, settings, data export/deletion. |
| `apps/backend` | NestJS modular monolith: auth, devices, goals, restrictions, sessions, Ed25519 policy signing, classification, events, analytics, account, flags. |
| `packages/contracts` | Shared Zod schemas and types used by all three apps. |
| `packages/policy-schema` | Signed policy/release schemas, canonical JSON, Ed25519 sign/verify. |
| `packages/policy-engine` | Pure, deterministic `evaluateActivity(policy, now, activity)` decision function. |
| `packages/test-fixtures` | Shared policy test vectors. |
| `ai/eval` | Labelled classifier evaluation harness (metrics, not marketing claims). |

## Core behaviour

- Goals and manual restrictions (domains and four categories: social media, games, streaming, shopping).
- Sessions are **prepared**, **previewed**, then **committed**. The backend issues a signed Ed25519 policy with a server-controlled end time.
- Decision priority is fixed: essential browser functions → manual rules → locked session rules → AI classification → uncertainty.
- A manual block is never reopened by AI during an active session.
- Uncertain/unavailable classification **allows** the page and prompts; it never blocks on a guess.
- Strict sessions cannot be paused, shortened, edited, or moved; early exit requires a reason, a cooldown, and a **signed** server release.
- Offline sessions continue enforcing from the locally stored, verified policy. Events queue and upload later.
- Enforcement health is reported honestly: "ok" only when the policy verified and rules are installed.

## Technology

TypeScript · Chrome Manifest V3 · NestJS · Next.js (App Router) · PostgreSQL · Drizzle ORM · Zod · Ed25519 (tweetnacl) · pnpm workspace · Vitest · Docker · GitHub Actions.

## Prerequisites

- Node.js >= 22 (see `engines`)
- pnpm 10 (`corepack enable`)
- Docker (for local PostgreSQL)

## Quick start

```bash
# 1. Environment
cp .env.example .env
# Edit secrets if you like, then generate a real signing keypair.
# This writes apps/backend/.env, apps/extension/.env and updates the root .env.
pnpm keys:generate --write

# 2. Install and start PostgreSQL
pnpm install
docker compose up -d

# 3. Database
pnpm db:migrate
pnpm db:seed        # optional demo account, credentials printed once

# 4. Run everything (packages + backend :4000 + web :3000 + extension watch)
pnpm dev
```

API: <http://localhost:4000/api/v1> · Swagger: <http://localhost:4000/api/docs>
Web: <http://localhost:3000>

### Load the extension

```bash
pnpm --filter @focusguard/extension build
```

In Chrome/Edge: `chrome://extensions` → Developer mode → **Load unpacked** → choose `apps/extension/dist`.

Sign in inside the extension popup with the same account, then start a session either from the popup or from **Start session** in the dashboard. The extension adopts a session committed from the web on its next wake, popup open, or minute heartbeat.

## Environment variables

See `.env.example` for the full annotated list. Important groups:

- `DATABASE_URL`, `API_PORT`, `API_PUBLIC_URL`, `WEB_PUBLIC_URL`, `CORS_ORIGINS`
- `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_PEPPER`, token TTLs
- `POLICY_SIGNING_KEY_ID`, `POLICY_SIGNING_PRIVATE_KEY`, `POLICY_SIGNING_PUBLIC_KEY`, optional previous key for rotation
- `EMERGENCY_COOLDOWN_SECONDS` (provisional product decision, ADR-0009)
- `CLASSIFIER_PROVIDER` (`openai` | `heuristic` | `mock`), `CLASSIFIER_API_KEY`, budgets, timeout, kill switch
- `ACTIVITY_RETENTION_DAYS`, `CLASSIFICATION_CACHE_TTL_DAYS` (ADR-0010)
- `VITE_API_BASE_URL`, `VITE_POLICY_PUBLIC_KEYS` (extension build only)

The signing **private** key never belongs in the web app or extension. `pnpm keys:generate --write` writes it only to the backend env and the public key to the extension env.

## Testing

```bash
pnpm typecheck
pnpm test:unit          # contracts, policy schema/engine, backend unit tests
pnpm test:integration   # real Nest app + PostgreSQL (docker compose up + migrations)
pnpm test:classifier    # labelled evaluation harness, prints measured metrics
pnpm build              # all packages + backend + extension + web
```

`pnpm test:integration` requires `DATABASE_URL` and applied migrations. Extension end-to-end browser automation is not bundled; see `docs/development.md` for the manual checklist and the documented reason.

## Repository layout

```text
apps/extension/src/{background,content,popup,block,shared}
apps/backend/src/{modules,common,config,db}
apps/web/src/{app,components,lib}
packages/{contracts,policy-schema,policy-engine,test-fixtures}
ai/eval/src/{dataset.ts,run.ts}
docs/{architecture,api,database,security,development,privacy,decisions}
```

## Documentation

- [Architecture](docs/architecture.md)
- [API](docs/api.md)
- [Database](docs/database.md)
- [Security](docs/security.md)
- [Development](docs/development.md)
- [Privacy](docs/privacy.md)
- [Architecture decision records](docs/decisions/README.md)

## Honest limitations

- A consumer extension cannot prevent uninstall, disablement, a browser reset, or use of another browser profile/device. It provides friction and detectable tamper signals, not impossible protection.
- Moving the system clock forward while fully offline can end local enforcement early. This is detected and reported when connectivity returns; it is not fully preventable.
- YouTube page-level decisions depend on the site's DOM for title/channel/description extraction; selectors can change.
- Rate limiting and classification budgets are per backend process (no Redis in the MVP).
- The `heuristic` classifier is a non-LLM fallback. Its measured evaluation results are printed by `pnpm test:classifier`; it is not presented as production-grade AI quality.
- No staging/production deployment, Chrome Web Store submission, or pilot has been performed by this repository. Those remain manual, external steps.
- Technical privacy controls are not a legal certification. Ghana Data Protection Act / GDPR review is required before public launch.
