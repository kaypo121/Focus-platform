# Production readiness record

Status checked on **2026-12-29**. No production deployment, managed database, hosted Ollama instance, domain or Chrome Web Store submission exists yet. Nothing has been purchased or published.

This file records what was verified locally, what still blocks a production launch, the real-Ollama classifier results, and the hosting options awaiting approval.

## Local verification (staging-equivalent, not production)

Environment: Windows, Node v26.13.1 (CI uses Node 22), pnpm 10.19.0, Docker Postgres 17, local Ollama 0.40.26 with `llama3.2:latest` (2.0 GB blob, 100% GPU on this machine), backend `dist` built with `tsc`.

| Check | Result |
|---|---|
| `pnpm typecheck` | Passed (all 8 workspace projects) |
| `pnpm test:unit` | Passed: 21 + 27 + 31 + 43 + 61 Vitest tests + 33 node tests = 216 |
| `pnpm db:migrate` + `pnpm db:provision-app-role` | Passed; application role is `superuser=false, bypassrls=false` |
| `pnpm test:integration` | Passed: 9 tests (2 files) against real Nest app + Postgres |
| `pnpm test:e2e` | Passed: 16 Playwright tests in real Chromium with the built MV3 extension and the real backend (`CLASSIFIER_PROVIDER=mock`) |
| `pnpm --filter @focusguard/ai-eval gate` | Passed; evaluates `HeuristicClassifierProvider` only |
| Production-style backend boot | Started `apps/backend/dist/main.js`; `GET /api/v1/health` returned `200 {"status":"ok","database":"ok"}` |
| Ollama warm-up in the running app | Logged `Classifier provider: ollama / llama3.2` and `{"event":"ollama_warmup_completed","model":"llama3.2","durationMs":136}` with the model already resident |

Mock and heuristic tests are not evidence that the real Ollama path is production-ready. The real-model evaluation below is.

## AI readiness audit (real Ollama `llama3.2`)

### Cold start and timeout

- Previously reported CPU cold start (~112 s) is longer than the hard `CLASSIFIER_TIMEOUT_MS` cap of 30 s. On this GPU machine a cold `/api/chat` took ~15.7 s (load ~11.1 s); warm calls took ~2 s. A CPU-only host can still take far longer than 30 s on the first load.
- Mitigation added in the working tree:
  - `OLLAMA_KEEP_ALIVE` (default `30m`, validated as an Ollama duration) is sent on every classifier `/api/chat` call and on Study AI Ollama calls.
  - `OllamaClassifierProvider.onModuleInit()` starts a non-blocking `/api/generate` warm-up with `keep_alive` and a 300 s abort timeout, logging `ollama_warmup_completed` or `ollama_warmup_failed`.
  - Unit test added for `keep_alive` and model selection in requests.
  - Startup log now prints `OLLAMA_MODEL` when the provider is `ollama` instead of the misleading `CLASSIFIER_MODEL` (documented default `heuristic-v1`).
- Limits: the warm-up only helps while a host process stays alive and the model stays resident. The model was still loaded (`ollama ps`, ~19 min remaining) from the 30 m keep-alive during verification. A serverless/scale-to-zero host defeats this; the hosted Ollama service needs enough RAM/CPU and a persistent process. First requests immediately after host/provider restart can still time out until warm-up finishes.

### Real-model evaluation results

Commands used (sequential runs, model resident, default 30 s timeout):

```sh
pnpm --filter @focusguard/ai-eval exec tsx src/run.ts --provider ollama --dataset regression --gate
pnpm --filter @focusguard/ai-eval exec tsx src/run.ts --provider ollama --dataset default --gate
pnpm --filter @focusguard/ai-eval exec tsx src/run.ts --provider ollama --dataset destination --gate
```

| Dataset | Scored cases | Accuracy | Precision | Recall | False allow | Provider errors | Avg latency | Gate |
|---|---|---|---|---|---|---|---|---|
| regression (45 cases) | 38 | 0.974 | 1.000 | 0.950 | 0.050 | 0 | ~1.5–2.2 s | **NOT PASSED** |
| default (22 cases) | 20 | 0.850 | 1.000 | 0.700 | 0.300 | 2 | ~2.4 s | **NOT PASSED** |
| destination (3 cases) | 2 | 1.000 | 1.000 | 1.000 | 0.000 | 0 | ~1.9 s | passed |

What failed:

- **Regression**: `F6` ("Learn React in 10 Minutes" title with a celebrity-gossip extract, expected uncertainty) was blocked with confidence 0.95, so the gate failed on "1 insufficient-evidence cases were blocked". `E6` (Italian cooking tutorial with a mathematics goal) was allowed at 0.90 because the model claimed cooking supports "algebraic problem-solving skills"; this was the only confident mistake. Earlier runs varied on the same edge cases (`D6`, `E2`, `E6`), so uncertainty handling is not stable enough to claim the gate passes.
- **Default**: `game-python-tutorial` and `biz-python-tutorial` returned invalid output (`Invalid input: expected string, received null`) and failed strict schema validation; the gate failed on "2 provider errors". Because invalid output becomes uncertainty/allow-with-prompt, this is safe-by-design (it never blocks on a guess) but is a reliability gap. On `regression`, `E6` and one contradictory-metadata case remain confident errors.
- **Destination**: passed. All three real datasets show the gate is not consistently green.

Interpretation: the deterministic policy engine stays authoritative, the uncertainty fallback prevents blocking on failed/uncertain AI calls, and the regression/default runs had zero false blocks. However, the provisional real-model gate is not met for `regression` or `default`, the model still makes confident mistakes on goal-relevance edge cases, and occasionally emits a null field. Do not describe the hosted AI path as production-ready until either the catalogue/prompt/validation path is improved (for example a single retry on invalid output or a better `llama3.2` configuration) or these known limits are explicitly accepted for a pilot. Keep `llama3.2`/Ollama; do not swap providers.

## Security and production configuration notes

- Use fresh production secrets and signing keys. Never reuse local `.env` values and never put `POLICY_SIGNING_PRIVATE_KEY` in the web app or extension. The extension only receives `VITE_POLICY_PUBLIC_KEYS` (public keyring).
- The extension build currently in `apps/extension/dist` was built from local `.env` values pointing at localhost. It must be rebuilt with the final HTTPS API and web URLs and the production public keyring before any distribution or store upload.
- `CORS_ORIGINS` must include the public web origin and `chrome-extension://*` for the extension. `TRUST_PROXY_HOPS` should match the hosting proxy (0 direct, 1 for one proxy/Vercel). Swagger is disabled when `NODE_ENV=production`.
- Neon/local Postgres: runtime traffic must use the least-privilege `focusguard_app` role; `MIGRATION_DATABASE_URL` is owner/admin only and is used by `pnpm db:migrate` and `pnpm db:provision-app-role`. Deployment must not silently weaken migration `0008` grants. TLS (`sslmode=require`) is expected for managed Postgres.
- Backend in-memory assumptions (single instance): `RateLimitService`, classifier circuit breaker and the events retention `setInterval` are per process. A serverless/multi-instance deployment changes these semantics. The retention timer will not run reliably on Vercel Functions, and rate limits/circuit-breaker state are not shared.
- Uncommitted deployment scaffolding exists in the working tree (`vercel.json`, same-origin web API changes, startup/keep-alive changes). It has not been committed, pushed or tested against the real Vercel platform. If Vercel Services is used, the serverless caveats above apply and hosted Ollama must still be reachable at a public URL.
- Web tokens are stored in `localStorage` (documented residual risk); keep CSP/HTTPS in place.

## Hosting options (awaiting approval; no paid service activated)

Costs checked against provider pages on 2026-12-29 and shown in USD unless noted; taxes/VAT excluded. Ghana payment accessibility depends on an international Visa/Mastercard or provider-specific billing support; none of these accounts has been created yet.

| Option | Hosts | Provider, why | Expected monthly cost | Extra usage charges | Free alternative |
|---|---|---|---|---|---|
| A. Vercel + Neon + Fly Ollama (matches current worktree `vercel.json`) | Vercel: Next.js web + NestJS API services; Neon: managed Postgres 17; Fly.io: Ollama `llama3.2` | Existing repo already has Vercel multi-service config; Neon is managed Postgres with no card on Free; Fly keeps Ollama in a persistent Machine close to users (Johannesburg or Frankfurt/London) | Vercel Hobby $0 (personal/non-commercial only) or Pro $20; Neon Free $0 (100 CU-hours, 1 GB storage, 5 GB egress, scale-to-zero after 5 min, 6 h restore); Fly shared-cpu-4x/8x 4 GB ≈ $27–39 + 10 GB volume ≈ $1.50 | Vercel Pro overage billed on demand; Neon Launch ≈ $0.106/CU-hour, $0.35/GB-month storage, $0.09/GB egress beyond allowance; Fly egress $0.02/GB Europe or $0.12/GB Africa; Fly managed Postgres Developer $4 if not using Neon | Vercel Hobby $0; Neon Free $0; Fly free plan limited |
| B. Cheap persistent VPS + Neon + Vercel (or same VPS for web) | One 8 GB RAM VPS: NestJS API + Ollama + Caddy HTTPS (web either on Vercel or same VPS); Neon managed Postgres | Persistent process avoids serverless timer/state problems; one paid host for API + Ollama usually cheaper than separate Fly Machines | 8 GB VPS ≈ €9–35 (~$10–38): Hetzner CX33 €8.99 incl. IPv4 is listed unavailable in Dec 2026; CPX32 4 vCPU/8 GB ≈ €30.49–35.99; other VPS offers ≈ $8–20 (verify stock and card support). Plus Vercel Hobby $0 and Neon Free $0 | VPS overage/traffic/backup fees; domain ≈ $10–15/year if not using free provider subdomains; Neon paid rates as above | Neon Free; Vercel Hobby; free provider subdomains (branded domain optional) |
| C. Fly.io for API + Ollama + web, Neon managed Postgres | Fly persistent Machines for NestJS and Ollama (private network), optional web Machine; Neon Free | All containers persistent; close region `jnb` (or `fra`/`lhr`); avoids Vercel serverless caveats | API shared-cpu-1x 1 GB ≈ $6.70; Ollama 4 GB ≈ $27–39; volume ≈ $1.50; Neon $0; web shared-cpu-1x 512 MB ≈ $3.70 (or Vercel Hobby $0) → ≈ $35–50 | Fly egress/region multipliers, volumes $0.15/GB, dedicated IPv4 $2/mo (shared IPv4 free), Neon paid rates | Neon Free; Fly free allowances ($5/mo usage after card, not enough for a 4 GB Ollama machine long-term) |

Recommendation: **Option B** or **Option A/C without serverless for the backend** is needed for a reliable persistent NestJS + Ollama service. Option A as drawn on Vercel is the cheapest and already has config, but its serverless execution conflicts with the backend's documented single-instance rate limiter, circuit breaker, retention timer and Ollama warm-up; it is acceptable only for a light pilot with those limits accepted, or after refactoring the backend to be stateless/externalising timers and state. Managed Postgres is Neon Free in every option (no card required); the only unavoidable recurring cost is a persistent Ollama capacity host, unless a genuinely usable free ARM/VPS allowance is obtained.

Chrome Web Store: publishing requires one-time **$5** developer registration and Google 2FA; no fee has been paid and no submission is planned without explicit approval. Distribution without publishing is possible by sharing the built extension folder/zip for unpacked loading, but end users then need developer-mode steps.

## Actual cost record

| Date | Item | Provider | Status | Amount |
|---|---|---|---|---|
| 2026-12-29 | Local verification only | local Docker/Ollama/GitHub | complete | $0 |
| — | Hosting, domain, database, hosting Ollama, Chrome Web Store | none activated | awaiting approval | $0 |

## Remaining manual actions (in order)

1. **Choose and approve a hosting option** (A, B or C) and a maximum monthly budget. Say whether Vercel Hobby's non-commercial restriction is acceptable or whether Vercel Pro at $20/month is required; if choosing a VPS, approve its provider and price. Approve any domain purchase separately (≈ $10–15/year) or state that free provider subdomains are acceptable.
2. **Create a Neon account** at <https://neon.tech> (Free plan, no card), create a Postgres 17 project in the nearest region (for Ghana, `eu-central-1` Frankfurt is a reasonable default), keep the owner/admin connection string private as `MIGRATION_DATABASE_URL`, create the runtime role credentials (`APP_DATABASE_USER`, `APP_DATABASE_PASSWORD`, 12+ characters) and put them only in local/production secret stores or the provider dashboard, never in chat or git. Tell me when those are in place and I can run `pnpm db:migrate` and `pnpm db:provision-app-role` against Neon and verify the app role.
3. **Create/authorise the compute host account** for the selected option (Vercel via GitHub; Fly.io or VPS with a card; login interactively in a terminal or use provider secret storage). Do not paste tokens or private keys into the conversation. Tell me once the CLI/account is authenticated and the provider/dashboard env vars are ready for me to deploy.
4. **Generate fresh production secrets/signing keys** locally (I can run `pnpm keys:generate --write` only for files kept out of git, or you can generate in the provider dashboard). Keep the signing public key and `keyId` in step with the extension build. Do not reuse the local keyring.
5. **Approve the extension release path**: either rebuild with the final production HTTPS URLs for a local/unpacked pilot, or approve the $5 Chrome Web Store developer account and submission. No store submission will happen without approval and review of screenshots/privacy answers.
6. **After deployment** I will run production smoke tests (`/api/v1/health`, CORS, auth/session flow, real signed policy), a real Ollama classification against the hosted endpoint, extension production build verification, and record actual costs and URLs here.

Exact next action for the user: **reply with the chosen option and budget approval, and state whether a paid domain or Vercel Pro is approved**. Until then no account can be created or paid service activated from this environment.
