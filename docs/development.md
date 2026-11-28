# Development

## Requirements

- Node.js >= 22
- pnpm 10 (`corepack enable`)
- Docker + Docker Compose (local PostgreSQL)

## First run

```bash
cp .env.example .env
pnpm keys:generate --write   # writes backend private key + extension public key
pnpm install
docker compose up -d
pnpm db:migrate
pnpm db:seed                 # optional; prints demo credentials once
pnpm dev
```

- API: http://localhost:4000/api/v1 · Swagger: http://localhost:4000/api/docs
- Web: http://localhost:3000
- Extension: build once with `pnpm --filter @focusguard/extension build`, then load `apps/extension/dist` unpacked in Chrome/Edge. `pnpm --filter @focusguard/extension dev` rebuilds on change.

If you regenerate keys with `pnpm keys:generate --write`, rebuild the extension so the new public key is bundled. Policies signed with the old key will no longer verify (unless kept as the previous key).

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Build shared packages, then run backend, web and extension watchers in parallel. |
| `pnpm build` | Build packages, backend (`tsc`), extension (esbuild), web (`next build`). |
| `pnpm typecheck` | TypeScript across every workspace package. |
| `pnpm test:unit` | Contracts, policy schema, policy engine, backend unit tests. |
| `pnpm test:integration` | Nest app + real PostgreSQL journey/isolation tests. |
| `pnpm test:classifier` | Labelled evaluation harness; prints measured metrics. |
| `pnpm db:generate` / `db:migrate` / `db:seed` | Drizzle schema generation / migrations / demo seed. |
| `pnpm keys:generate --write` | New Ed25519 keypair, written to the right env files. |
| `pnpm --filter @focusguard/backend flags:kill-switch on` | Flip the classifier kill switch without redeploying. |

## Environment

`apps/backend/src/config/env.ts` loads `./.env` then `../../.env` without overriding platform variables. When running from `apps/backend`, either `apps/backend/.env` or the repository root `.env` works. The extension build reads `apps/extension/.env` (`VITE_API_BASE_URL`, `VITE_POLICY_PUBLIC_KEYS`) and injects them with esbuild `define`.

## Important implementation note: dependency injection

Backend constructors use **explicit `@Inject(...)`** for every dependency. This is deliberate: `tsx`/esbuild (used by `pnpm dev` and Vitest) does not emit `design:paramtypes`, so implicit constructor type injection would be `undefined` at runtime. The compiled `tsc` build emits metadata, but explicit injection keeps development, tests and production consistent.

## Database workflow

1. Edit `apps/backend/src/db/schema.ts`.
2. `pnpm db:generate` → new SQL under `apps/backend/drizzle`.
3. Review the SQL (especially destructive changes).
4. `pnpm db:migrate`.
5. The integration suite creates real users and cleans them up; it expects migrations to be applied.

## Extension manual test checklist

Browser automation is not bundled because it requires a real Chrome/Edge runtime and a signed-in account. Before release, verify manually:

1. Load unpacked `apps/extension/dist`; sign in; register the device.
2. Create a goal and a manual restriction in the web dashboard.
3. Start a strict session from the web; wait for the next maintenance alarm or open the popup and confirm the extension adopts the session (countdown + verified policy shown).
4. Open a manually blocked site → browser-level block page, no override action.
5. Open a relevant page for the goal → allowed.
6. Open an irrelevant page that the classifier blocks → block page with "This page is relevant"; click it and confirm the page opens and an override event is queued.
7. Restart the browser mid-session → session is restored, rules reinstalled, countdown unchanged.
8. Disable the network mid-session → enforcement continues; decisions are uncertain/allow, events queue.
9. Wait for (or set a short) committed end → rules clear automatically without the tab being open.
10. Emergency exit: request with a reason, observe cooldown, receive a signed release, session unlocks. Confirm a fabricated release does not unlock.
11. Revoke a permission or remove the extension → dashboard status becomes degraded/stale, not "ok".

## Repository conventions

- TypeScript strict mode; no `any` in new public contracts.
- Shared request/response schemas in `packages/contracts`; both clients and server import them.
- The policy engine stays pure and dependency-free.
- No secrets in code, fixtures, docs or logs.
- New behaviour gets a unit test; cross-cutting journeys extend the integration suite.

## Current verification status

- `pnpm typecheck`, `pnpm build`, `pnpm test:unit`, `pnpm test:integration`, `pnpm test:classifier` were run during development against a local PostgreSQL.
- Extension browser E2E has **not** been automated or run in this environment; the checklist above is the manual procedure.
- No staging/production deployment or store submission has been performed.
