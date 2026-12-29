# Privacy

## Data we collect

- Account email, display name (optional), argon2id password hash.
- Goals: title and description you write.
- Restrictions: domains and categories you choose.
- Focus sessions: goal title, timing, duration, strictness, completion status, emergency release metadata, and session-scoped configuration you choose (extra restrictions and learning-resource domains/page links).
- Session-scoped learning resources are stored with the session row and are never written to your standing restrictions; they stop applying when the session ends.
- During **active sessions only**: page URL, hostname, path, title, a short text extract (max ~1200 characters), and YouTube video title/channel/description where available.
- Classification decisions: decision, category, confidence, reason code, source, model version, latency.
- Device/enforcement health: device type/name, last seen, enforcement status, degraded reason, pending event count, clock-skew diagnostics.
- Feedback you explicitly submit ("this page was actually relevant/irrelevant").

## Data we never collect

- Screenshots or screen recordings.
- Keystrokes, passwords, form contents.
- Private messages or full page bodies.
- Continuous browsing history outside active sessions.
- Any page content in analytics events (the event payload schema has no free-text field).

## Why the extension needs permissions

| Permission | Why |
|---|---|
| `storage` | Persist the active session, signed policy, rules, time high-water mark, cache, event queue and local enforcement diagnostics (session/rule ids, counts and timestamps only, never page content). |
| `alarms` | End sessions on time even if no tab is open and the service worker sleeps. |
| `declarativeNetRequest` | Enforce manual domain/category blocks for top-level and iframe navigations in the network stack before pages load. |
| `webNavigation` | Detect top-level and history-state navigations for goal-aware decisions. |
| `tabs` | Redirect an already-open page that matches a manual restriction as soon as a session is committed or becomes active (even before its next navigation), recover the original URL after a block redirect, re-check a tab when you switch to it or it finishes loading and when a break ends, and close a set-aside tab when you choose "Back to work". |
| `notifications` | Tell you once when a session ends or a planned break starts/ends. No other notifications are sent. |
| Host permissions (`http/https`) | The extension only protects the sites you browse; it cannot judge a page it cannot see. Content scripts declared in the manifest extract the minimal page signals. |

## How classification data is used

Page signals are sent to the FocusGuard backend only while a session is active, and only to decide relevance to the active goal. The backend first applies deterministic rules and a goal-scoped cache; an LLM provider is called only when needed and only receives the minimal signal. Output is schema-validated. No page text is written to logs or analytics. Extension diagnostic logs contain only session/policy identifiers, rule ids, configured restriction labels, counts, outcomes and timestamps.

## Retention

- Raw activity events: `ACTIVITY_RETENTION_DAYS` (default **30 days**; ADR-0010). Aggregated summaries are retained.
- Classification cache: `CLASSIFICATION_CACHE_TTL_DAYS` (default 14 days).
- Session records, goals and restrictions: retained until you delete them or your account.
- Backups: encrypted managed backups retained for 7 days by the deployment model described in `docs/security.md`; deleted data disappears as backups rotate.

## Your controls

- **Export**: Settings → Export data downloads a JSON copy of your account, goals, restrictions, sessions, policy snapshots, events, classification results, feedback, summaries and audit logs. Password and token hashes are never included.
- **Delete**: Settings → Delete account requires your password and the word `DELETE`. It removes all owned records in one transaction, including append-only policy snapshots via a sanctioned database bypass. Audit actions are retained with the user reference cleared.
- **Feedback**: You can mark an AI block as wrong from the block page ("Wrong call? Tell us"); feedback is stored for evaluation and future configuration and does not unlock the page.
- **Analytics**: Only operational/product events; no advertising or cross-site tracking. There is no third-party analytics script in the dashboard.

## Legal

This document describes technical behaviour, not legal certification. Ghana's Data Protection Act and GDPR (where applicable) require legal review, a lawful basis, processor agreements (hosting, database, LLM provider), and a published privacy policy before public launch. No such approval is claimed here.

## Changes

Privacy-relevant changes should update this document and `docs/decisions` together.
