import {
  activeBreak,
  canonicalJson,
  parsePolicy,
  verifySignedPolicy,
  type PolicyVerificationFailure,
  type SessionPolicy,
} from '@focusguard/policy-schema';
import { evaluateActivity } from '@focusguard/policy-engine';
import { activeSessionResponseSchema } from '@focusguard/contracts';
import { apiRequest, isAuthenticated } from '../shared/api';
import { verificationKeyring } from '../shared/config';
import { getItem, removeItem, setItem } from '../shared/storage';
import { STORAGE_KEYS } from '../shared/storage-keys';
import type { ActiveSession } from '../shared/types';
import { reconcileWithServer, trustedNow } from '../shared/time';
import {
  clearAllRules,
  installRules,
  installedRuleCount,
  installedRuleIds,
  rulesCoverPolicy,
} from './rules';
import { recordFinish } from './finish';
import {
  describeRestrictions,
  logEnforcement,
  recordEnforcementError,
  updateDiagnostics,
} from './diagnostics';
import {
  MANUAL_BLOCK_PAGE,
  isBlockPageUrl,
  isExtensionUrl,
  isHttpUrl,
  rememberNavigation,
} from './navigation';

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

export type ReconcileSummary = {
  redirected: number;
  rechecked: number;
  reloaded: number;
  errors: number;
};

const ZERO_RECONCILE: ReconcileSummary = { redirected: 0, rechecked: 0, reloaded: 0, errors: 0 };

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
  await removeItem(STORAGE_KEYS.classificationCache);
  await updateDiagnostics({
    activeSessionId: null,
    policyVersion: null,
    installedRuleIds: [],
    restrictions: [],
  }).catch(() => undefined);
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
    await updateDiagnostics({
      signatureVerification: {
        at: new Date().toISOString(),
        ok: false,
        reason: verification.code,
      },
    }).catch(() => undefined);
    logEnforcement('policy verification failed', {
      sessionId: input.session.id,
      reason: verification.code,
    });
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
  let rulesInstalled = 0;
  if (onBreak) {
    await clearAllRules();
  } else {
    try {
      rulesInstalled = await installRules(policy);
    } catch (error) {
      await recordEnforcementError('install_rules', error);
      throw error;
    }
  }
  // Legacy self-override grants are no longer honoured; drop any stored grant
  // so an old key can never leak across sessions.
  await removeItem(STORAGE_KEYS.overrides);
  // Classifications are session-scoped in practice; a new policy must not reuse
  // a local cached decision from an earlier session even if the goal id matches.
  await removeItem(STORAGE_KEYS.classificationCache);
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
  const ruleIds = await installedRuleIds().catch(() => [] as number[]);
  await updateDiagnostics({
    activeSessionId: active.sessionId,
    policyVersion: policy.policyVersion,
    signatureVerification: { at: new Date().toISOString(), ok: true },
    restrictions: describeRestrictions(policy),
    installedRuleIds: ruleIds,
    lastReconciledAt: new Date().toISOString(),
  }).catch(() => undefined);
  logEnforcement('policy committed', {
    sessionId: active.sessionId,
    policyVersion: policy.policyVersion,
    rulesInstalled,
    ruleIds,
    restrictions: policy.manualRules.length,
    degraded,
    onBreak,
  });
  // Already-open tabs are not reloaded by DNR; reconcile them immediately so
  // manual restrictions close open pages and other pages are re-evaluated.
  await reconcileOpenTabs({ reason: 'policy_committed', reloadMissing: true });
  return { ok: true, policy };
}

// ---------------------------------------------------------------------------
// Worker-side tab reconciliation
// ---------------------------------------------------------------------------

const reloadGuards = new Map<number, { url: string; at: number }>();
const RELOAD_GUARD_MS = 15_000;

function hasNoContentScript(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Receiving end does not exist|Could not establish connection/i.test(message);
}

type ReconcileTab = { id?: number; url?: string; status?: string };

async function reconcileTarget(
  tab: ReconcileTab,
  session: ActiveSession,
  now: Date,
  options: { url?: string; reloadMissing?: boolean; manualOnly?: boolean },
  summary: ReconcileSummary,
): Promise<void> {
  const tabId = tab.id;
  const url = options.url ?? tab.url;
  if (tabId === undefined || !isHttpUrl(url) || isBlockPageUrl(url) || isExtensionUrl(url)) return;

  const decision = evaluateActivity(session.policy, now, { url });
  if (decision.reasonCode === 'break') return;

  if (decision.decision === 'block' && decision.reasonCode === 'manual_block') {
    try {
      // The block page recovers the original URL from this remembered entry.
      await rememberNavigation(tabId, url);
      await chrome.tabs.update(tabId, { url: MANUAL_BLOCK_PAGE });
      summary.redirected += 1;
    } catch (error) {
      summary.errors += 1;
      await recordEnforcementError('redirect_restricted_tab', error);
    }
    return;
  }
  // Lightweight passes (worker wake, minute maintenance) only need to close
  // manually restricted tabs; they must not re-classify every open page.
  if (options.manualOnly) return;

  try {
    await chrome.tabs.sendMessage(tabId, { type: 'recheck' });
    summary.rechecked += 1;
  } catch (error) {
    if (!options.reloadMissing || !hasNoContentScript(error)) return;
    if (tab.status !== undefined && tab.status !== 'complete') return;
    if (!isHttpUrl(url)) return;
    const previous = reloadGuards.get(tabId);
    if (previous && previous.url === url && Date.now() - previous.at < RELOAD_GUARD_MS) return;
    reloadGuards.set(tabId, { url, at: Date.now() });
    try {
      await chrome.tabs.reload(tabId);
      summary.reloaded += 1;
    } catch (reloadError) {
      summary.errors += 1;
      await recordEnforcementError('reload_uninspected_tab', reloadError);
    }
  }
}

async function recordReconcile(reason: string, summary: ReconcileSummary): Promise<void> {
  const at = new Date().toISOString();
  await updateDiagnostics({
    lastReconciledAt: at,
    lastReconcile: { at, reason, ...summary },
  }).catch(() => undefined);
  if (summary.redirected > 0 || summary.reloaded > 0 || summary.errors > 0) {
    logEnforcement('open tabs reconciled', { reason, ...summary });
  }
}

/**
 * Reconciles every open http(s) tab with the active policy.
 *
 * Manually restricted pages are redirected immediately in the worker even when
 * the content script is missing (a tab opened before the extension was loaded).
 * All other pages are asked to re-evaluate through the existing content-script
 * classification flow; a completed page with no content script is reloaded once
 * so it receives one.
 */
export async function reconcileOpenTabs(options: {
  reason?: string;
  reloadMissing?: boolean;
  manualOnly?: boolean;
} = {}): Promise<ReconcileSummary> {
  const reason = options.reason ?? 'reconcile_open_tabs';
  const summary: ReconcileSummary = { ...ZERO_RECONCILE };
  const session = await loadActiveSession();
  if (!session) {
    await recordReconcile(`${reason}:no_session`, summary);
    return summary;
  }
  try {
    const { now } = await trustedNow();
    if (activeBreak(session.policy, now)) {
      await recordReconcile(`${reason}:break`, summary);
      return summary;
    }
    let tabs: chrome.tabs.Tab[] = [];
    try {
      tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    } catch (error) {
      summary.errors += 1;
      await recordEnforcementError('query_tabs', error);
      await recordReconcile(reason, summary);
      return summary;
    }
    for (const tab of tabs) {
      await reconcileTarget(
        tab,
        session,
        now,
        { url: tab.url, reloadMissing: options.reloadMissing, manualOnly: options.manualOnly },
        summary,
      );
    }
  } catch (error) {
    summary.errors += 1;
    await recordEnforcementError('reconcile_open_tabs', error);
  }
  await recordReconcile(reason, summary);
  return summary;
}

/**
 * Reconciles one tab, e.g. on tab activation or navigation. Uses the same
 * manual-restriction redirect and content-script recheck as a full pass.
 */
export async function reconcileTab(
  tabId: number,
  options: { url?: string; reason?: string; reloadMissing?: boolean } = {},
): Promise<ReconcileSummary> {
  const reason = options.reason ?? 'reconcile_tab';
  const summary: ReconcileSummary = { ...ZERO_RECONCILE };
  const session = await loadActiveSession();
  if (!session) return summary;
  try {
    const { now } = await trustedNow();
    if (activeBreak(session.policy, now)) return summary;
    let tab: ReconcileTab | undefined;
    if (options.url !== undefined) {
      tab = { id: tabId, url: options.url };
      if (options.reloadMissing) {
        const fetched = await chrome.tabs.get(tabId).catch(() => undefined);
        if (fetched) tab = { id: fetched.id, url: options.url, status: fetched.status };
      }
    } else {
      tab = await chrome.tabs.get(tabId).catch(() => undefined);
    }
    if (!tab) return summary;
    await reconcileTarget(tab, session, now, { url: options.url, reloadMissing: options.reloadMissing }, summary);
  } catch (error) {
    summary.errors += 1;
    await recordEnforcementError('reconcile_tab', error);
  }
  await recordReconcile(reason, summary);
  return summary;
}

/** Asks every open http(s) tab to re-evaluate the current page. */
export async function recheckOpenTabs(): Promise<void> {
  await reconcileOpenTabs({ reason: 'recheck_open_tabs' });
}

/** Forgets the one-reload guard for a tab that navigated or closed. */
export function forgetReloadGuard(tabId: number): void {
  reloadGuards.delete(tabId);
}

/**
 * Rebuilds enforcement after a service-worker wake, browser restart or extension
 * update. Re-verifies the stored policy and reinstalls rules. If verification
 * now fails (e.g. expired), the session is finalised rather than enforced.
 */
export async function restoreEnforcement(options: {
  reconcile?: boolean;
  reason?: string;
} = {}): Promise<{
  session: ActiveSession | null;
  rulesInstalled: number;
  degraded?: string;
}> {
  let raw = await readStoredSession();
  let adopted = false;
  if (!raw) {
    // A session may have been committed from the web dashboard. Adopt it so
    // enforcement starts in the browser without the user re-creating it here.
    adopted = await adoptServerSession();
    raw = await readStoredSession();
    if (!raw) return { session: null, rulesInstalled: 0 };
  }

  const verification = await verifyStoredSession(raw);
  if (!verification.ok) {
    // Policy no longer valid (expired / bad signature / version). Do not enforce.
    await clearAllRules();
    await setItem(STORAGE_KEYS.enforcementStatus, {
      status: 'degraded',
      reason: verification.code,
      rulesInstalled: 0,
      policyVerified: false,
      permissionsOk: true,
      activeSessionId: raw.sessionId ?? null,
      updatedAt: new Date().toISOString(),
    });
    await updateDiagnostics({
      activeSessionId: raw.sessionId ?? null,
      signatureVerification: {
        at: new Date().toISOString(),
        ok: false,
        reason: verification.code,
      },
      installedRuleIds: [],
    }).catch(() => undefined);
    logEnforcement('stored policy rejected', { sessionId: raw.sessionId, reason: verification.code });
    return { session: raw, rulesInstalled: 0, degraded: verification.code };
  }
  const session = verification.session;
  await persistNormalized(raw, session);
  const trusted = (await trustedNow()).now;

  // On a planned break the rules stay off. This runs every minute, so without
  // this check the maintenance tick would switch blocking back on mid-break.
  if (activeBreak(session.policy, trusted)) {
    await clearAllRules();
    await setItem(STORAGE_KEYS.enforcementStatus, {
      status: 'ok',
      rulesInstalled: 0,
      policyVerified: true,
      permissionsOk: true,
      activeSessionId: session.sessionId,
      updatedAt: new Date().toISOString(),
    });
    await updateDiagnostics({
      activeSessionId: session.sessionId,
      policyVersion: session.policy.policyVersion,
      signatureVerification: { at: new Date().toISOString(), ok: true },
      installedRuleIds: [],
      restrictions: describeRestrictions(session.policy),
    }).catch(() => undefined);
    return { session, rulesInstalled: 0 };
  }

  let rulesInstalled = 0;
  try {
    rulesInstalled = await installRules(session.policy);
  } catch (error) {
    await recordEnforcementError('install_rules_on_restore', error);
    await setItem(STORAGE_KEYS.enforcementStatus, {
      status: 'degraded',
      reason: 'rules_install_failed',
      rulesInstalled: 0,
      policyVerified: true,
      permissionsOk: true,
      activeSessionId: session.sessionId,
      updatedAt: new Date().toISOString(),
    });
    return { session, rulesInstalled: 0, degraded: 'rules_install_failed' };
  }
  const coverage = rulesCoverPolicy(session.policy, rulesInstalled);
  await setItem(STORAGE_KEYS.enforcementStatus, {
    status: coverage.ok ? 'ok' : 'degraded',
    reason: coverage.ok ? undefined : coverage.reason,
    rulesInstalled,
    policyVerified: true,
    permissionsOk: true,
    activeSessionId: session.sessionId,
    updatedAt: new Date().toISOString(),
  });
  const ruleIds = await installedRuleIds().catch(() => [] as number[]);
  await updateDiagnostics({
    activeSessionId: session.sessionId,
    policyVersion: session.policy.policyVersion,
    signatureVerification: { at: new Date().toISOString(), ok: true },
    installedRuleIds: ruleIds,
    restrictions: describeRestrictions(session.policy),
  }).catch(() => undefined);
  logEnforcement('enforcement restored', {
    sessionId: session.sessionId,
    policyVersion: session.policy.policyVersion,
    rulesInstalled,
    ruleIds,
    degraded: coverage.ok ? undefined : coverage.reason,
  });
  if (options.reconcile !== false && !adopted) {
    await reconcileOpenTabs({
      reason: options.reason ?? 'restore_enforcement',
      reloadMissing: true,
    });
  }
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

async function recordSync(ok: boolean, result: string, error?: string): Promise<void> {
  await updateDiagnostics({
    lastSync: { at: new Date().toISOString(), ok, result, ...(error ? { error } : {}) },
  }).catch(() => undefined);
}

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
      await recordSync(false, 'invalid_response');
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
          logEnforcement('local session cleared (server has none)', { sessionId: ended.sessionId });
        }
      }
      await recordSync(true, 'no_active_session');
      return false;
    }
    const parsed = parsePolicy(active.policy);
    if (!parsed) {
      console.warn('[focusguard] active session policy failed local parse');
      await recordSync(false, 'invalid_policy');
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
    if (samePolicy && local) {
      const highWater = await getItem<PolicyHighWater | null>(
        STORAGE_KEYS.policyHighWater,
        null as unknown as PolicyHighWater,
      );
      const minimumPolicyVersion =
        highWater && highWater.sessionId === active.session.id ? highWater.policyVersion : undefined;
      const verification = verifySignedPolicy(
        { payload: active.policy, signature: active.signature, keyId: active.keyId },
        {
          now: (await trustedNow()).now,
          keyring: verificationKeyring(),
          userId: auth.userId,
          deviceId: auth.deviceId,
          sessionId: active.session.id,
          ...(minimumPolicyVersion !== undefined ? { minimumPolicyVersion } : {}),
        },
      );
      if (verification.ok) {
        const trusted = (await trustedNow()).now;
        const onBreak = activeBreak(parsed, trusted) !== null;
        let rulesInstalled = await installedRuleCount().catch(() => 0);
        const coverage = onBreak
          ? { ok: rulesInstalled === 0, reason: rulesInstalled === 0 ? undefined : 'rules_during_break' }
          : rulesCoverPolicy(parsed, rulesInstalled);
        let rulesChanged = false;
        if (!coverage.ok || (onBreak && rulesInstalled > 0)) {
          try {
            if (onBreak) {
              await clearAllRules();
              rulesInstalled = 0;
            } else {
              rulesInstalled = await installRules(parsed);
            }
            rulesChanged = true;
          } catch (error) {
            await recordEnforcementError('repair_rules', error);
          }
        }
        const repairedCoverage = onBreak
          ? { ok: rulesInstalled === 0, reason: rulesInstalled === 0 ? undefined : 'rules_during_break' }
          : rulesCoverPolicy(parsed, rulesInstalled);
        const snapshot = {
          status: repairedCoverage.ok ? ('ok' as const) : ('degraded' as const),
          reason: repairedCoverage.ok ? undefined : repairedCoverage.reason,
          rulesInstalled,
          policyVerified: true,
          permissionsOk: true,
          activeSessionId: active.session.id,
          updatedAt: new Date().toISOString(),
        };
        const existing = await getItem<Record<string, unknown> | null>(
          STORAGE_KEYS.enforcementStatus,
          null as unknown as Record<string, unknown>,
        );
        const sameSnapshot =
          existing &&
          existing.status === snapshot.status &&
          existing.reason === snapshot.reason &&
          existing.rulesInstalled === snapshot.rulesInstalled &&
          existing.policyVerified === snapshot.policyVerified &&
          existing.activeSessionId === snapshot.activeSessionId;
        if (!sameSnapshot) {
          await setItem(STORAGE_KEYS.enforcementStatus, snapshot);
        }
        const ruleIds = await installedRuleIds().catch(() => [] as number[]);
        await updateDiagnostics({
          activeSessionId: active.session.id,
          policyVersion: parsed.policyVersion,
          signatureVerification: { at: new Date().toISOString(), ok: true },
          restrictions: describeRestrictions(parsed),
          installedRuleIds: ruleIds,
        }).catch(() => undefined);
        await recordSync(true, rulesChanged ? 'rules_repaired' : 'unchanged');
        if (rulesChanged) {
          // Rules were reinstalled (e.g. after a browser/worker restart). Make
          // already-open tabs obey them without waiting for the next navigation.
          await reconcileOpenTabs({ reason: 'rules_repaired', reloadMissing: true });
        }
        return false;
      }
      // Verification failed despite matching fields: fall through to commit,
      // which records the failure and refuses to install it.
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
      await recordSync(false, 'verification_failed', committed.reason);
    } else {
      await recordSync(true, 'adopted');
      logEnforcement('active session synced from server', {
        sessionId: active.session.id,
        policyVersion: parsed.policyVersion,
      });
    }
    return committed.ok;
  } catch (error) {
    // Offline or signed out: nothing to adopt.
    console.warn('[focusguard] session adoption skipped', (error as Error).message);
    await recordSync(false, 'unavailable', (error as Error).message);
    return false;
  }
}

export async function currentRuleCount(): Promise<number> {
  return installedRuleCount();
}

export { clearAllRules };
