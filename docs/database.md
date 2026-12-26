# Database

PostgreSQL is the single source of truth. UUID primary keys, UTC timestamps (`timestamptz`), Drizzle ORM, committed SQL migrations in `apps/backend/drizzle`.

Apply migrations: `pnpm db:migrate` (connects with `MIGRATION_DATABASE_URL`, the owning/admin role). Generate after schema changes: `pnpm db:generate`.

The runtime API connects with `DATABASE_URL` as a least-privilege role (`focusguard_app` by default: `NOSUPERUSER`, `NOBYPASSRLS`, DML-only grants, no access to the `drizzle` schema). After migrations, `pnpm db:provision-app-role` sets its password from `APP_DATABASE_PASSWORD` and re-applies grants; migration `0008_least_privilege_app_role_and_fk_indexes.sql` creates the role and default privileges.

## Tables

| Table | Key columns | Notes |
|---|---|---|
| `users` | `id`, `email` (unique), `password_hash`, `display_name` | argon2id hashes. |
| `refresh_tokens` | `id`, `user_id`, `token_hash` (unique), `family_id`, `expires_at`, `revoked_at`, `replaced_by_token_id` | Rotation + reuse detection. |
| `devices` | `id`, `user_id`, `type`, `name`, `public_key`, `last_seen_at`, `enforcement_status`, `degraded_reason`, `pending_events` | Registered extension. |
| `goals` | `id`, `user_id`, `title`, `description` | |
| `restriction_rules` | `id`, `user_id`, `kind`, `value` | Unique `(user_id, kind, value)`; `kind` check. |
| `focus_sessions` | `id`, `user_id`, `goal_id`, `goal_title`, `device_id`, `status`, `strictness`, `duration_minutes`, `restriction_ids`, `break_plan`, `start_at`, `scheduled_end_at`, `actual_end_at`, `completed_reason`, `emergency_released` | `break_plan` is the plan chosen before commit (ADR-0015), kept to show it back. Enforcement reads the break windows in the signed policy, never this column. |
| `session_policy_snapshots` | `id`, `session_id`, `version`, `policy_json`, `signature`, `key_id` | Append-only; unique `(session_id, version)`. |
| `activity_events` | `id` (client UUID), `session_id`, `device_id`, `type`, `domain`, `payload`, `occurred_at` | Idempotent by primary key. No page text. |
| `classification_results` | `id`, `session_id`, `user_id`, `goal_id`, `page_identity`, `url_hash`, `decision`, `category`, `confidence`, `reason`, `reason_code`, `source`, `model_version`, `latency_ms` | |
| `classification_feedback` | `id`, `result_id`, `user_id`, `session_id`, `page_identity`, `domain`, `classifier_decision`, `user_label`, `note` | Evaluation signal. |
| `classification_cache` | `id`, `goal_id`, `cache_key`, `decision`, `category`, `confidence`, `reason`, `model_version`, `source`, `expires_at` | Unique `(goal_id, cache_key)`, so cache is goal-scoped. |
| `session_summaries` | `id`, `session_id` (unique), `focused_seconds`, `blocks`, `overrides`, `uncertain`, `decisions`, `completion_status` | Derived from events. |
| `emergency_releases` | `id`, `session_id`, `user_id`, `device_id`, `reason_category`, `reason`, `requested_at`, `available_at`, `released_at`, `key_id`, `signature`, `payload` | |
| `audit_logs` | `id`, `user_id` (nullable), `action`, `metadata` | Security-relevant actions. |
| `idempotency_keys` | `id`, `user_id`, `key`, `endpoint`, `request_hash`, `status_code`, `response_json` | Unique `(user_id, key)`. |
| `daily_usage` | `id`, `user_id`, `day`, `llm_calls`, `prompt_tokens`, `completion_tokens`, `cost_usd` | Unique `(user_id, day)`; LLM budget. |
| `platform_flags` | `key`, `value`, `updated_at` | Runtime kill switch. |

## Relationships

`users 1─*` devices, goals, restrictions, refresh tokens, idempotency keys, usage.
`goals 1─*` sessions (goal deletion sets `focus_sessions.goal_id` to null but keeps `goal_title`).
`devices 1─*` sessions (device deletion sets `device_id` null).
`sessions 1─*` policy snapshots, activity events, classification results, feedback, summaries; `1─1` summary per session.

Account deletion cascades from `users` through every owned table. `audit_logs.user_id` becomes null so security audit history can retain an action without personal data. `classification_results.goal_id` and feedback `result_id` are set null on dependent deletion.

## Indexes

- `focus_sessions (user_id, status)` and `(user_id, created_at)` — active lookup and history.
- `activity_events (session_id, created_at)` and `(type)`.
- `classification_results (session_id, created_at)`, `(user_id, page_identity)`.
- `classification_cache (goal_id, cache_key)` unique, `(expires_at)`.
- `classification_feedback (user_id, created_at)`, `(session_id)`.
- `devices (user_id)`, `goals (user_id)`, `restriction_rules (user_id)`, refresh-token indices, audit indices.
- `classification_feedback (result_id)`, `classification_results (goal_id)`, `emergency_releases (user_id)`, `focus_sessions (task_plan_id)`, `session_devices (user_id)` (migration `0008`).

## Database-enforced invariants (`0001_hardening.sql`)

1. **One active session per user** — partial unique index on `focus_sessions (user_id) WHERE status = 'active'`.
2. **Policy snapshots append-only** — trigger raises on update/delete. Account deletion opts in for its own transaction only (`0002_account_deletion.sql`).
3. **Legal session transitions** — trigger allows only `configuring → ready|active|completed`, `ready → active|completed`, `active → completed|unlocked`.
4. **Committed timing immutable** — once active/completed/unlocked, `start_at`, `scheduled_end_at`, `duration_minutes` and `strictness` cannot change.
5. Closed sets: restriction kind, session status, strictness; confidence in `[0,1]`.

## Transactions

Session commit writes the session transition and the signed snapshot together (`SessionsRepository.startWithPolicy`). Emergency release transitions the session and records the signed release. Account deletion runs in one transaction with the snapshot-delete bypass.

## Retention

- Raw activity events: `ACTIVITY_RETENTION_DAYS` (default 30, ADR-0010), pruned by a background interval in the events module. Summaries keep aggregates.
- Classification cache: `CLASSIFICATION_CACHE_TTL_DAYS` (default 14).
- Backups: encrypted managed backups, retained 7 days by the provider in the documented deployment model; deleted data disappears as backups rotate.

## Migration reversibility

Migrations are forward-only, ordered SQL files tracked by Drizzle. Data-destructive changes should ship with an explicit backfill/rollback note; the schema itself can be recreated from a clean database with `pnpm db:migrate`. Restore is validated by restoring a backup into a fresh database and running the integration suite.
