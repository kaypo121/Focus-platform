# Security

## Authentication

- Email + password registration; passwords hashed with **argon2id** (`@node-rs/argon2`), never stored or logged in plain text.
- Short-lived JWT access tokens (default 15 min, HS256 with a 32+ byte secret; issuer/audience checked).
- Opaque refresh tokens: random 32-byte values, stored only as a peppered SHA-256 hash, rotated on every refresh. Reuse of a rotated token revokes the whole token family.
- Login and registration rate limited per IP/email; classification separately rate limited per user.
- Email is normalised and unique; login returns a generic invalid-credentials error.

## Authorisation

- A global auth guard requires a bearer token on every route except explicit `@Public()` routes.
- User ids always come from the verified token, never the body.
- Every repository lookup is scoped by `userId`; cross-user resource access returns 404. Session operations additionally require the bound `deviceId`.
- Integration tests assert cross-user isolation for sessions, goals, classification, prepare, and feedback.

## Session integrity

- The backend signs an immutable policy snapshot with **Ed25519**. The private key only exists in backend configuration/secrets; the extension bundles only the public key.
- Verification order: schema/shape → signature → user/device/session identity → minimum policy version → time window. Failures are typed and surfaced as degraded enforcement; an unverifiable policy is never enforced.
- Key ids support rotation; the previous public key remains in the ring during the rotation window.
- Policy snapshots are append-only at the database level.
- Committed `start_at`, `scheduled_end_at`, `duration_minutes`, `strictness` are immutable at the database level; only documented status transitions are allowed.
- Early exit from an active session requires an emergency request and a **signed release** verified by the extension. A locally fabricated release cannot unlock a session.
- Client-reported completion is accepted only after the committed end time, judged by the server clock.

## Time integrity

The extension stores a server/local offset and a monotonic high-water mark. Backward clock shifts never increase remaining time. Forward clock manipulation while fully offline can end local enforcement early; when the device reconnects, the heartbeat reports local/high-water times and the backend records `tamper.clock_rollback_detected` when appropriate. This is explicitly a limitation of consumer extensions. Planned break windows are part of the signed policy and are applied from trusted time, so a changed clock cannot start, extend or skip one, and an edited window fails signature verification.

## Tamper detection

- Heartbeats report enforcement status, installed rule count, policy verification, permission state, and pending events. The dashboard shows the reported status; it never assumes "ok".
- Missing heartbeats leave `last_seen_at` stale, which the UI surfaces.
- Permission loss, rule installation failure, policy verification failure, and clock rollback are recorded as degraded/tamper signals.

A consumer extension **cannot** prevent: extension removal, extension disabling, browser reset, another profile, another device, or OS-level interference. The product claims friction and detection, not impossible prevention.

## Prompt injection

- All extracted page text is untrusted data.
- The classifier receives no tools and cannot call APIs or modify policy.
- Output is validated with a strict Zod schema; unknown keys are rejected. Invalid output is treated as uncertainty (allow-with-prompt).
- Manual rules and session rules are evaluated **before** any AI result, and AI can never reopen a manual block.
- The signed policy, not the model, is the source of truth.

## Secrets handling

- `.env` files are gitignored; `.env.example` contains placeholders only.
- The signing private key, JWT secret, refresh pepper, and provider API key exist only in backend configuration.
- `pnpm keys:generate --write` writes the private key only to the backend env and the public key to the extension env.
- Rotate secrets by issuing new keys/secrets, keeping the previous verification key for a defined window, then removing it.

## Logging

Structured logs with request ids and an explicit field allow-list: method, path, status, duration, request id, user id, event names, error class. Never logged: access/refresh tokens, signing keys, passwords, page extracts, private messages. Provider errors are reduced to an error class.

## Database and backups

- Least-privilege database user in production (application role limited to the schema; migrations run with a migration role).
- TLS to managed PostgreSQL (`sslmode=require`).
- Encrypted managed backups with a documented retention window; restore is tested by restoring into a fresh database and running the integration suite.
- Account deletion removes all owned rows in one transaction; audit rows keep the action with `user_id` set null.

## Known residual risks

- Per-process in-memory rate limits and budgets can be multiplied by running many API instances (documented; Redis is intentionally out of MVP scope).
- A determined user with local machine access can alter extension storage or uninstall the extension. Verification limits accidental/naive tampering, not a fully compromised client.
- Provider-side data handling is governed by the chosen LLM provider; only minimal signal data is sent, but legal review is still required before launch.
- Legal compliance (Ghana Data Protection Act, GDPR where applicable) is **not** certified by this implementation.
