/**
 * Build-time and runtime configuration for the extension.
 *
 * `__POLICY_PUBLIC_KEYS__` is replaced by esbuild at build time from
 * VITE_POLICY_PUBLIC_KEYS. The private signing key is never bundled.
 */

declare const __POLICY_PUBLIC_KEYS__: Record<string, string> | undefined;
declare const __API_BASE_URL__: string | undefined;
declare const __WEB_BASE_URL__: string | undefined;

export type Keyring = Record<string, string>;

function readPublicKeys(): Keyring {
  try {
    if (typeof __POLICY_PUBLIC_KEYS__ !== 'undefined' && __POLICY_PUBLIC_KEYS__) {
      return __POLICY_PUBLIC_KEYS__;
    }
  } catch {
    // fall through
  }
  return {};
}

/** API base URL. Injected from VITE_API_BASE_URL at build time. */
function readApiBaseUrl(): string {
  try {
    if (typeof __API_BASE_URL__ !== 'undefined' && __API_BASE_URL__) return __API_BASE_URL__;
  } catch {
    // fall through
  }
  return 'http://localhost:4000';
}

/** Dashboard base URL. Injected from VITE_WEB_BASE_URL at build time. */
function readWebBaseUrl(): string {
  try {
    if (typeof __WEB_BASE_URL__ !== 'undefined' && __WEB_BASE_URL__) return __WEB_BASE_URL__;
  } catch {
    // fall through
  }
  return 'http://localhost:3000';
}

export const CONFIG = {
  apiBaseUrl: readApiBaseUrl(),
  webBaseUrl: readWebBaseUrl(),
  keyring: readPublicKeys(),
  /** How often the service worker heartbeats while a session is active (ms). */
  heartbeatIntervalMs: 60_000,
  /** How often queued events are flushed (ms). */
  eventFlushIntervalMs: 30_000,
  /** Alarm name for the session end. */
  sessionEndAlarm: 'focusguard-session-end',
  /** Alarm name for the periodic maintenance tick. */
  maintenanceAlarm: 'focusguard-maintenance',
  /** Alarm name for the next planned-break boundary (a break starting or ending). */
  breakAlarm: 'focusguard-break',
  /** Maximum events queued locally before oldest are dropped. */
  maxQueuedEvents: 5_000,
  /** Clock skew tolerance when reconciling server time (ms). */
  clockToleranceMs: 60_000,
} as const;

/** Returns the keyring with the current + previous verification keys. */
export function verificationKeyring(): Keyring {
  return CONFIG.keyring;
}