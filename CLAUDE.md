# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview
FocusGuard (a working name, not an approved brand) runs goal-aware focus sessions. A user states a goal and commits to a
duration; a Chrome/Edge extension then blocks pages that do not serve the goal. Three deployables share one pnpm workspace:
a NestJS API, a Next.js dashboard and a Manifest V3 extension.

The rule that shapes every design choice: **AI advises, the deterministic policy engine decides.** The extension enforces
locally from a signed policy and must keep working when the backend or the LLM is unreachable. An uncertain or failed
classification allows the page with a prompt; it never blocks on a guess.

## Architecture
```
 apps/web (Next 15, client-rendered) --+
                                       +--HTTPS/JSON, Bearer JWT--> apps/backend (NestJS 11) --> Postgres 17 (Drizzle)
 apps/extension (MV3 service worker) --+                                 |
        |                                                                +--> LLM (optional): Ollama or OpenAI-compatible
        +-- local: verified signed policy, DNR rules, policy engine, chrome.storage.local, alarms
```
- **Session flow**: `POST /sessions/prepare` creates a `configuring` session and a preview. `POST /sessions/:id/start`
  commits it in one transaction and stores an Ed25519-signed `SessionPolicy` snapshot. The extension verifies the policy,
  installs declarativeNetRequest (DNR) rules and sets an end alarm. Both the web and the popup call the same API; the
  extension adopts a web-started session through `GET /sessions/active?deviceId=`.
- **Decision priority** is fixed in `packages/policy-engine` (`evaluateActivity`, a pure function): essential browser
  pages, then manual rules, then locked session rules, then AI classification, then uncertainty. A manual block is never
  reopened by AI.
- **Enforcement split** (ADR-0005): manual domain/category rules become DNR rules and block before page load. Everything
  else goes content script -> service worker -> `POST /classify` -> policy engine -> block page or allow.
- **Classification pipeline** (`modules/classification/classifier.service.ts`): deterministic rules, then a goal-scoped
  cache, then the provider. Rate limit, daily budget, timeout, circuit breaker and kill switch guard the provider call.
  Providers implement `ClassifierProvider` and are chosen in `classification.module.ts` by `CLASSIFIER_PROVIDER`.
- **Study Focus Mode** (`modules/study`) is additive. It turns free text into a goal plus session-scoped restrictions,
  then calls `SessionsService.prepare`, so it reuses the normal signed-policy path. `StudyAiService` makes its own HTTP
  calls to Ollama/OpenAI using the classifier env settings; it does not go through `ClassifierProvider`.
- **Auth**: `JwtAuthGuard` is a global `APP_GUARD`. Routes are protected unless marked `@Public()` (register, login,
  refresh, health). Refresh tokens are opaque, stored as a peppered hash, and rotated with reuse detection.
- **Time**: the server sets start and end. The extension keeps a server/local offset and a monotonic high-water mark
  (`apps/extension/src/shared/time.ts`), so turning the clock back never adds time.
- **Database invariants are enforced by triggers and indexes** (`drizzle/0001_hardening.sql`), not only by services:
  one active session per user; policy snapshots are append-only; transitions are limited to
  `configuring -> ready|active|completed`, `ready -> active|completed`, `active -> completed|unlocked`; committed timing
  and strictness are immutable.
- More detail: `docs/architecture.md`, `docs/api.md`, `docs/database.md`, `docs/security.md`, and ADRs 0001-0015 in
  `docs/decisions/README.md`. `README.md` is the most current overview.

## Directory map
| Path | What |
|---|---|
| `apps/backend/src/modules/<area>/` | One Nest module per area: `*.module.ts`, `*.controller.ts`, `*.service.ts`, `*.repository.ts` |
| `apps/backend/src/common/` | `AppError`, `ApiExceptionFilter`, `JwtAuthGuard` + `@Public()`, `@CurrentUser()`, `ZodValidationPipe`, `IdempotencyInterceptor`, `AuditService`, `RateLimitService` |
| `apps/backend/src/config/env.ts` | Zod-validated env (`loadConfig`, `CONFIG` token, `AppConfig`) |
| `apps/backend/src/db/` | `schema.ts` (Drizzle), `db.module.ts` (`DATABASE` token), `migrate.ts`, `seed.ts` |
| `apps/backend/drizzle/` | SQL migrations `0000`-`0007` and `meta/_journal.json` |
| `apps/backend/src/*.integration.ts` | Supertest journeys against the real Nest app and Postgres |
| `apps/web/src/app/<area>/page.tsx` | Dashboard pages, all client components |
| `apps/web/src/lib/` | `api.ts` (`apiRequest`, token storage, refresh), `auth.tsx` (`AuthProvider`), `require-auth.tsx` |
| `apps/web/src/components/` | `site-header.tsx` (the `NAV` list), `visuals.tsx` (Logo, Ring, WeekBars, SessionDial), `countdown.tsx` |
| `apps/extension/src/background/` | Service worker: session store, DNR rules, classifier client, event queue, heartbeat |
| `apps/extension/src/{content,popup,block,shared}/` | Page signal extraction, popup UI, block page, shared message protocol and storage |
| `packages/contracts` | Zod request/response schemas and types for all three apps; `API_ROUTES`, `API_ERROR_CODES` |
| `packages/policy-schema` | `SessionPolicy` schema, canonical JSON, Ed25519 sign/verify (tweetnacl) |
| `packages/policy-engine` | `evaluateActivity`; no I/O of any kind |
| `packages/test-fixtures` | Policy test vectors shared by engine and schema tests |
| `ai/eval` | Labelled classifier evaluation harness (`dataset.ts`, `run.ts`) |
| `scripts/generate-keys.mjs` | Signing keypair and auth secrets |

## Tech stack
- TypeScript ^5.7, strict (`noUncheckedIndexedAccess` is off). pnpm 10.19 workspace, no turbo. Node >= 22 (CI uses 22).
- Backend: NestJS 11 on Express, Drizzle ORM 0.39 with `postgres` (postgres.js), zod 3, `@node-rs/argon2`, `jsonwebtoken`,
  Swagger at `/api/docs`. CommonJS. `tsx watch` in dev, `tsc` for the production build.
- Web: Next.js 15.1.6 App Router, React 19. **Plain CSS** in `apps/web/src/app/globals.css`; no Tailwind and no UI library.
- Extension: Manifest V3, bundled by esbuild 0.21 through `apps/extension/build.mjs` (ESM output, target `chrome120`).
- Tests: Vitest 2 and supertest. **No ESLint, Prettier or Biome config exists.** `pnpm typecheck` is the only static check.

## Commands
Run these from the repo root. Docker must be running for the database.
```sh
cp .env.example .env
pnpm keys:generate --write       # signing keypair + JWT/refresh secrets -> apps/backend/.env, apps/extension/.env, root .env
pnpm install
docker compose up -d             # Postgres 17 on localhost:5432 (container focusguard-postgres)
pnpm db:migrate
pnpm db:seed                     # optional demo account; prints the credentials once
pnpm dev                         # builds packages once, then backend :4000, web :3000 and the extension watcher
pnpm dev:packages                # tsc --watch for packages/*; run it beside `pnpm dev` while editing a package
pnpm build:packages              # needed after any change in packages/* (see Gotchas)
pnpm typecheck                   # every workspace package; ai/eval's script also builds the backend
pnpm test:unit                   # contracts, policy-schema, policy-engine, backend and extension unit tests
pnpm test:integration            # real Nest app + Postgres; needs migrations applied
pnpm test:e2e                    # the built extension in a real Chromium + the real backend (builds packages and backend first)
pnpm test:classifier             # heuristic evaluation report
pnpm --filter @focusguard/ai-eval gate        # same, but exits 1 under the thresholds (CI runs this)
pnpm build                       # packages, backend (tsc), extension (esbuild), web (next build)
pnpm --filter @focusguard/extension build     # then load apps/extension/dist as an unpacked extension
pnpm --filter @focusguard/backend exec vitest run src/modules/auth/password.test.ts -t "test name"   # one unit test
pnpm --filter @focusguard/backend exec vitest run --config vitest.integration.config.ts src/study.integration.ts
pnpm --filter @focusguard/policy-engine test  # one package
pnpm --filter @focusguard/backend flags:kill-switch on   # stop LLM calls without a redeploy
```
- URLs: API `http://localhost:4000/api/v1`, Swagger `http://localhost:4000/api/docs`, web `http://localhost:3000`.
- Unit tests are `src/**/*.test.ts`. Integration tests are `src/**/*.integration.ts` and run serially.
- `pnpm lint` is not usable: web's `next lint` has no ESLint config or dependency, and the extension's lint script is a no-op.
- CI (`.github/workflows/ci.yml`) runs on PRs and `main`: build packages, typecheck, unit tests, migrate, integration
  tests, eval gate, full build. On `main` it also builds both Docker images. It does not lint.
- Verified 2026-12-19 on Windows (Node 24.19, pnpm 10.19, local Docker Postgres):
  - Passing: `pnpm build:packages`, `pnpm typecheck` (8 packages, including the e2e files), `pnpm test:unit`
    (118 tests: contracts 17, policy-schema 25, policy-engine 25, backend 23, extension 28),
    `pnpm test:integration` (6 tests in 2 files), the eval gate, and the extension, backend and web builds.
  - `pnpm test:e2e` (6 tests, a real Chromium): 8 of 8 on a quiet machine. It is sensitive to CPU load: while another
    project's test run held the CPU near 100%, Chromium's requests to localhost and its extension API calls stalled for
    20-60 s (the backend answered in ~100 ms) and 2 runs failed on timeouts. The slow steps have a 75 s limit.
  - Not run: `pnpm lint`, `db:generate`, `db:seed`, the Docker images, CI, and the dashboard pages in a browser (the web
    build passes; its copy and break chooser were not looked at).
  - On this machine `pnpm` is a corepack shim in `~/bin`. It is on the Git Bash PATH but not the PowerShell PATH, so
    run pnpm commands through Bash.

## Configuration and environment variables
- The backend loads `apps/backend/.env` first, then the repo-root `.env` (`config/env.ts`, `process.loadEnvFile`). The
  first value wins, and neither file overrides variables already set by the platform. Invalid config stops the boot.
- The extension build reads only `apps/extension/.env` (`VITE_API_BASE_URL`, `VITE_POLICY_PUBLIC_KEYS`) and injects the
  values with esbuild `define`. Vite is not used, despite the prefix.
- The web app takes `BACKEND_URL` from the process environment in `next.config.js` and bakes it in as
  `NEXT_PUBLIC_BACKEND_URL`. Next does not read the root `.env`, so local dev falls back to `http://localhost:4000`.
  Docker passes the URL as a build argument.

| Area | Variable names |
|---|---|
| Core | `NODE_ENV`, `DATABASE_URL`, `API_PORT`, `API_PUBLIC_URL`, `WEB_PUBLIC_URL`, `CORS_ORIGINS` |
| Auth | `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_PEPPER`, `ACCESS_TOKEN_TTL_SECONDS`, `REFRESH_TOKEN_TTL_DAYS` |
| Policy signing | `POLICY_SIGNING_KEY_ID`, `POLICY_SIGNING_PRIVATE_KEY`, `POLICY_SIGNING_PUBLIC_KEY`, `POLICY_PREVIOUS_SIGNING_KEY_ID`, `POLICY_PREVIOUS_SIGNING_PUBLIC_KEY` |
| Session | `EMERGENCY_COOLDOWN_SECONDS` |
| Classifier | `CLASSIFIER_PROVIDER` (`openai`, `ollama`, `heuristic`, `mock`), `CLASSIFIER_MODEL`, `CLASSIFIER_BASE_URL`, `CLASSIFIER_API_KEY`, `CLASSIFIER_TIMEOUT_MS`, `CLASSIFIER_MIN_CONFIDENCE`, `CLASSIFIER_DAILY_CALL_BUDGET`, `CLASSIFIER_DAILY_COST_BUDGET_USD`, `CLASSIFIER_INPUT_COST_PER_1K`, `CLASSIFIER_OUTPUT_COST_PER_1K`, `CLASSIFIER_RATE_LIMIT_PER_MINUTE`, `CLASSIFIER_KILL_SWITCH`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL` |
| Retention / observability | `ACTIVITY_RETENTION_DAYS`, `CLASSIFICATION_CACHE_TTL_DAYS`, `SENTRY_DSN`, `LOG_LEVEL` |
| Web / extension | `BACKEND_URL`, `VITE_API_BASE_URL`, `VITE_POLICY_PUBLIC_KEYS` |

- `CLASSIFIER_PROVIDER` defaults to `heuristic` in code; `.env.example` sets `ollama`. `CLASSIFIER_TIMEOUT_MS` is capped
  at 30000 by the schema. In production, `openai` without `CLASSIFIER_API_KEY` fails the boot.
- `.env` and `.env.*` are gitignored, except `.env.example`.

## Conventions and patterns to follow
- Style (habit, no tool checks it): semicolons, single quotes, 2-space indent. Files are kebab-case with a role suffix
  (`goals.service.ts`). Docs use British spelling (authorisation, behavioural).
- **Every backend constructor dependency uses explicit `@Inject(...)`.** tsx and esbuild (dev and Vitest) do not emit
  `design:paramtypes`, so implicit injection is `undefined` at runtime.
- Backend layering is controller -> service -> repository. Only repositories touch Drizzle; they take `DATABASE`.
  - Controllers validate with `@Body(new ZodValidationPipe(schemaFromContracts))` and read the user with `@CurrentUser()`.
    Never accept a user id from the body.
  - Every ownership lookup is scoped by `userId`. Another user's resource returns **404** (`AppError.notFound`), not 403.
  - Throw `AppError.<factory>()`. Error codes come from `API_ERROR_CODES` in `packages/contracts/src/errors.ts`;
    `ApiExceptionFilter` shapes the `{ code, message, requestId, details }` body.
  - Services map rows to contract types with a `toX(row)` function (dates become ISO strings). Lists return `{ plural: [...] }`.
  - Security-relevant writes call `AuditService.record(userId, 'entity.verb', { ids })`. It is best-effort and not
    transactional. Metadata holds ids and counts only, never tokens or page text.
  - Retriable POSTs opt in with `@UseInterceptors(IdempotencyInterceptor)` and the `Idempotency-Key` header.
- Request and response shapes live in `packages/contracts` and are imported by all three apps. Schemas that validate
  LLM output are `.strict()`; invalid output becomes uncertainty.
- `packages/policy-engine` stays pure: no network, storage, browser API, clock read or AI call.
- Web: every page is `'use client'`, starts with `const authed = useRequireAuth()` and returns `<AuthLoading />` until it
  is true. Fetch with `apiRequest<T>('/path')` (it adds `/api/v1`, the bearer token and one refresh retry). Style with the
  existing classes in `globals.css`. `@/` maps to `apps/web/src`. Add nav links to `NAV` in `site-header.tsx`.
- Extension: UI surfaces talk to the service worker only through the `WorkerRequest` union in `shared/messages.ts`. The
  worker replies `{ ok: true, data }` or `{ ok: false, error }`. State lives in `chrome.storage.local` behind
  `shared/storage.ts` and `shared/storage-keys.ts`, because MV3 can stop the worker at any time.
- Extension wording and tone follow ADR-0014: the session is the user's own commitment. Lead with their goal, state
  reasons in plain words, never use failure or shaming language, and keep diagnostics behind "Protection details".
  Pure wording and maths for the popup and pause page live in `shared/focus-view.ts`, with tests beside it.
- Product wording: analytics are "behavioural indicators", never a productivity score. Heuristic results are always
  labelled `source: "heuristic"` and `degraded: true`; they are never presented as model output.
- Commits use Conventional Commits, usually with a scope: `feat(web): ...`, `fix(study): ...`, `docs: ...`.
- Record product or structural decisions as a new ADR entry in `docs/decisions/README.md`. Mark provisional values as such.

## How to add a feature
1. **Contract**: add the zod schema and type in `packages/contracts/src/<area>.ts`, export it from `index.ts`, then run
   `pnpm build:packages`.
2. **Schema**: edit `apps/backend/src/db/schema.ts` and add a migration under `apps/backend/drizzle` (read the
   `db:generate` gotcha first). Run `pnpm db:migrate`.
   - A user-owned table needs a foreign key to `users` with `onDelete: 'cascade'`, because account deletion relies on
     the cascade. Add the table to `AccountService.export` too.
3. **Backend**: add `modules/<area>/` with module, controller, service and repository, and register the module in
   `app.module.ts`. Add the Swagger tag in `main.ts`.
4. **Web**: add `apps/web/src/app/<area>/page.tsx` and a `NAV` entry.
5. **Extension**: add a `WorkerRequest` variant and handle it in `background/index.ts`.
6. **Tests**: put unit tests beside the code as `*.test.ts`. Extend `api.integration.ts` or `study.integration.ts` for
   journeys and cross-user isolation.
7. Run `pnpm typecheck`, `pnpm test:unit` and `pnpm test:integration`. Update `docs/api.md` and add an ADR if a decision
   was made.

## Gotchas and do-not-touch areas
- **Workspace packages are consumed from `dist/`** (`main: dist/index.js`, CommonJS). After editing anything in
  `packages/*`, run `pnpm build:packages` or keep `pnpm dev:packages` running. Otherwise the backend, web, extension and
  tests keep using the old build. `pnpm dev` builds packages once and then watches only `apps/*`.
- `ai/eval` imports the **compiled** backend (`apps/backend/dist`). Its scripts build the backend first.
- **`pnpm db:generate` will probably emit changes that are already applied.** `drizzle/meta` holds snapshots for `0000`
  and `0001` only; `0002`-`0007` were written by hand and added to `_journal.json`. This was inferred from the files and
  not run. Review any generated SQL, or write the migration by hand and add a journal entry whose `when` is later than
  the last one. There are no down migrations.
- Never weaken the hardening triggers to make a write pass. Only `AccountService.delete` may delete policy snapshots; it
  sets `focusguard.allow_snapshot_delete` for its own transaction (ADR-0013).
- **Integration tests write to whatever `DATABASE_URL` points at.** They register `it-<uuid>@example.com` users and set
  `NODE_ENV=test` and `EMERGENCY_COOLDOWN_SECONDS=0`. Run them only against a local or CI database. They fail, rather
  than skip, when Postgres is down; the comment in `vitest.integration.config.ts` says otherwise.
- **`pnpm keys:generate --write` rotates the signing key on every run.** Rebuild the extension afterwards. Policies
  signed with the old key stop verifying unless it is kept as the previous key. Existing JWT secrets are not overwritten.
- The signing private key belongs only in backend env. Never put it in the web app or the extension.
- The API and the extension must agree on keys: the backend refuses to start if the private key does not derive the
  configured public key, and the extension rejects a policy whose `keyId` is not in its bundled keyring.
- The backend assumes **one instance**: `RateLimitService` and the classifier circuit breaker are in memory, and the
  retention timer (`events/retention.service.ts`) is a `setInterval`. Daily classifier budgets are in the `daily_usage`
  table, so they survive a restart.
- `test:classifier` always evaluates `HeuristicClassifierProvider` (hard-coded in `ai/eval/src/run.ts`), not the
  configured provider. The README says otherwise.
- Adding an LLM provider touches two places: the factory in `classification.module.ts` and the HTTP calls in
  `study-ai.service.ts`.
- `build.mjs` copies the manifest, HTML, CSS and icons into `dist` by an explicit list. A new static file or entry point
  needs a line there and, where relevant, in `manifest.json`.
- **`pnpm test:e2e`** (`apps/extension/e2e/`) starts its own backend (random port, `CLASSIFIER_PROVIDER=mock`,
  cooldown 0), builds a throwaway extension with `EXTENSION_OUT_DIR`, and drives it in Playwright's Chromium. It needs:
  Postgres up with migrations applied, signing keys in `.env`, and Playwright's Chromium installed. It writes a real
  `e2e-<uuid>@example.com` user to whatever `DATABASE_URL` points at and deletes it afterwards.
  - `playwright-core` is pinned to `1.63.0` because that is the release whose Chromium revision (1243) is the one
    installed here. A different version looks for a different browser build. The headless shell cannot load
    extensions, so the harness uses `channel: 'chromium'`.
  - Hosts ending in `.example` are mapped to localhost by a Chromium flag; no real site is contacted.
  - The classifier is `mock`: a page title containing BLOCK is blocked, ALLOW is allowed, anything else is unsure.
  - The in-page question lives in a closed shadow root on purpose (a page script must not read the user's goal), so the
    tests read it through the DevTools protocol (`AskProbe`). Do not switch it to an open root to make tests easier.
  - CI does not run it. The runner would need `playwright-core install --with-deps chromium`.
  - The worker's break handling is covered by `background/breaks.test.ts` against a fake `chrome`; a real break needs
    25+ minutes, so it is on the manual checklist in `docs/development.md`.
- Planned breaks (ADR-0015): the windows are in the signed policy as `breaks`, which is omitted (not empty) when there
  are none. Anything in the worker that installs DNR rules must respect `activeBreak(policy, trustedNow)`: the minute
  tick calls `restoreEnforcement`, which would otherwise switch blocking back on mid-break. `applyBreakState`
  (`background/breaks.ts`) owns the transitions, notifications, the next-boundary alarm and the badge.
- `apps/extension/fonts/` holds the dashboard's two typefaces (Bricolage Grotesque, Figtree, OFL, latin subset). They are
  copied to `dist/fonts` by `build.mjs` and loaded by the popup and pause page. The in-page question uses system fonts
  because a page's CSP can block extension fonts.
- `build.mjs` lets environment variables override `apps/extension/.env` (`VITE_API_BASE_URL`, `VITE_POLICY_PUBLIC_KEYS`)
  and `EXTENSION_OUT_DIR` redirects the output. The e2e harness relies on both.
- A new manifest permission makes Chrome prompt store users on update. `notifications` was added for the
  end-of-session notice (ADR-0014); explain any new permission in `docs/privacy.md`.
- Generated or derived, do not edit: `**/dist/`, `apps/web/.next/`, `apps/web/next-env.d.ts`, `pnpm-lock.yaml`,
  `apps/backend/drizzle/meta/*_snapshot.json`.
- Stale documentation, where the code is right:
  - `docs/architecture.md` and `docs/api.md` omit Study Focus Mode, the `summaries` module and the Ollama provider.
  - Swagger has no `study` tag.
  - A comment in `next.config.js` points to `src/lib/server-config.ts`, which does not exist.
  - ADR-0011 says CI runs lint; it does not.
- The two PDFs in the repo root (product requirements, technical architecture) are the original source documents, and
  were read on 2026-12-19. They are untracked. Code comments and ADRs cite their IDs (FR-C3, FR-O4, NFR-5...). Where
  they disagree with the code, the code and the ADRs take precedence.
- No deployment, store submission or pilot has been done from this repository. Privacy controls have had no legal review.

## Open questions
- Should lint be set up (ESLint for web, a real script for the extension) and added to CI, or should the dead scripts go?
- Should `drizzle/meta` snapshots be regenerated so `db:generate` works again, or are hand-written migrations the rule?
- `task_plans` exists in the schema but no backend code reads or writes it. `session_devices` and `task_plans` are not
  in `AccountService.export`. Are both intended?
- Should `test:classifier` evaluate the configured provider, as the README states?
- ADR-0009 (120 s emergency cooldown) and ADR-0010 (30-day retention) are provisional and wait on a product decision.
- The Node target: `engines` says `>=22`, CI uses 22, and local development has used 24.
- Should CI run `test:e2e`? It needs Chromium and Postgres on the runner and has not been tried there.
- Study Focus Mode, the dashboard and the popup all offer the same three break presets. Should the presets be
  configurable, or should breaks adapt to the user (ADR-0015 rules out changing a signed policy mid-session)?

## Working rules for Claude
- At the start of every session, read this file first, then read the files relevant to the task before changing any code.
- If this file looks out of date compared to the code, say so and offer to update it.
- Follow the conventions above and match the style of the surrounding code.
- After making changes, run `pnpm typecheck` and the relevant tests listed above.
- Never commit secrets. Never push, merge or deploy without asking me first.
- Ask before large refactors, dependency upgrades or deleting files.
