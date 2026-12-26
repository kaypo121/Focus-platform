# API

Base path: `/api/v1`. JSON requests/responses. All protected routes require `Authorization: Bearer <access token>`.

Interactive OpenAPI: `GET /api/docs` (Swagger UI) when the backend is running.

## Errors

```json
{
  "code": "RESOURCE_NOT_FOUND",
  "message": "Goal could not be found.",
  "requestId": "…",
  "details": {}
}
```

Internal stack traces, SQL errors, provider responses, tokens and page content are never returned. Retriable writes accept an `Idempotency-Key` header (8–128 chars); replayed requests return the stored response with `idempotent-replay: true`.

## Authentication

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/auth/register` | public | Creates account + token pair. Rate limited by IP. |
| POST | `/auth/login` | public | Rate limited by IP + email. |
| POST | `/auth/refresh` | public | Rotates refresh token; reuse is detected and revokes the family. |
| POST | `/auth/logout` | bearer | Revokes one refresh token or all sessions. |
| GET | `/auth/me` | bearer | Current account. |
| GET | `/auth/request-id` | public | Diagnostics echo. |

Tokens: short-lived JWT access token; opaque refresh token stored only as a peppered hash. Plain-text passwords are never stored.

## Devices

| Method | Path | Notes |
|---|---|---|
| POST | `/devices/register` | Extension registers a UUID device id (or receives one). A device id cannot be taken over by another account. |
| POST | `/devices/heartbeat` | Enforcement status, rule count, permissions, local/high-water times, pending events. Returns server time and clock-rollback detection. |
| GET | `/devices` | Devices owned by the caller. |

## Goals

`GET /goals`, `GET /goals/:id`, `POST /goals`, `PATCH /goals/:id`, `DELETE /goals/:id`.

Every read/write is scoped to the authenticated user. Another user's goal id returns 404.

## Restrictions

`GET /restrictions`, `GET /restrictions/:id`, `POST /restrictions`, `PATCH /restrictions/:id`, `DELETE /restrictions/:id`, `GET /restrictions/categories`.

Kinds: `domain` (normalised hostname) and `category` (`social_media`, `games`, `streaming`, `shopping`). Duplicate `(user, kind, value)` is rejected by a unique index.

## Sessions

| Method | Path | Notes |
|---|---|---|
| POST | `/sessions/prepare` | Body: `goalId`, `durationMinutes` (5–480), `strictness`, `restrictionIds[]`, optional `extraRestrictions[]` (`effect: 'block'` by default; `'allow'` entries become learning resources), optional `learningResources[]` (`{ value, label? }`: a bare domain or full page link, ADR-0017), optional `breakPlan` (`{ focusMinutes: 15–120, breakMinutes: 3–30 }`, ADR-0015), `deviceId`. Creates a `configuring` session and returns a full preview (including normalised `learningResources` and conflict warnings) + warnings. |
| POST | `/sessions/:id/start` | Commits transactionally, builds and signs the policy at policy version 1, returns session + policy + signature + keyId. Idempotent for an already-active session. |
| GET | `/sessions/active?deviceId=` | Returns the active session and signed policy, finalising it first if the committed end time passed. |
| GET | `/sessions/:id` | Session detail. |
| GET | `/sessions/:id/summary` | Event-derived summary: focused time, blocks, overrides, uncertain, emergency release, top blocked domains, and `overrideLog` (each override as `{ domain, at }`, oldest first, for review after the session). |
| POST | `/sessions/:id/complete` | Client reports completion; the server clock decides and rejects early completion. |
| POST | `/sessions/:id/emergency-exit` | Requires `deviceId`, a reason category and a 10–500 char reason. First call starts the cooldown; after it elapses, returns a signed release and transitions the session to `unlocked`. |
| GET | `/sessions/history?limit&cursor` | Paginated history with weekly totals. |

Lifecycle: `configuring → ready|active → completed|unlocked`. The database enforces one active session per user, legal transitions, immutable committed timing/strictness, and appends-only policy snapshots.

### Policy shape (abridged)

```json
{
  "schemaVersion": 1,
  "policyVersion": 1,
  "sessionId": "…",
  "userId": "…",
  "deviceId": "…",
  "goal": { "id": "…", "title": "Learn Python", "description": "…" },
  "startAt": "2026-11-28T10:00:00.000Z",
  "endAt": "2026-11-28T10:50:00.000Z",
  "strictness": "strict",
  "manualRules": [{ "id": "…", "kind": "category", "value": "games", "domains": ["…"], "label": "Games" }],
  "essential": { "domains": ["localhost"], "urlPrefixes": ["chrome-extension://"] },
  "sessionRules": { "allowDomains": [], "allowPages": [{ "pageIdentity": "youtube.com/watch?v=…", "label": "Lecture" }] },
  "uncertainty": { "mode": "allow_with_prompt", "promptSeconds": 8 },
  "classification": { "enabled": true, "minConfidence": 0.6 },
  "issuedAt": "…",
  "keyId": "k…",
  "nonce": "…"
}
```

Signature envelope: `{ payload, signature, keyId }`, Ed25519 over canonical JSON.

## Classification and feedback

| Method | Path | Notes |
|---|---|---|
| POST | `/classify` | Body: `sessionId`, `deviceId`, `signal` (url/title/textExtract/video), optional `pageIdentity`. Only works for an active session bound to that device. |
| POST | `/feedback` | Stores a relevant/irrelevant label against a decision for evaluation. |
| GET | `/feedback/stats` | Aggregate feedback counts for operators. |

Classification response fields: `decision`, `category`, `confidence`, `reason`, `reasonCode`, `source` (`rule`/`cache`/`llm`/`heuristic`/`fallback`), `modelVersion`, `pageIdentity`, `latencyMs`, `cachedUntil`.

## Activity

`POST /activity/batch` with `{ events: [...] }` (1–100). Event ids are UUID primary keys, so retries are idempotent. Payloads use a strict allow-list; there is no field that can carry page text. Session ownership and device binding are checked per event.

Event types: `session_prepared`, `session_started`, `session_completed`, `emergency_exit`, `page_decision`, `block_shown`, `override_used`, `decision_marked_wrong`, `enforcement_degraded`, `tamper_detected`.

## Analytics

`GET /analytics/summary` (this week vs last week, classifier operational metrics) and `GET /analytics/history?weeks=`.

These are behavioural indicators, explicitly not productivity scores.

## Account

| Method | Path | Notes |
|---|---|---|
| GET | `/account/privacy` | Collected / never-collected / retention summary shown in Settings. |
| POST | `/account/export` | Full JSON export. Excludes password hashes and refresh-token hashes. |
| DELETE | `/account` | Requires password + `confirmation: "DELETE"`. Cascades through all owned records, including append-only snapshots inside a sanctioned transaction. |

## Flags and health

`GET /flags` — classifier enabled/provider/model/kill switch, cooldown seconds.
`GET /health` — public readiness with database status and server time only (rate limited; provider, environment and latency details are not exposed).

## Authorisation rules

- Every protected endpoint derives the user from the access token; user ids are never accepted from the request body.
- Every ownership lookup is scoped by `userId`; cross-user access returns 404 to avoid resource enumeration.
- Session operations additionally verify device binding.
