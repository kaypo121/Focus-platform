/**
 * Single source of truth for every chrome.storage.local key the extension uses.
 * Keeping them here prevents silent drift between the service worker, popup and
 * content script, and makes the persisted shape auditable.
 */

export const STORAGE_KEYS = {
  /** Persisted authenticated session (tokens + user + device). */
  auth: 'auth',
  /** The active committed session envelope (policy + signature + meta). */
  activeSession: 'activeSession',
  /** Persisted time state: clock offset plus trusted/local high-water marks (ms). */
  highWaterMark: 'highWaterMark',
  /** Server/local clock offset in ms (serverTime - localTime). */
  clockOffsetMs: 'clockOffsetMs',
  /** Last time a successful heartbeat was sent (ISO string). */
  lastHeartbeatAt: 'lastHeartbeatAt',
  /** Current enforcement status snapshot for the popup. */
  enforcementStatus: 'enforcementStatus',
  /** Queue of pending analytics events. */
  eventQueue: 'eventQueue',
  /** Local classification cache (pageIdentity -> cached decision). */
  classificationCache: 'classificationCache',
  /** Local override grants for AI blocks in the active session. */
  overrides: 'overrides',
  /** Persisted emergency release once verified. */
  emergencyRelease: 'emergencyRelease',
  /** Popup/UX preferences. */
  preferences: 'preferences',
  /** Monotonic counter used to detect rollback of the local clock. */
  lastTickAt: 'lastTickAt',
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];