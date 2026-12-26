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

## ADR-0014 — Same rules, different footing: the extension speaks as the user's own commitment

**Context:** The first extension UI met the enforcement requirements but read as a lockout: a red stop icon, "This page is blocked", raw reason codes, a session that ended in silence, and "Emergency exit" as the only action. Research on digital self-control tools points one way. People want commitment devices (78% set binding limits unprompted; Allcott, Gentzkow & Song 2022), but controlling wording and unexplained restrictions provoke reactance and uninstalls (Steindl et al. 2015; Lyngs et al. 2022; Kovacs et al. 2018). Showing the user's own goal and an alternative action makes leaving a distraction more likely (Hiniker et al. 2016), progress feedback helps goal attainment (Harkin et al. 2016), and judgemental or failure messaging backfires (Lyngs et al. 2022).
**Decision:** No enforcement rule changes. Manual blocks still have no bypass, AI blocks keep the one-click logged override, strict sessions still cannot be paused or shortened, and early exit still needs a reason and a cooldown. What changes is presentation:
- The block page is a pause page. It leads with the user's goal and a ring showing how much of the committed time is served, states the reason in plain words, makes "Back to work" the main action, and says when the page opens again. It opens up by itself when the session ends.
- An uncertain page stays open and shows one short question, "Is this part of <goal>?" (PRD FR-C3). It uses the `promptSeconds` already in the signed policy and is asked once per site per session, so it cannot nag.
- A session that runs to its end raises one notification and leaves a finish summary in the popup. This adds the `notifications` permission.
- The popup uses plain words. Protection is shown as Protected, Partly protected or Not protected (PRD FR-C6), with diagnostics behind "Protection details". Stopping early is worded neutrally.
- The session summary returns `overrideLog` so overrides can be reviewed after the session (PRD FR-O4).
**Consequences:** The wording principles are extrapolated from persuasion and health-behaviour research; no study tests supportive against controlling wording inside a blocker, so the pilot should measure completion, override and week-4 retention against the old UI if possible. A new permission triggers a Chrome permission prompt on update for store installs. Planned breaks chosen before commit are deliberately left out: they would change the signed policy, the policy engine and the backend.

## ADR-0015 — Planned breaks are committed in advance and signed into the policy

**Context:** ADR-0014 changed how the extension feels but not what it enforces. Research on blockers (Mark et al. 2018) found that people with high control over their work skipped breaks and reported more stress when distractions were blocked, and users of blockers ask for enforcement that does not feel coercive (Lyngs et al. 2022). The PRD, though, forbids any pause or shorten control in a strict session (FR-S5, acceptance criteria), so a break cannot be something the user starts mid-session.
**Decision:** A break plan ("5 min off after every 25", presets 25/5, 50/10, 90/15, or none) is chosen before the session is committed. At start, the server turns it into fixed windows (`planBreaks`, `packages/contracts/src/breaks.ts`) and writes them into the signed policy as `breaks: [{ startAt, endAt }]`. A break is only planned when at least 5 minutes of focus remain after it, so a session never ends on a break. Inside a window the pure engine returns `allow` with reason code `break` (after the essential-pages check, before manual rules), and the extension switches its declarativeNetRequest rules off and back on at the boundaries, notifies the user at each, and shows "On a break" instead of "Protected".
- The field is omitted, not empty, when there are no breaks, and the policy schema version is unchanged, so a session without breaks is byte-identical to one signed before this change and an older extension still verifies it.
- The windows are inside the signature, so a tampered window fails verification like any other edit. The extension decides from trusted time, so a changed system clock cannot start, extend or skip a break.
- No control in a running session can add, move or end a break. Strict still means no pausing or shortening.
- `focus_sessions.break_plan` (migration `0007`) stores the plan only so it can be shown back; enforcement reads the policy, never that column.
**Consequences:** Breaks relax enforcement by design, so completion and override metrics in the pilot should be compared with and without them. Study Focus Mode supports the same plan through its prepare request. The toolbar badge (minutes left, "rest" on a break) is derived from the same policy and time. Not covered: breaks that adapt to the user's behaviour; they would need a policy change mid-session, which the signed, immutable policy rules out.

## ADR-0016 — Briefly let search destinations settle before asking the classifier

**Context:** The content script runs at `document_idle`. A destination opened from a search result can still show a placeholder title such as "Home" and no description at that instant, then replace them a moment later. A single snapshot therefore sent generic or missing evidence to the classifier; the deterministic signal guard correctly failed open and the unrelated page stayed available. Re-running classification later is possible, but waiting on the AI before showing a page is not: MV3 cannot synchronously gate a navigation on an async decision, and an uncertain result must never block.
**Decision:** Re-read the same small page fields (title, description/heading, video metadata) for at most about two seconds (9 attempts at 250 ms), stopping early as soon as a title, extract or video field identifies the page. The settling helper is a signal-quality check only: it changes no policy, permission, cache key, confidence gate or decision type. Generic placeholders mirror the backend guard conservatively; if nothing meaningful appears, the existing uncertainty path still applies.
**Consequences:** Pages with late metadata now reach the classifier with the evidence a person sees, so confident, policy-authorised AI blocks work on the destination rather than on the placeholder. Generic pages show the existing question roughly two seconds later than before; that is a bounded, non-blocking delay. Pages that identify themselves even later remain non-blocking with a prompt by design. Regression coverage lives in the extension helper tests and the `destination` evaluation dataset.

## ADR-0017 — No self-override on the pause page; learning resources are configured before the session

**Context:** ADR-0014 and the original PRD kept a one-click "This is part of my goal" override for AI blocks, with manual blocks left absolute. That override is the fastest way out of a committed session at exactly the moment of impulse: the block page itself offered the way around the block, and the extension stored an `overrides` grant in `chrome.storage.local` that the worker consulted on later page loads. The product goal is a commitment device; corrections should improve future sessions rather than dissolve the current one. At the same time, page-level classification cannot know in advance about a specific lecture, tutorial or documentation page, and allowing an entire mixed platform would be too broad.
**Decision:** Remove the self-override completely. Supersedes the override clause of ADR-0014; manual and AI blocks both stay closed for the whole session (except planned breaks and emergency release).
- The block page has no override button or handler. `recordOverride` is removed from the worker request union and `EXTENSION_PAGE_ONLY`; the worker never reads the legacy `overrides` key. The key is deleted on every signed-policy commit and on session clear.
- "Wrong call? Tell us" remains on AI blocks (hidden for manual blocks) and only records feedback on the backend; it never changes the active signed policy and never navigates to the page.
- Legitimate learning resources are configured before the session (popup, web session creation and Study Focus Mode). Inputs are bare domains (allow host and subdomains) or full `http(s)` page links (allow the exact normalised page identity, so a shared platform is not opened wholesale). The server normalises them into `sessionRules.allowDomains` and optional `sessionRules.allowPages` in the signed policy. They are stored in the existing `focus_sessions.extra_restrictions` JSON column with `effect: 'allow'`, so no schema migration is needed and old rows default to blocks; they are never written to standing restrictions.
- Policy priority is unchanged: essential pages, planned break, manual rules, session allowlist, AI classification, uncertainty. A manual restriction always beats a learning resource, and conflicting entries are left out of the signed allowlist with a preview warning.
**Consequences:** A user who discovers a legitimate learning page mid-session cannot open it until a break, expiry or emergency release; the block page tells them to add it before their next session. The legacy `overrides` key may remain in old browser profiles until the next session commit/clear, but nothing reads it. Rows written before this change remain valid because `effect` is optional and defaults to `block`, and policies without `allowPages` stay valid. Covered by policy vectors, request validation tests, storage cleanup tests, integration journeys and the extension E2E flow.
