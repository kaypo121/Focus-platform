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
pnpm db:migrate              # uses MIGRATION_DATABASE_URL (admin/owner)
pnpm db:provision-app-role   # sets focusguard_app password/grants from APP_DATABASE_*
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
| `pnpm test:e2e` | The built extension in a real Chromium against the real backend. Starts its own backend and a throwaway extension build; needs Postgres up with migrations applied and Playwright's Chromium installed. |
| `pnpm test:classifier` | Labelled evaluation harness; prints measured metrics. |
| `pnpm db:generate` / `db:migrate` / `db:provision-app-role` / `db:seed` | Drizzle schema generation / migrations / app-role credentials and grants / demo seed. |
| `pnpm keys:generate --write` | New Ed25519 keypair, written to the right env files. |
| `pnpm --filter @focusguard/backend flags:kill-switch on` | Flip the classifier kill switch without redeploying. |

## Environment

`apps/backend/src/config/env.ts` loads `./.env` then `../../.env` without overriding platform variables. When running from `apps/backend`, either `apps/backend/.env` or the repository root `.env` works. The extension build reads `apps/extension/.env` (`VITE_API_BASE_URL`, `VITE_WEB_BASE_URL`, `VITE_POLICY_PUBLIC_KEYS`) and injects them with esbuild `define`; it fails fast if the keyring is missing or malformed.

## Important implementation note: dependency injection

Backend constructors use **explicit `@Inject(...)`** for every dependency. This is deliberate: `tsx`/esbuild (used by `pnpm dev` and Vitest) does not emit `design:paramtypes`, so implicit constructor type injection would be `undefined` at runtime. The compiled `tsc` build emits metadata, but explicit injection keeps development, tests and production consistent.

## Database workflow

1. Edit `apps/backend/src/db/schema.ts`.
2. `pnpm db:generate` → new SQL under `apps/backend/drizzle`.
3. Review the SQL (especially destructive changes).
4. `pnpm db:migrate`.
5. The integration suite creates real users and cleans them up; it expects migrations to be applied.

## Extension manual test checklist

`pnpm test:e2e` automates the core of this list in a real Chromium (steps 1–6, 6a, 10 and the learning-resource flow, in a shortened form). The rest needs real time to pass or a real browser restart, so verify it manually before release:

1. Load unpacked `apps/extension/dist`; sign in; register the device.
2. Create a goal and a manual restriction in the web dashboard.
3. Start a strict session from the web; wait for the next maintenance alarm or open the popup and confirm the extension adopts the session (countdown + verified policy shown).
4. Open a manually blocked site → pause page showing the goal, time left and "Back to work"; no override action and no feedback button.
5. Open a relevant page for the goal → allowed.
5a. Configure a learning resource (a domain or a full page link) before starting a session → that domain or exact page opens without classification, other pages on a shared platform are still judged, and a manual block on the same domain still wins.
6. Open an irrelevant page that the classifier blocks → pause page saying why, with "Back to work" and "Wrong call? Tell us". Feedback records a note for next time and leaves the page closed; there is no self-unlock. "Back to work" returns to the previous page, or closes the tab when there is none, and never opens the blocked URL.
6a. Open a page the classifier is unsure about (or stop the classifier) → the page stays open and a small question appears once for that site: "Is this part of <goal>?". It leaves by itself after the policy's `promptSeconds`.
7. Restart the browser mid-session → session is restored, rules reinstalled, countdown unchanged.
8. Disable the network mid-session → enforcement continues; decisions are uncertain/allow, events queue.
9. Wait for (or set a short) committed end → rules clear automatically without the tab being open, one "Session complete" notification appears, an open pause page switches to "Your session is finished", and the popup shows the finish summary.
9a. Choose a break plan (for example 25/5) and start: the toolbar badge shows minutes left. When the first break begins (25 minutes in) a "Break time" notification appears, the badge reads "rest", the popup says "On a break", and a previously blocked site opens. When it ends, a "Break over" notification appears and the site is blocked again. A pause page left open flips to "You planned this break" and back.
10. Emergency exit: request with a reason, observe cooldown, receive a signed release, session unlocks. Confirm a fabricated release does not unlock.
11. Revoke a permission or remove the extension → dashboard status becomes degraded/stale, not "ok".

## Repository conventions

- TypeScript strict mode; no `any` in new public contracts.
- Shared request/response schemas in `packages/contracts`; both clients and server import them.
- The policy engine stays pure and dependency-free.
- No secrets in code, fixtures, docs or logs.
- New behaviour gets a unit test; cross-cutting journeys extend the integration suite.

## Current verification status

- `pnpm typecheck`, `pnpm build`, `pnpm test:unit`, `pnpm test:integration`, `pnpm test:e2e`, `pnpm test:classifier` were run during development against a local PostgreSQL.
- The extension end-to-end suite runs in Playwright's Chromium (a full browser, not the headless shell, which cannot load extensions). It has not been run in CI; that needs `playwright-core install --with-deps chromium` on the runner.
- No staging/production deployment or store submission has been performed.
