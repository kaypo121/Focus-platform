import { CONFIG } from './config';
import { getItem, setItem } from './storage';
import { STORAGE_KEYS } from './storage-keys';

/**
 * Time integrity.
 *
 * The server controls the official session window. The extension records the
 * offset between server time and local time at prepare/start, and keeps a
 * monotonic high-water mark of the most trusted time it has observed.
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
  /** The greatest trusted local time observed, as epoch ms. */
  highWaterMarkMs: number;
  /** Local epoch ms of the last tick, for rollback detection. */
  lastTickMs: number;
  /** True when the local clock moved backwards since the last tick. */
  rollbackDetected: boolean;
};

const DEFAULT_STATE: TimeState = {
  offsetMs: 0,
  highWaterMarkMs: 0,
  lastTickMs: 0,
  rollbackDetected: false,
};

export async function loadTimeState(): Promise<TimeState> {
  const stored = await getItem<TimeState | null>(STORAGE_KEYS.highWaterMark, null as unknown as TimeState);
  // The high-water mark key stores the full TimeState for atomicity.
  if (stored && typeof stored.highWaterMarkMs === 'number') return stored;
  return { ...DEFAULT_STATE };
}

export async function saveTimeState(state: TimeState): Promise<void> {
  await setItem(STORAGE_KEYS.highWaterMark, state);
}

/**
 * Records a server time sample and returns the reconciled "now" the engine
 * should use. The reconciled time is `max(localNow, highWaterMark)` adjusted by
 * the server offset, so a backward clock jump never reduces elapsed time.
 */
export async function reconcileWithServer(serverTimeIso: string): Promise<{ now: Date; skewMs: number }> {
  const state = await loadTimeState();
  const serverMs = Date.parse(serverTimeIso);
  const localMs = Date.now();
  if (Number.isNaN(serverMs)) return { now: new Date(localMs), skewMs: 0 };

  const offsetMs = serverMs - localMs;
  const skewMs = offsetMs - state.offsetMs;

  // High-water mark never decreases.
  const highWaterMarkMs = Math.max(state.highWaterMarkMs, localMs, serverMs);

  const next: TimeState = {
    offsetMs,
    highWaterMarkMs,
    lastTickMs: localMs,
    rollbackDetected: false,
  };
  await saveTimeState(next);
  return { now: new Date(highWaterMarkMs), skewMs };
}

/**
 * The trusted "now" for enforcement decisions. Advances the high-water mark and
 * flags a backward clock movement without ever granting extra elapsed time.
 */
export async function trustedNow(): Promise<{ now: Date; rollback: boolean }> {
  const state = await loadTimeState();
  const localMs = Date.now();
  const rollback = state.lastTickMs > 0 && localMs + CONFIG.clockToleranceMs < state.lastTickMs;
  const highWaterMarkMs = Math.max(state.highWaterMarkMs, localMs);
  const next: TimeState = {
    ...state,
    highWaterMarkMs,
    lastTickMs: Math.max(localMs, state.lastTickMs),
    rollbackDetected: rollback,
  };
  await saveTimeState(next);
  // Apply the server offset so a clock that is ahead/behind is corrected.
  return { now: new Date(highWaterMarkMs + state.offsetMs), rollback };
}

/** Convert a server offset into a corrected local Date for display countdowns. */
export function serverNowFromOffset(offsetMs: number): Date {
  return new Date(Date.now() + offsetMs);
}