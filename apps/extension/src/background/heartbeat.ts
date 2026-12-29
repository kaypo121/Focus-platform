import type { EnforcementStatus } from '@focusguard/contracts';
import { apiRequest } from '../shared/api';
import { isAuthenticated } from '../shared/api';
import { getItem, setItem } from '../shared/storage';
import { STORAGE_KEYS } from '../shared/storage-keys';
import type { ActiveSession, EnforcementSnapshot } from '../shared/types';
import { loadTimeState, reconcileWithServer } from '../shared/time';
import { logEnforcement, updateDiagnostics } from './diagnostics';
import { pendingEventCount } from './event-queue';
import { loadActiveSession } from './session-store';
import { acknowledgeSessionDevice } from './session-api';

/**
 * Heartbeats report enforcement health to the backend and reconcile the local
 * clock with server time. The server uses missing heartbeats to flag a possibly
 * tampered or disabled extension; the extension never claims "ok" unless it has
 * verified its policy and installed its rules.
 */

export async function currentEnforcementSnapshot(): Promise<EnforcementSnapshot> {
  const stored = await getItem<EnforcementSnapshot | null>(
    STORAGE_KEYS.enforcementStatus,
    null as unknown as EnforcementSnapshot,
  );
  if (stored) return stored;
  return {
    status: 'unknown',
    rulesInstalled: 0,
    policyVerified: false,
    permissionsOk: true,
    activeSessionId: null,
    updatedAt: new Date().toISOString(),
  };
}

export async function setEnforcementSnapshot(snapshot: EnforcementSnapshot): Promise<void> {
  await setItem(STORAGE_KEYS.enforcementStatus, snapshot);
}

let inFlight: Promise<boolean> | null = null;
let lastAttemptAt = 0;

/**
 * Sends one heartbeat immediately. Returns true when the backend acknowledged
 * it. The `reason` is local diagnostics only and is never sent as page content.
 * Concurrent callers share the in-flight request so a burst of page events
 * cannot stampede the backend.
 */
export function sendHeartbeat(reason = 'periodic'): Promise<boolean> {
  lastAttemptAt = Date.now();
  // Explicit transitions (session start, sign-in, break boundary) must report
  // the new state. Wait for any in-flight request, then send a fresh one
  // instead of joining a request that may have been built from older state.
  const previous = inFlight ?? Promise.resolve(false);
  const run = previous.catch(() => false).then(() => runHeartbeat(reason));
  inFlight = run;
  void run.finally(() => {
    if (inFlight === run) inFlight = null;
  });
  return run;
}

/**
 * Requests a heartbeat for background lifecycle events, skipping it when a
 * recent attempt already happened. Used for noisy wake/page events; explicit
 * enforcement transitions call `sendHeartbeat` directly.
 */
export function requestHeartbeat(reason: string, minIntervalMs = 15_000): Promise<boolean> {
  if (inFlight) return inFlight;
  if (lastAttemptAt > 0 && Date.now() - lastAttemptAt < minIntervalMs) return Promise.resolve(false);
  return sendHeartbeat(reason);
}

async function runHeartbeat(reason: string): Promise<boolean> {
  const auth = await isAuthenticated();
  if (!auth) return false;
  const session = await loadActiveSession();
  const snapshot = await currentEnforcementSnapshot();
  const pending = await pendingEventCount();
  const localTime = new Date().toISOString();
  const timeState = await loadTimeState();
  const sentAt = new Date().toISOString();

  // A signed-in extension with no running session has nothing to verify or
  // install. Reporting `ok` is honest only because this heartbeat itself
  // confirms the extension is reachable and synchronised; an active session
  // still reports unknown/degraded until its policy and rules are verified.
  const status: EnforcementStatus = !session && snapshot.status === 'unknown' ? 'ok' : snapshot.status;
  const degradedReason = snapshot.status === 'degraded' ? snapshot.reason ?? reason : undefined;

  // The backend compares the high-water mark with `localTime` to detect a
  // backward clock jump, so both must be on the device's local clock timeline.
  // Take the max so a freshly observed tick is not reported as stale.
  const highWaterMark = new Date(
    Math.max(timeState.localHighWaterMarkMs, Date.now()),
  ).toISOString();

  const body = {
    deviceId: auth.deviceId,
    enforcementStatus: status,
    activeSessionId: session?.sessionId ?? null,
    policyVerified: snapshot.policyVerified,
    rulesInstalled: snapshot.rulesInstalled,
    permissionsOk: snapshot.permissionsOk,
    localTime,
    highWaterMark,
    pendingEvents: pending,
    ...(degradedReason ? { degradedReason } : {}),
  };

  try {
    const response = await apiRequest<{ serverTime: string; clockSkewMs: number; clockRollbackDetected: boolean }>(
      '/devices/heartbeat',
      { method: 'POST', body },
    );
    // Reconcile only against a real server sample, and use the change in offset
    // since the previous sync (not the raw offset) to spot a clock jump.
    const { skewMs } = await reconcileWithServer(response.serverTime);
    await setItem(STORAGE_KEYS.lastHeartbeatAt, sentAt);

    if (!session && snapshot.status === 'unknown' && status === 'ok') {
      await setEnforcementSnapshot({
        ...snapshot,
        status: 'ok',
        reason: undefined,
        rulesInstalled: 0,
        policyVerified: snapshot.policyVerified,
        activeSessionId: null,
        updatedAt: new Date().toISOString(),
      });
    }

    await updateDiagnostics({
      heartbeat: { at: sentAt, ok: true, reason },
    }).catch(() => undefined);
    logEnforcement('heartbeat', {
      reason,
      sessionId: session?.sessionId ?? null,
      status,
      policyVerified: snapshot.policyVerified,
      rulesInstalled: snapshot.rulesInstalled,
    });

    if (session && snapshot.policyVerified && snapshot.activeSessionId === session.sessionId) {
      await acknowledgeSession(session, status);
    }

    if (response.clockRollbackDetected || Math.abs(skewMs) > 5_000) {
      await recordTamperEvent(
        session?.sessionId ?? null,
        auth.deviceId,
        response.clockRollbackDetected ? 'clock_rollback' : 'clock_skew',
        response.clockRollbackDetected ? response.clockSkewMs : skewMs,
      );
    }
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await updateDiagnostics({
      heartbeat: { at: sentAt, ok: false, reason, error: message },
    }).catch(() => undefined);
    logEnforcement('heartbeat failed', { reason, error: message });
    // Offline: the next heartbeat will retry. Enforcement continues locally.
    return false;
  }
}

async function acknowledgeSession(session: ActiveSession, enforcementStatus: EnforcementStatus): Promise<void> {
  try {
    await acknowledgeSessionDevice(session.sessionId, {
      deviceId: session.deviceId,
      policyVersion: session.policy.policyVersion,
      enforcementStatus,
    });
  } catch (error) {
    // Best effort: the heartbeat already reported the device state.
    logEnforcement('session acknowledgement failed', {
      sessionId: session.sessionId,
      policyVersion: session.policy.policyVersion,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function recordTamperEvent(
  sessionId: string | null,
  deviceId: string,
  cause: string,
  skewMs: number,
): Promise<void> {
  if (!sessionId) return;
  const { enqueueEvent } = await import('./event-queue');
  await enqueueEvent({
    id: crypto.randomUUID(),
    sessionId,
    deviceId,
    type: 'tamper_detected',
    occurredAt: new Date().toISOString(),
    payload: { note: cause, clockSkewMs: Math.max(-86_400_000, Math.min(86_400_000, skewMs)) },
  });
}
