# Architecture

## System shape

```text
Chrome / Edge extension ──HTTPS/JSON──► NestJS API ──► PostgreSQL
        │                                   │
        │                                   └──► LLM provider (optional)
        │
        └── local: signed policy + DNR rules + policy engine + storage + alarms
```

The backend never blocks a browser navigation in real time. It prepares sessions, issues signed policies, classifies pages when asked, and records events. The extension is the enforcement client and must keep working when the backend is unreachable.

## Modular monolith (backend)

One deployable NestJS application. Modules communicate through typed service interfaces, not each other's tables.

| Module | Responsibility |
|---|---|
| `auth` | Register, login, refresh rotation, logout, password hashing (argon2id), guards. |
| `devices` | Extension registration, heartbeats, last-seen and enforcement status, clock-rollback detection. |
| `goals` | Goal CRUD, ownership. |
| `restrictions` | Domain/category restrictions, validation, reusable saved blocklists. |
| `sessions` | Prepare/preview, commit, sign policy, lifecycle validation, completion, emergency release. |
| `classification` | Provider adapter, goal-scoped cache, validation, confidence, budgets, circuit breaker, kill switch, feedback. |
| `events` | Idempotent activity ingestion, aggregation, retention. |
| `analytics` | Weekly behavioural indicators and classifier operational metrics. |
| `account` | Export and deletion across all owned records. |
| `flags` | Runtime flags (classifier kill switch) and capabilities. |
| `health` | Public readiness with database status and server time only. |

Layering: controller → validation/auth → service → repository → PostgreSQL.

## Signed policy

On commit the session module builds a versioned `SessionPolicy` (see `packages/policy-schema`):

- schema version, policy version, session/user/device ids
- goal id, title, description
- server `startAt` / `endAt`, strictness
- planned `breaks` windows, only when the user chose a break plan before committing (ADR-0015)
- manual rules expanded to concrete domains (categories expanded server-side)
- essential hosts/prefixes, uncertainty settings, classifier settings
- `issuedAt`, `keyId`, `nonce`

It is serialised with canonical JSON and signed with Ed25519. The private key is backend-only; the public key is bundled into the extension. Key ids support rotation; the previous public key remains accepted during the rotation window.

Snapshots are stored append-only. Verification order in the extension: shape/schema → signature → user/device/session identity → version → time window. A modified or unverifiable policy is rejected, and the extension reports degraded status instead of enforcing it.

## Deterministic policy engine

`packages/policy-engine` exports a pure function:

```ts
evaluateActivity(policy, now, { url, host?, classification? }): Decision
```

No database, network, browser API, storage, or AI access. Fixed priority:

1. Essential browser functions / extension pages.
2. Manual rules — immediate block; AI cannot override.
3. Locked session rules (allowlist of learning resources configured before the session). Manual rules above always win; page rules match only the exact normalised page identity.
4. AI classification, bounded by `policy.classification.minConfidence`.
5. Uncertainty — allow with a prompt; never a silent block.

Shared test vectors live in `packages/test-fixtures`; the engine and backend both use the same package.

## Classification pipeline

1. **Tier 1 — deterministic rules.** The session's policy is evaluated with no classification. Manual blocks and session allowlists resolve without any cache or LLM call.
2. **Tier 2 — goal-scoped cache.** Key = goal id + normalised page identity. A decision cached for one goal is never reused for another. YouTube uses a video-level identity.
3. **Tier 3 — provider.** Only when needed. Behind a `ClassifierProvider` interface (`openai`, `heuristic`, `mock`). Output is parsed with the strict shared Zod schema; invalid output becomes uncertainty.
4. **Controls.** Per-user rate limit, daily call/cost budget, timeout via `AbortController`, circuit breaker, persisted kill switch. Exhausted budget or provider failure returns uncertainty, not a session-breaking error.

The page signal sent to the provider is minimal: domain, path (query stripped except YouTube `v`), title, short extract, and video title/channel/description. No screenshots, full bodies, messages, keystrokes, or passwords. Extracted text is treated as untrusted data; the provider has no tools and cannot modify policy.

## Extension

- **Service worker** owns the active session and is reconstructable from storage (MV3 may terminate it at any time). It verifies/commits policies, installs DNR rules, handles navigation classification, schedules content-end alarms, queues/uploads events, and heartbeats.
- **Declarative Net Request** enforces manual domain/category blocks in the network stack before the page loads (`||domain` filters, main-frame only, well under the 5000 dynamic-rule cap).
- **Content script** runs only during an active session and extracts minimal page signals. Manual blocks never reach it (DNR handles them). AI blocks redirect to the extension's block page.
- **Popup** creates sessions, shows the committed countdown and status, and exposes emergency release. It never exposes pause/shorten/edit controls.
- **Block page** distinguishes manual from AI blocks. There is no self-unlock on either: blocked pages stay closed until the session ends or a planned break starts. AI blocks offer "Wrong call? Tell us", which records classifier feedback for future configuration without opening the page. "Back to work" returns to the previous page or closes the tab and never opens the set-aside URL in pause mode. Legitimate learning resources are configured before the session and become signed session allow rules; manual blocks still win.
- **Persistence**: `chrome.storage.local` for the active session, signed policy, installed-rule status, high-water time mark, classification cache, and queued events. The legacy `overrides` key is no longer read and is deleted on session commit and clear.
- **Resilience**: re-verify and reinstall rules on wake/startup/update; alarms for session end; offline event queue; honest degraded reporting when permissions/rules/policy fail.

The extension also adopts a session committed from the web dashboard: when it has no local session it calls `GET /sessions/active?deviceId=...`, verifies the signed policy, and installs it.

## Time integrity

Server time is authoritative. The extension stores `serverTime - localTime` at reconciliation and a monotonically increasing high-water mark of trusted time. Backward clock movement never grants extra elapsed time. A forward clock jump while offline can end local enforcement early; the discrepancy is detected on reconnect and recorded as a tamper event. This limitation is documented, not hidden.

## Dashboard

Next.js App Router, client-rendered app shell with token refresh. Pages: dashboard, guided session creation, session detail/summary, goals, restrictions, history, settings (devices, privacy, export, deletion). All statistics are labelled behavioural indicators, not productivity scores.

## Data flow: a focus session

```text
Web/Popup: goal, duration, mode, restrictions
  → POST /sessions/prepare  (configuring + preview)
  → POST /sessions/:id/start (transactional commit + signed snapshot)
  → extension verifies + installs DNR rules + schedules alarm
Navigation:
  → DNR blocks manual rules
  → content script asks worker; worker asks /classify if needed
  → policy engine decides; block page or allow
End:
  → alarm fires at committed end → clear rules/session → POST /complete
  → event queue flush → summary recompute
```
