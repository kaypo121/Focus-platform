import { CONFIG } from './config';
import { getItem, setItem } from './storage';
import { STORAGE_KEYS } from './storage-keys';

/**
 * Time integrity.
 *
 * The server controls the official session window. The extension records the
 * offset between server time and local time at reconciliation and keeps two
 * monotonic marks:
 *
 *   - `trustedHighWaterMarkMs` is on the server timeline and is what enforcement
 *     uses. It never decreases, so a backward clock jump cannot grant extra
 *     elapsed time.
 *   - `localHighWaterMarkMs` is on the local clock timeline and is reported to
 *     the backend so it can compare it with `localTime` and detect a rollback.
 *
 * Keeping the two separate avoids mixing timelines: a backward clock jump
 * changes `offsetMs`, but it must not double-count that jump when converting the
 * trusted mark back out.
 *
 * Documented limitation (see docs/security.md): a user who moves the system
 * clock forward while offline can end local enforcement early. This cannot be
 * fully prevented by a consumer extension. When the device reconnects we detect
 * and record the discrepancy as a tamper event; we never treat a backward clock
 * movement as additional elapsed session time.
 */

export type TimeState = {
  /** serverTime - localTime, in ms, from the last reconciliation. */
  offsetMs: number;
  /** Greatest trusted (server-timeline) time observed, epoch ms. */
  trustedHighWaterMarkMs: number;
  /** Greatest local-clock time observed, epoch ms. Reported for rollback checks. */
  localHighWaterMarkMs: number;
  /** Local epoch ms of the last tick, for rollback detection. */
  lastTickMs: number;
  /** True when the local clock moved backwards since the last tick. */
  rollbackDetected: boolean;
  /** Server epoch ms of the last successful reconciliation; 0 before the first. */
  syncedAtMs: number;
};

const DEFAULT_STATE: TimeState = {
  offsetMs: 0,
  trustedHighWaterMarkMs: 0,
  localHighWaterMarkMs: 0,
  lastTickMs: 0,
  rollbackDetected: false,
  syncedAtMs: 0,
};

export async function loadTimeState(): Promise<TimeState> {
  // The high-water mark key stores the full TimeState for atomicity. Older
  // records used a single `highWaterMarkMs`, which is migrated on read.
  const stored = await getItem<(Partial<TimeState> & { highWaterMarkMs?: number }) | null>(
    STORAGE_KEYS.highWaterMark,
    null,
  );
  if (!stored) return { ...DEFAULT_STATE };
  const legacyMark = typeof stored.highWaterMarkMs === 'number' ? stored.highWaterMarkMs : 0;
  return {
    offsetMs: stored.offsetMs ?? 0,
    trustedHighWaterMarkMs: stored.trustedHighWaterMarkMs ?? legacyMark,
    localHighWaterMarkMs: stored.localHighWaterMarkMs ?? legacyMark,
    lastTickMs: stored.lastTickMs ?? 0,
    rollbackDetected: stored.rollbackDetected ?? false,
    syncedAtMs: stored.syncedAtMs ?? 0,
  };
}

export async function saveTimeState(state: TimeState): Promise<void> {
  await setItem(STORAGE_KEYS.highWaterMark, state);
}

/**
 * Records a server time sample and returns the reconciled trusted "now".
 *
 * The trusted high-water mark never decreases. A backward clock jump changes the
 * measured offset, but the trusted mark keeps advancing from the server sample
 * rather than from the rolled-back local clock.
 */
export async function reconcileWithServer(serverTimeIso: string): Promise<{ now: Date; skewMs: number }> {
  const state = await loadTimeState();
  const serverMs = Date.parse(serverTimeIso);
  const localMs = Date.now();

  if (Number.isNaN(serverMs)) {
    // No usable sample: keep the trusted mark, but never move backwards.
    const trustedHighWaterMarkMs = Math.max(state.trustedHighWaterMarkMs, localMs + state.offsetMs);
    return { now: new Date(trustedHighWaterMarkMs), skewMs: 0 };
  }

  const offsetMs = serverMs - localMs;
  // Only compare against a previous sample once one exists, so the first
  // reconciliation (which establishes the baseline) never looks like tampering.
  const skewMs = state.syncedAtMs > 0 ? offsetMs - state.offsetMs : 0;

  const trustedHighWaterMarkMs = Math.max(state.trustedHighWaterMarkMs, serverMs);
  const localHighWaterMarkMs = Math.max(state.localHighWaterMarkMs, localMs);

  const next: TimeState = {
    offsetMs,
    trustedHighWaterMarkMs,
    localHighWaterMarkMs,
    lastTickMs: localMs,
    rollbackDetected: false,
    syncedAtMs: serverMs,
  };
  await saveTimeState(next);
  return { now: new Date(trustedHighWaterMarkMs), skewMs };
}

/**
 * The trusted "now" for enforcement decisions. Advances both marks and flags a
 * backward clock movement without ever granting extra elapsed time.
 */
export async function trustedNow(): Promise<{ now: Date; rollback: boolean }> {
  const state = await loadTimeState();
  const localMs = Date.now();
  const rollback = state.lastTickMs > 0 && localMs + CONFIG.clockToleranceMs < state.lastTickMs;

  // Convert the current local clock through the last known offset, then clamp to
  // the trusted high-water mark so it can only move forward.
  const trustedCandidateMs = localMs + state.offsetMs;
  const trustedHighWaterMarkMs = Math.max(state.trustedHighWaterMarkMs, trustedCandidateMs);
  const localHighWaterMarkMs = Math.max(state.localHighWaterMarkMs, localMs);

  const next: TimeState = {
    ...state,
    trustedHighWaterMarkMs,
    localHighWaterMarkMs,
    lastTickMs: Math.max(localMs, state.lastTickMs),
    rollbackDetected: rollback,
  };
  await saveTimeState(next);
  return { now: new Date(trustedHighWaterMarkMs), rollback };
}

/** Convert a server offset into a corrected local Date for display countdowns. */
export function serverNowFromOffset(offsetMs: number): Date {
  return new Date(Date.now() + offsetMs);
}
