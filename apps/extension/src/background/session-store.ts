import {
  activeBreak,
  canonicalJson,
  parsePolicy,
  verifySignedPolicy,
  type PolicyVerificationFailure,
  type SessionPolicy,
} from '@focusguard/policy-schema';
import { activeSessionResponseSchema } from '@focusguard/contracts';
import { apiRequest, isAuthenticated } from '../shared/api';
import { verificationKeyring } from '../shared/config';
import { getItem, removeItem, setItem } from '../shared/storage';
import { STORAGE_KEYS } from '../shared/storage-keys';
import type { ActiveSession } from '../shared/types';
import { reconcileWithServer, trustedNow } from '../shared/time';
import { installRules, clearAllRules, installedRuleCount, rulesCoverPolicy } from './rules';
import { recordFinish } from './finish';

/**
 * Active-session persistence and recovery.
 *
 * The service worker is frequently terminated, so the committed session, its
 * signed policy and the installed rules must be reconstructable from storage at
 * any time. Nothing security-sensitive lives only in memory.
 */

type PolicyHighWater = { sessionId: string; policyVersion: number };

type StoredVerification =
  | { ok: true; session: ActiveSession }
  | { ok: false; code: PolicyVerificationFailure; message: string };

async function readStoredSession(): Promise<ActiveSession | null> {
  const session = await getItem<ActiveSession | null>(
    STORAGE_KEYS.activeSession,
    null as unknown as ActiveSession,
  );
  if (
    !session ||
    typeof session !== 'object' ||
    !session.policy ||
    typeof session.signature !== 'string' ||
    typeof session.keyId !== 'string'
  ) {
    return null;
  }
  return session;
}

/** All display/recovery metadata is derived from the signed policy, not from mutable storage fields. */
function sessionFromPolicy(
  policy: SessionPolicy,
  raw: { signature: string; keyId: string; installedAt?: string; releasedAt?: string },
): ActiveSession {
  return {
    sessionId: policy.sessionId,
    userId: policy.userId,
    deviceId: policy.deviceId,
    strictness: policy.strictness,
    goalTitle: policy.goal.title,
    goalDescription: policy.goal.description,
    startAt: policy.startAt,
    scheduledEndAt: policy.endAt,
    policy,
    signature: raw.signature,
    keyId: raw.keyId,
    ...(raw.releasedAt ? { releasedAt: raw.releasedAt } : {}),
    installedAt: raw.installedAt ?? new Date().toISOString(),
  };
}

async function verifyStoredSession(
  raw: ActiveSession,
  options: { allowExpired?: boolean } = {},
): Promise<StoredVerification> {
  const { now } = await trustedNow();
  const highWater = await getItem<PolicyHighWater | null>(
    STORAGE_KEYS.policyHighWater,
    null as unknown as PolicyHighWater,
  );
  const minimumPolicyVersion =
    highWater && highWater.sessionId === raw.sessionId && typeof highWater.policyVersion === 'number'
      ? highWater.policyVersion
      : undefined;

  const verification = verifySignedPolicy(
    { payload: raw.policy, signature: raw.signature, keyId: raw.keyId },
    {
      now,
      keyring: verificationKeyring(),
      userId: raw.userId,
      deviceId: raw.deviceId,
      sessionId: raw.sessionId,
      ...(minimumPolicyVersion !== undefined ? { minimumPolicyVersion } : {}),
    },
  );

  if (verification.ok) {
    return { ok: true, session: sessionFromPolicy(verification.policy, raw) };
  }

  // Completion/cleanup may need the policy just after its end window. Signature,
  // schema, identity and version were already verified before the expiry check.
  if (options.allowExpired && verification.code === 'expired') {
    const policy = parsePolicy(raw.policy);
    if (
      policy &&
      policy.sessionId === raw.sessionId &&
      policy.userId === raw.userId &&
      policy.deviceId === raw.deviceId &&
      policy.keyId === raw.keyId &&
      (minimumPolicyVersion === undefined || policy.policyVersion >= minimumPolicyVersion)
    ) {
      return { ok: true, session: sessionFromPolicy(policy, raw) };
    }
  }

  return { ok: false, code: verification.code, message: verification.message };
}

async function persistNormalized(raw: ActiveSession, normalized: ActiveSession): Promise<void> {
  try {
    if (canonicalJson(raw) !== canonicalJson(normalized)) {
      await saveActiveSession(normalized);
    }
  } catch {
    // Storage write failure must not prevent using an otherwise valid policy.
  }
}

/**
 * Returns the active session only after verifying its signed policy and
 * deriving metadata from it. Invalid/tampered storage behaves as no session.
 */
export async function loadActiveSession(options: { allowExpired?: boolean } = {}): Promise<ActiveSession | null> {
  const raw = await readStoredSession();
  if (!raw) return null;
  const verified = await verifyStoredSession(raw, options);
  if (!verified.ok) return null;
  await persistNormalized(raw, verified.session);
  return verified.session;
}

export async function saveActiveSession(session: ActiveSession): Promise<void> {
  await setItem(STORAGE_KEYS.activeSession, session);
}

export async function clearActiveSession(): Promise<void> {
  await removeItem(STORAGE_KEYS.activeSession);
  await removeItem(STORAGE_KEYS.emergencyRelease);
  await removeItem(STORAGE_KEYS.overrides);
  await removeItem(STORAGE_KEYS.policyHighWater);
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
  const highWater = await getItem<PolicyHighWater | null>(
    STORAGE_KEYS.policyHighWater,
    null as unknown as PolicyHighWater,
  );
  const minimumPolicyVersion =
    highWater && highWater.sessionId === input.session.id ? highWater.policyVersion : undefined;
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
      ...(minimumPolicyVersion !== undefined ? { minimumPolicyVersion } : {}),
    },
  );
  if (!verification.ok) {
    return { ok: false, reason: verification.message };
  }
  const policy = verification.policy;
  // Persist the monotonic version separately from the session record so a
  // replayed older signed policy cannot silently downgrade enforcement.
  if (!highWater || highWater.sessionId !== policy.sessionId || policy.policyVersion > highWater.policyVersion) {
    await setItem(STORAGE_KEYS.policyHighWater, {
      sessionId: policy.sessionId,
      policyVersion: policy.policyVersion,
    } satisfies PolicyHighWater);
  }
  // Adopted mid-break: nothing is blocked until the break ends (ADR-0015).
  const onBreak = activeBreak(policy, (await trustedNow()).now) !== null;
  const rulesInstalled = onBreak ? 0 : await installRules(policy);
  // Legacy self-override grants are no longer honoured; drop any stored grant
  // so an old key can never leak across sessions.
  await removeItem(STORAGE_KEYS.overrides);
  const previous = await readStoredSession();
  if (previous && previous.sessionId !== input.session.id) {
    // "Already asked" state belongs to one committed session only.
    await removeItem(STORAGE_KEYS.uncertainAsked);
  }
  const active = sessionFromPolicy(policy, {
    signature: input.signature,
    keyId: input.keyId,
    installedAt: new Date().toISOString(),
  });
  await saveActiveSession(active);
  const coverage = rulesCoverPolicy(policy, rulesInstalled);
  const degraded = !onBreak && !coverage.ok;
  await setItem(STORAGE_KEYS.enforcementStatus, {
    status: degraded ? 'degraded' : 'ok',
    reason: degraded ? coverage.reason : undefined,
    rulesInstalled,
    policyVerified: true,
    permissionsOk: true,
    activeSessionId: active.sessionId,
    updatedAt: new Date().toISOString(),
  });
  // Already-open tabs are not reloaded by DNR; ask content scripts to re-check.
  void recheckOpenTabs();
  return { ok: true, policy };
}

/** Asks every http(s) tab's content script to re-evaluate the current page. */
export async function recheckOpenTabs(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    await Promise.all(
      tabs.map(async (tab) => {
        if (tab.id === undefined) return;
        try {
          await chrome.tabs.sendMessage(tab.id, { type: 'recheck' });
        } catch {
          // No content script in this tab (e.g. a discarded or internal page).
        }
      }),
    );
  } catch {
    // Tab inspection is best effort.
  }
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
  let raw = await readStoredSession();
  if (!raw) {
    // A session may have been committed from the web dashboard. Adopt it so
    // enforcement starts in the browser without the user re-creating it here.
    const adopted = await adoptServerSession();
    if (!adopted) return { session: null, rulesInstalled: 0 };
    raw = await readStoredSession();
    if (!raw) return { session: null, rulesInstalled: 0 };
  }

  const verification = await verifyStoredSession(raw);
  if (!verification.ok) {
    // Policy no longer valid (expired / bad signature / version). Do not enforce.
    await clearAllRules();
    return { session: raw, rulesInstalled: 0, degraded: verification.code };
  }
  const session = verification.session;
  await persistNormalized(raw, session);
  const trusted = (await trustedNow()).now;

  // On a planned break the rules stay off. This runs every minute, so without
  // this check the maintenance tick would switch blocking back on mid-break.
  if (activeBreak(session.policy, trusted)) {
    await clearAllRules();
    return { session, rulesInstalled: 0 };
  }

  const rulesInstalled = await installRules(session.policy);
  const coverage = rulesCoverPolicy(session.policy, rulesInstalled);
  if (!coverage.ok) {
    return { session, rulesInstalled, degraded: coverage.reason };
  }
  return { session, rulesInstalled };
}

let lastAdoptAttempt = 0;

/**
 * Fetches the current user's active session for this device and commits it
 * locally. Used when a session is started from the web dashboard. Failures are
 * silent: no session simply means there is nothing to enforce.
 */
export function adoptServerSession(options?: { force?: boolean }): Promise<boolean> {
  // Several pages can load at once and each asks for a fresh view. They share one round trip instead of
  // starting one each, which is what keeps a slow connection from piling up work in the worker.
  if (adoptInFlight) return adoptInFlight;
  adoptInFlight = adoptNow(options).finally(() => {
    adoptInFlight = null;
  });
  return adoptInFlight;
}

let adoptInFlight: Promise<boolean> | null = null;

async function adoptNow(options?: { force?: boolean }): Promise<boolean> {
  const now = Date.now();
  if (!options?.force && now - lastAdoptAttempt < 15_000) return false;
  lastAdoptAttempt = now;

  const auth = await isAuthenticated();
  if (!auth) return false;

  try {
    const rawActive = await apiRequest<unknown>(
      `/sessions/active?deviceId=${encodeURIComponent(auth.deviceId)}`,
    );
    const parsedResponse = activeSessionResponseSchema.safeParse(rawActive);
    if (!parsedResponse.success) {
      console.warn('[focusguard] active session response failed validation');
      return false;
    }
    const active = parsedResponse.data;
    if (
      !active.session ||
      active.session.status !== 'active' ||
      !active.policy ||
      !active.signature ||
      !active.keyId
    ) {
      // The server has no active session for this device. Drop any stale local
      // session/rules so a later session is adopted cleanly, but only when the
      // local session belongs to this same signed-in user and device. A device
      // id replaced by re-login must not abandon an enforcing session.
      if (!active.session) {
        const ended = await loadActiveSession({ allowExpired: true });
        if (ended && ended.userId === auth.userId && ended.deviceId === auth.deviceId) {
          // Ended elsewhere (the dashboard, or the server finalised it): it still gets its finish.
          await recordFinish(ended, Math.min(Date.now(), Date.parse(ended.scheduledEndAt)), false);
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

    // The same signed policy is already installed: there is nothing to verify, install or rewrite. Skipping it
    // keeps every page load from swapping rules and rewriting the stored session (and waking every open pause page).
    // Compare the canonical payload and all fields derived from the signed policy too, so local tampering with
    // stored metadata cannot bypass re-commit.
    const local = await readStoredSession();
    let samePolicy = false;
    if (
      local &&
      local.sessionId === active.session.id &&
      local.signature === active.signature &&
      local.keyId === active.keyId &&
      local.userId === auth.userId &&
      local.deviceId === auth.deviceId &&
      local.strictness === parsed.strictness &&
      local.goalTitle === parsed.goal.title &&
      local.goalDescription === parsed.goal.description &&
      local.startAt === parsed.startAt &&
      local.scheduledEndAt === parsed.endAt
    ) {
      try {
        samePolicy = canonicalJson(local.policy) === canonicalJson(active.policy);
      } catch {
        samePolicy = false;
      }
    }
    if (samePolicy) {
      return false;
    }

    const committed = await commitSignedPolicy({
      policy: active.policy,
      signature: active.signature,
      keyId: active.keyId,
      session: {
        id: active.session.id,
        goalTitle: parsed.goal.title,
        goalDescription: parsed.goal.description,
        strictness: parsed.strictness,
        startAt: parsed.startAt,
        scheduledEndAt: parsed.endAt,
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
