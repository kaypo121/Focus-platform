import type { EnforcementStatus } from '@focusguard/contracts';
import { apiRequest } from '../shared/api';
import { isAuthenticated } from '../shared/api';
import { getItem, setItem } from '../shared/storage';
import { STORAGE_KEYS } from '../shared/storage-keys';
import type { EnforcementSnapshot } from '../shared/types';
import { loadTimeState, reconcileWithServer } from '../shared/time';
import { pendingEventCount } from './event-queue';
import { loadActiveSession } from './session-store';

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

export async function sendHeartbeat(reason?: string): Promise<void> {
  const auth = await isAuthenticated();
  if (!auth) return;
  const session = await loadActiveSession();
  const snapshot = await currentEnforcementSnapshot();
  const pending = await pendingEventCount();
  const localTime = new Date().toISOString();
  const timeState = await loadTimeState();

  // The backend compares the high-water mark with `localTime` to detect a
  // backward clock jump, so both must be on the device's local clock timeline.
  // Take the max so a freshly observed tick is not reported as stale.
  const highWaterMark = new Date(
    Math.max(timeState.localHighWaterMarkMs, Date.now()),
  ).toISOString();

  const status: EnforcementStatus = snapshot.status;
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
    ...(reason ? { degradedReason: reason } : {}),
  };

  try {
    const response = await apiRequest<{ serverTime: string; clockSkewMs: number; clockRollbackDetected: boolean }>(
      '/devices/heartbeat',
      { method: 'POST', body },
    );
    // Reconcile only against a real server sample, and use the change in offset
    // since the previous sync (not the raw offset) to spot a clock jump.
    const { skewMs } = await reconcileWithServer(response.serverTime);
    await setItem(STORAGE_KEYS.lastHeartbeatAt, new Date().toISOString());

    if (response.clockRollbackDetected || Math.abs(skewMs) > 5_000) {
      await recordTamperEvent(
        session?.sessionId ?? null,
        auth.deviceId,
        response.clockRollbackDetected ? 'clock_rollback' : 'clock_skew',
        response.clockRollbackDetected ? response.clockSkewMs : skewMs,
      );
    }
  } catch {
    // Offline: the next heartbeat will retry. Enforcement continues locally.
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