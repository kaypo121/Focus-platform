# Architecture decision records

Numbered records for decisions the source documents left open. Status is `accepted` unless stated. Provisional product values are marked and must be confirmed before the pilot.

---

## ADR-0001 — PostgreSQL as the single database, Docker locally / Neon in production

**Context:** The architecture allows Neon or Supabase and requires PostgreSQL.
**Decision:** Use plain PostgreSQL. Local development runs the `postgres:17-alpine` container in `docker-compose.yml`. Production uses a managed PostgreSQL (Neon-compatible connection string; `prepare: false` is already set for pooled endpoints).
**Consequences:** No provider-specific SDK. Migrations and backups stay portable. Provider choice for staging/production remains an external operational decision.

## ADR-0002 — Drizzle ORM

**Context:** Drizzle or Prisma were both permitted.
**Decision:** Drizzle ORM + `drizzle-kit`, with SQL migrations committed under `apps/backend/drizzle`.
**Consequences:** SQL-first, small runtime, explicit schema. Hand-written hardening SQL (triggers, partial indexes, CHECKs) sits alongside generated migrations.

## ADR-0003 — Classifier behind a provider adapter; LLM optional

**Context:** The product must keep enforcing when the AI is unavailable, and no API key may be required just to develop.
**Decision:** `ClassifierProvider` interface with `openai`, `heuristic` (deterministic non-LLM fallback), and `mock` implementations. Provider is chosen by `CLASSIFIER_PROVIDER`. All output is validated against the strict shared schema; invalid/unavailable results become uncertainty.
**Consequences:** Development and offline operation work without a key. The heuristic is clearly labelled `source=heuristic` and is **not** sold as AI quality. Switching providers does not touch the policy engine or extension.

## ADR-0004 — Goal-scoped classification cache; video-level identity for mixed sites

**Context:** A cached decision for one goal must not leak to another, and YouTube needs per-video decisions.
**Decision:** Cache key is `(goal_id, cache_key)` with a unique index, where `cache_key` is a normalised page identity. YouTube watch URLs normalise to the video id; other URLs strip tracking/query noise. TTL defaults to 14 days.
**Consequences:** Repeated visits are fast and cheap. Different goals reclassify independently. Cache growth is bounded by TTL pruning.

## ADR-0005 — Enforcement split: DNR for manual rules, content-level decisions for AI

**Context:** MV3 cannot synchronously block a navigation on an async server/AI response.
**Decision:** Compile manual domain/category restrictions into `declarativeNetRequest` dynamic rules (main-frame redirects). Use `webNavigation` + a content script to request a goal-aware decision; AI blocks navigate to the extension block page. Manual blocks are never overridable.
**Consequences:** Manual rules are enforced before page load and cannot be bypassed by page script. AI decisions apply shortly after load, which is the strongest supported MV3 behaviour; this limitation is documented. Rule budget is kept well under 5000.

## ADR-0006 — Ed25519 policy signing with key ids and a rotation window

**Context:** The extension must verify session policies and releases without holding a signing secret.
**Decision:** Sign canonical JSON with Ed25519 (tweetnacl). Backend holds the 32-byte private seed; the extension bundles a `keyId → publicKey` map. Config carries an optional previous public key for rotation.
**Consequences:** Modified/forged policies and releases fail verification. Startup refuses to run if the private key does not derive the configured public key.

## ADR-0007 — Server-authoritative time with a client high-water mark

**Context:** Users can change the system clock.
**Decision:** The server sets start/end. The extension stores server/local offset and a monotonic high-water mark; backward clock movement never increases remaining time.
**Consequences:** Naive clock rollback is defeated. A forward jump while fully offline can end local enforcement early; this is detected on reconnect as a tamper signal. Not fully preventable by a consumer extension.

## ADR-0008 — Explicit lifecycle states and database-enforced transitions

**Decision:** `configuring → ready|active → completed|unlocked`; one active session per user; committed timing/strictness immutable; policy snapshots append-only.
**Consequences:** A service bug cannot create parallel active sessions or rewrite a committed session. Early unlock requires a signed emergency release.

## ADR-0009 — Emergency release cooldown: 120 seconds (**provisional**)

**Context:** No exact cooldown was specified.
**Decision:** Default `EMERGENCY_COOLDOWN_SECONDS=120`, configurable per environment. The first request starts the cooldown; after it elapses the backend returns a signed release valid for 10 minutes.
**Consequences:** Prevents impulsive bypass while not trapping a user in a genuine emergency. This is a provisional product decision to confirm in the pilot; it is not presented as a specified requirement.

## ADR-0010 — Raw activity retention: 30 days (**provisional**)

**Context:** Retention period was left to product.
**Decision:** `ACTIVITY_RETENTION_DAYS=30` default, pruned periodically; summaries retain aggregates. Cache TTL 14 days.
**Consequences:** Bounded storage and privacy exposure. Confirm before launch and update `docs/privacy.md`.

## ADR-0011 — Deployment: containerised backend, managed database, managed secrets

**Decision:** Backend ships as a Docker image; web as a Next.js standalone image; PostgreSQL is managed; secrets come from the platform secret store. GitHub Actions runs lint/typecheck/unit/integration/eval/build on PRs and builds images on `main`. Production deploys on version tags with manual approval.
**Consequences:** No vendor lock-in beyond PostgreSQL. No deployment or store submission has actually been performed by this repository.

## ADR-0012 — Session creation available in both the dashboard and the extension

**Context:** The PRD requires a guided web session flow; the extension is the enforcement client.
**Decision:** Both surfaces call the same prepare/start API. The extension adopts a session committed from the web by fetching `GET /sessions/active?deviceId=…`, verifying the signed policy, and installing it.
**Consequences:** Users can commit from the larger dashboard UI and still be enforced in the browser. A web-started session requires a registered extension device; the UI explains this when none exists.

## ADR-0013 — Sanctioned account deletion may cascade through append-only snapshots

**Context:** Snapshots must never be rewritten, but account deletion must remove all personal data.
**Decision:** The immutability trigger still rejects every normal UPDATE/DELETE. `AccountService.delete` runs in one transaction that sets `focusguard.allow_snapshot_delete = 'on'` locally; only that transaction may delete snapshots.
**Consequences:** Append-only holds for all application paths, export and audits, while deletion remains complete and atomic. Covered by the integration test.
