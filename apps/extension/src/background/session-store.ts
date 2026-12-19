import { parsePolicy, verifySignedPolicy, type SessionPolicy } from '@focusguard/policy-schema';
import type { ActiveSessionResponse } from '@focusguard/contracts';
import { apiRequest, isAuthenticated } from '../shared/api';
import { verificationKeyring } from '../shared/config';
import { getItem, removeItem, setItem } from '../shared/storage';
import { STORAGE_KEYS } from '../shared/storage-keys';
import type { ActiveSession } from '../shared/types';
import { reconcileWithServer, trustedNow } from '../shared/time';
import { installRules, clearAllRules, installedRuleCount } from './rules';

/**
 * Active-session persistence and recovery.
 *
 * The service worker is frequently terminated, so the committed session, its
 * signed policy and the installed rules must be reconstructable from storage at
 * any time. Nothing security-sensitive lives only in memory.
 */

export async function loadActiveSession(): Promise<ActiveSession | null> {
  const session = await getItem<ActiveSession | null>(STORAGE_KEYS.activeSession, null as unknown as ActiveSession);
  if (!session?.policy) return null;
  return session;
}

export async function saveActiveSession(session: ActiveSession): Promise<void> {
  await setItem(STORAGE_KEYS.activeSession, session);
}

export async function clearActiveSession(): Promise<void> {
  await removeItem(STORAGE_KEYS.activeSession);
  await removeItem(STORAGE_KEYS.emergencyRelease);
  await removeItem(STORAGE_KEYS.overrides);
}

/**
 * Verifies a signed policy from the backend and, if valid, persists it and
 * installs its DNR rules. Returns the verified policy or a failure reason.
 */
export async function commitSignedPolicy(input: {
  policy: unknown;
  signature: string;
  keyId: string;
  session: {
    id: string;
    goalTitle: string;
    goalDescription: string;
    strictness: 'normal' | 'strict';
    startAt: string;
    scheduledEndAt: string;
  };
  userId: string;
  deviceId: string;
}): Promise<{ ok: true; policy: SessionPolicy } | { ok: false; reason: string }> {
  const verification = verifySignedPolicy(
    { payload: input.policy, signature: input.signature, keyId: input.keyId },
    {
      // Policy windows are server-authoritative; verify against trusted time,
      // not the raw local clock.
      now: (await trustedNow()).now,
      keyring: verificationKeyring(),
      userId: input.userId,
      deviceId: input.deviceId,
      sessionId: input.session.id,
    },
  );
  if (!verification.ok) {
    return { ok: false, reason: verification.message };
  }
  const policy = verification.policy;
  const rulesInstalled = await installRules(policy);
  const active: ActiveSession = {
    sessionId: input.session.id,
    userId: input.userId,
    deviceId: input.deviceId,
    strictness: input.session.strictness,
    goalTitle: input.session.goalTitle,
    goalDescription: input.session.goalDescription,
    startAt: input.session.startAt,
    scheduledEndAt: input.session.scheduledEndAt,
    policy,
    signature: input.signature,
    keyId: input.keyId,
    installedAt: new Date().toISOString(),
  };
  await saveActiveSession(active);
  // Store the installed count on the session for honest status reporting.
  const hasManualRules = policy.manualRules.length > 0;
  const degraded = hasManualRules && rulesInstalled === 0;
  await setItem(STORAGE_KEYS.enforcementStatus, {
    status: degraded ? 'degraded' : 'ok',
    reason: degraded ? 'rules_missing' : undefined,
    rulesInstalled,
    policyVerified: true,
    permissionsOk: true,
    activeSessionId: active.sessionId,
    updatedAt: new Date().toISOString(),
  });
  return { ok: true, policy };
}

/**
 * Rebuilds enforcement after a service-worker wake, browser restart or extension
 * update. Re-verifies the stored policy and reinstalls rules. If verification
 * now fails (e.g. expired), the session is finalised rather than enforced.
 */
export async function restoreEnforcement(): Promise<{
  session: ActiveSession | null;
  rulesInstalled: number;
  degraded?: string;
}> {
  let session = await loadActiveSession();
  if (!session) {
    // A session may have been committed from the web dashboard. Adopt it so
    // enforcement starts in the browser without the user re-creating it here.
    const adopted = await adoptServerSession();
    if (!adopted) return { session: null, rulesInstalled: 0 };
    session = await loadActiveSession();
    if (!session) return { session: null, rulesInstalled: 0 };
  }

  const verification = verifySignedPolicy(
    { payload: session.policy, signature: session.signature, keyId: session.keyId },
    {
      now: (await trustedNow()).now,
      keyring: verificationKeyring(),
      userId: session.userId,
      deviceId: session.deviceId,
      sessionId: session.sessionId,
      minimumPolicyVersion: session.policy.policyVersion,
    },
  );

  if (!verification.ok) {
    // Policy no longer valid (expired / bad signature / version). Do not enforce.
    await clearAllRules();
    return { session, rulesInstalled: 0, degraded: verification.code };
  }

  const rulesInstalled = await installRules(session.policy);
  if (rulesInstalled === 0 && session.policy.manualRules.length > 0) {
    return { session, rulesInstalled, degraded: 'rules_missing' };
  }
  return { session, rulesInstalled };
}

let lastAdoptAttempt = 0;

/**
 * Fetches the current user's active session for this device and commits it
 * locally. Used when a session is started from the web dashboard. Failures are
 * silent: no session simply means there is nothing to enforce.
 */
export async function adoptServerSession(options?: { force?: boolean }): Promise<boolean> {
  const now = Date.now();
  if (!options?.force && now - lastAdoptAttempt < 15_000) return false;
  lastAdoptAttempt = now;

  const auth = await isAuthenticated();
  if (!auth) return false;

  try {
    const active = await apiRequest<ActiveSessionResponse>(
      `/sessions/active?deviceId=${encodeURIComponent(auth.deviceId)}`,
    );
    if (
      !active.session ||
      active.session.status !== 'active' ||
      !active.policy ||
      !active.signature ||
      !active.keyId
    ) {
      // The server has no active session for this device. Drop any stale local
      // session/rules so a later session is adopted cleanly.
      if (!active.session) {
        await clearActiveSession();
        await clearAllRules();
        await setItem(STORAGE_KEYS.enforcementStatus, {
          status: 'unknown',
          rulesInstalled: 0,
          policyVerified: false,
          permissionsOk: true,
          activeSessionId: null,
          updatedAt: new Date().toISOString(),
        });
      }
      return false;
    }
    const parsed = parsePolicy(active.policy);
    if (!parsed) {
      console.warn('[focusguard] active session policy failed local parse');
      return false;
    }

    // The response carries the server clock; adopt it before verification.
    await reconcileWithServer(active.serverTime);

    const committed = await commitSignedPolicy({
      policy: active.policy,
      signature: active.signature,
      keyId: active.keyId,
      session: {
        id: active.session.id,
        goalTitle: active.session.goalTitle,
        goalDescription: parsed.goal.description,
        strictness: active.session.strictness,
        startAt: active.session.startAt ?? parsed.startAt,
        scheduledEndAt: active.session.scheduledEndAt ?? parsed.endAt,
      },
      userId: auth.userId,
      deviceId: auth.deviceId,
    });
    if (!committed.ok) {
      console.warn('[focusguard] active session policy verification failed', committed.reason);
    }
    return committed.ok;
  } catch (error) {
    // Offline or signed out: nothing to adopt.
    console.warn('[focusguard] session adoption skipped', (error as Error).message);
    return false;
  }
}

export async function currentRuleCount(): Promise<number> {
  return installedRuleCount();
}

export { clearAllRules };