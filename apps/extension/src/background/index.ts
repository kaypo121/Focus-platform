import { evaluateActivity } from '@focusguard/policy-engine';
import { authResponseSchema, hostnameFromUrl, normalizePageIdentity } from '@focusguard/contracts';
import type { AuthResponse, BreakPlan, Device } from '@focusguard/contracts';
import { activeBreak, nextBreakBoundary } from '@focusguard/policy-schema';
import { CONFIG } from '../shared/config';
import { apiRequest, clearAuth, isAuthenticated, setAuth, ApiError } from '../shared/api';
import { getItem, setItem } from '../shared/storage';
import { STORAGE_KEYS } from '../shared/storage-keys';
import type { ActiveSession, EnforcementSnapshot, QueuedEvent } from '../shared/types';
import type {
  BlockContext,
  ClassifyPageResult,
  EnforcementView,
  PageSignals,
  PopupState,
  UncertainAsk,
  WorkerRequest,
  WorkerResponse,
} from '../shared/messages';
import { isWorkerRequest } from '../shared/messages';
import { loadTimeState, reconcileWithServer, trustedNow } from '../shared/time';
import {
  commitSignedPolicy,
  loadActiveSession,
  restoreEnforcement,
  adoptServerSession,
  saveActiveSession,
  clearActiveSession,
  clearAllRules,
} from './session-store';
import { installRules, installedRuleCount } from './rules';
import { enqueueEvent, flushEvents, pendingEventCount, safeFlushEvents } from './event-queue';
import { classifyPage } from './classifier-client';
import { sendHeartbeat, currentEnforcementSnapshot, setEnforcementSnapshot } from './heartbeat';
import { prepareSession, startSession, completeSession, emergencyExit } from './session-api';
import { storeBlockContext, loadBlockContext } from '../shared/block-context';
import { claimAsk, countSetAside, dismissFinished, loadLastFinished, recordFinish } from './finish';
import { applyBreakState } from './breaks';

/**
 * FocusGuard service worker.
 *
 * Owns the active session, runs the deterministic policy engine, installs DNR
 * rules, captures navigations, requests goal-aware classification, and reports
 * health. It persists everything needed to reconstruct enforcement because MV3
 * may terminate it at any time.
 *
 * Enforcement order is fixed and lives in the pure policy engine:
 *   essential -> manual -> session rules -> AI -> uncertainty.
 * DNR handles manual domain/category blocks in the network stack; this worker
 * handles goal-aware AI decisions for everything else.
 */

const BLOCK_PAGE = chrome.runtime.getURL('block/block.html');
const MANUAL_BLOCK_PAGE = `${BLOCK_PAGE}?reason=manual_block`;

// In-memory capture of the original URL per tab before a DNR redirect, mirrored
// to storage so the block page can recover it after the redirect.
type PendingNav = Record<string, { url: string; at: number }>;
const NAV_KEY = 'pendingNavigations';

async function rememberNavigation(tabId: number, url: string): Promise<void> {
  const nav = await getItem<PendingNav>(NAV_KEY, {});
  nav[String(tabId)] = { url, at: Date.now() };
  // Prune old entries.
  for (const [key, value] of Object.entries(nav)) {
    if (Date.now() - value.at > 5 * 60_000) delete nav[key];
  }
  await setItem(NAV_KEY, nav);
}

async function takeNavigation(tabId: number): Promise<string | null> {
  const nav = await getItem<PendingNav>(NAV_KEY, {});
  const entry = nav[String(tabId)];
  if (!entry) return null;
  delete nav[String(tabId)];
  await setItem(NAV_KEY, nav);
  return entry.url;
}

async function recordEvent(event: Omit<QueuedEvent, 'id' | 'occurredAt'> & Partial<Pick<QueuedEvent, 'id' | 'occurredAt'>>): Promise<void> {
  await enqueueEvent({
    id: event.id ?? crypto.randomUUID(),
    occurredAt: event.occurredAt ?? new Date().toISOString(),
    sessionId: event.sessionId,
    deviceId: event.deviceId,
    type: event.type,
    payload: event.payload,
  });
}

// ---------------------------------------------------------------------------
// Alarms
// ---------------------------------------------------------------------------

async function scheduleSessionEnd(session: ActiveSession): Promise<void> {
  const endMs = Date.parse(session.scheduledEndAt);
  if (Number.isNaN(endMs)) return;
  // chrome.alarms fires on the machine's wall clock, while the session ends on
  // the trusted timeline. The remaining trusted interval advances at the same
  // rate as wall time, so schedule the alarm after that many real milliseconds.
  // The minute maintenance tick re-checks with trusted time, so a changed clock
  // cannot silently extend enforcement by more than a minute.
  const { offsetMs, trustedHighWaterMarkMs } = await loadTimeState();
  const trustedNowMs = Math.max(trustedHighWaterMarkMs, Date.now() + offsetMs);
  const delay = Math.max(1, endMs - trustedNowMs);
  await chrome.alarms.create(CONFIG.sessionEndAlarm, { when: Date.now() + delay });
}

async function ensureMaintenanceAlarm(): Promise<void> {
  const existing = await chrome.alarms.get(CONFIG.maintenanceAlarm);
  if (!existing) {
    await chrome.alarms.create(CONFIG.maintenanceAlarm, { periodInMinutes: 1 });
  }
}

async function handleSessionEnd(): Promise<void> {
  // Completion must still run just after the signed end time, when normal
  // active checks would reject the policy as expired.
  const session = await loadActiveSession({ allowExpired: true });
  if (!session) return;
  const { now } = await trustedNow();
  if (now.getTime() < Date.parse(session.scheduledEndAt)) {
    // Woke early (clock change); reschedule for the remaining time.
    await scheduleSessionEnd(session);
    return;
  }
  await completeActiveSession(session, 'elapsed');
}

async function completeActiveSession(session: ActiveSession, reason: 'elapsed' | 'device_reported'): Promise<void> {
  const auth = await isAuthenticated();
  await clearAllRules();
  await clearActiveSession();
  await recordFinish(session, reason === 'elapsed' ? Date.parse(session.scheduledEndAt) : Date.now(), false);
  await setEnforcementSnapshot({
    status: 'ok',
    rulesInstalled: 0,
    policyVerified: false,
    permissionsOk: true,
    activeSessionId: null,
    updatedAt: new Date().toISOString(),
  });
  await chrome.alarms.clear(CONFIG.sessionEndAlarm);
  if (auth) {
    try {
      await completeSession(session.sessionId, session.deviceId, new Date().toISOString());
    } catch {
      // Offline: the server finalises expired sessions authoritatively; the
      // local session is already cleared and will reconcile on reconnect.
    }
    await recordEvent({
      sessionId: session.sessionId,
      deviceId: session.deviceId,
      type: 'session_completed',
      payload: { strictness: session.strictness },
    });
  }
}

// ---------------------------------------------------------------------------
// Enforcement
// ---------------------------------------------------------------------------

async function updateEnforcementStatus(patch: Partial<EnforcementSnapshot>): Promise<void> {
  const current = await currentEnforcementSnapshot();
  await setEnforcementSnapshot({ ...current, ...patch, updatedAt: new Date().toISOString() });
}

type PageVerdict = { block: BlockContext } | { ask: UncertainAsk } | null;

/**
 * An uncertain page stays open, with one short question (PRD FR-C3). Asked once
 * per site per session so it cannot turn into nagging.
 */
async function askAbout(session: ActiveSession, domain: string, pageIdentity: string, url: string): Promise<PageVerdict> {
  if (!(await claimAsk(session.sessionId, domain))) return null;
  return {
    ask: { goalTitle: session.goalTitle, domain, pageIdentity, url, seconds: session.policy.uncertainty.promptSeconds },
  };
}

/**
 * Goal-aware classification for a page the content script reported. Returns the
 * block context when the page must be blocked, a question when the classifier
 * could not decide, or null to allow it.
 */
async function evaluatePageForGoal(session: ActiveSession, signals: PageSignals): Promise<PageVerdict> {
  const domain = hostnameFromUrl(signals.url) ?? '';
  const pageIdentity = normalizePageIdentity(signals.url);
  const { now } = await trustedNow();

  // Fast path: the pure engine can decide without AI for essential/manual rules.
  const preDecision = evaluateActivity(session.policy, now, { url: signals.url });
  // A planned break: nothing is checked, classified or asked about (ADR-0015).
  if (preDecision.reasonCode === 'break') return null;
  if (preDecision.decision === 'block' && preDecision.reasonCode === 'manual_block') {
    // DNR normally catches this first; handle defensively. Manual blocks are
    // never overridable.
    return {
      block: buildBlockContext(session, 'block', 'manual_block', preDecision.detail, domain, pageIdentity, signals.url, true, false),
    };
  }
  if (preDecision.decision === 'allow' && (preDecision.reasonCode === 'essential' || preDecision.reasonCode === 'session_rule_allow')) {
    return null;
  }

  // There is no self-unlock path: a blocked page stays blocked for the whole
  // session unless it is reclassified as relevant or configured as a learning
  // resource before the session started. Legacy override storage is ignored.

  // Do not silently allow when local auth is missing: classifyPage fails
  // closed into uncertainty, which keeps the page open with a prompt.
  const result = await classifyPage({
    sessionId: session.sessionId,
    deviceId: session.deviceId,
    goalId: session.policy.goal.id,
    signals,
  });

  if (!result.ok) {
    // Classifier unavailable/offline: uncertainty -> allow, never block.
    await recordEvent({
      sessionId: session.sessionId,
      deviceId: session.deviceId,
      type: 'page_decision',
      payload: { decision: 'uncertain', reasonCode: 'classifier_unavailable', domain, source: 'fallback' },
    });
    return askAbout(session, domain, pageIdentity, signals.url);
  }

  const classification = result.classification;
  const source = classification.source === 'rule' ? 'cache' : classification.source;
  const decision = evaluateActivity(session.policy, now, {
    url: signals.url,
    classification: {
      decision: classification.decision,
      confidence: classification.confidence,
      category: classification.category,
      source,
      modelVersion: classification.modelVersion,
    },
  });

  await recordEvent({
    sessionId: session.sessionId,
    deviceId: session.deviceId,
    type: 'page_decision',
    payload: {
      decision: decision.decision,
      reasonCode: decision.reasonCode,
      source: classification.source,
      category: classification.category,
      confidence: classification.confidence,
      domain,
    },
  });

  if (decision.decision === 'block') {
    return {
      block: buildBlockContext(session, 'block', decision.reasonCode, classification.reason, domain, result.pageIdentity, signals.url, false, true),
    };
  }
  // Uncertain never blocks: the page stays open and the user is asked.
  if (decision.decision === 'uncertain') return askAbout(session, domain, result.pageIdentity, signals.url);
  return null;
}

function buildBlockContext(
  session: ActiveSession,
  decision: 'block' | 'uncertain',
  reasonCode: string,
  detail: string | undefined,
  domain: string,
  pageIdentity: string,
  targetUrl: string,
  manual: boolean,
  aiBlock: boolean,
): BlockContext {
  return {
    decision,
    reasonCode,
    detail,
    goalTitle: session.goalTitle,
    goalDescription: session.goalDescription,
    strictness: session.strictness,
    manual,
    aiBlock,
    pageIdentity,
    domain,
    // The full, navigable URL. `pageIdentity` is only a scheme-less cache key.
    targetUrl,
  };
}

// ---------------------------------------------------------------------------
// Message handling
// ---------------------------------------------------------------------------

function detectDeviceType(): 'chrome_extension' | 'edge_extension' {
  return /Edg\//.test(navigator.userAgent) ? 'edge_extension' : 'chrome_extension';
}

function detectBrowserVersion(): string | undefined {
  const match = navigator.userAgent.match(/(?:Edg|Chrome)\/([\d.]+)/);
  return match?.[1];
}

/**
 * Authenticates the extension and registers this browser as a device.
 *
 * Runs in the service worker so the request is not blocked by the API's CORS
 * policy (extension pages send a `chrome-extension://` Origin). The popup only
 * forwards credentials over the internal message channel.
 */
async function handleSignIn(input: { email: string; password: string }): Promise<{ email: string }> {
  console.info('[focusguard] sign-in requested');
  const rawAuth = await apiRequest<unknown>('/auth/login', {
    method: 'POST',
    anonymous: true,
    body: { email: input.email, password: input.password },
  });
  const parsedAuth = authResponseSchema.safeParse(rawAuth);
  if (!parsedAuth.success) {
    throw new ApiError('INTERNAL_ERROR', 'The server returned an unexpected sign-in response.', 502);
  }
  const authResponse: AuthResponse = parsedAuth.data;

  const deviceType = detectDeviceType();
  // Keep the registered device id across a re-login for the same account so an
  // active session bound to this device is not abandoned.
  const previousAuth = await isAuthenticated();
  const deviceId =
    previousAuth && previousAuth.userId === authResponse.user.id && previousAuth.deviceId
      ? previousAuth.deviceId
      : crypto.randomUUID();
  await setAuth({
    userId: authResponse.user.id,
    email: authResponse.user.email,
    displayName: authResponse.user.displayName,
    accessToken: authResponse.tokens.accessToken,
    accessTokenExpiresAt: authResponse.tokens.accessTokenExpiresAt,
    refreshToken: authResponse.tokens.refreshToken,
    refreshTokenExpiresAt: authResponse.tokens.refreshTokenExpiresAt,
    deviceId,
    deviceType,
  });

  try {
    const browserVersion = detectBrowserVersion();
    await apiRequest<Device>('/devices/register', {
      method: 'POST',
      body: {
        deviceId,
        type: deviceType,
        name: deviceType === 'edge_extension' ? 'Edge extension' : 'Chrome extension',
        ...(browserVersion ? { browserVersion } : {}),
      },
    });
    console.info('[focusguard] device registered for signed-in user');
  } catch (error) {
    // Do not leave a half-signed-in state where the device is unknown.
    await clearAuth();
    console.warn('[focusguard] device registration failed; auth cleared', (error as Error).message);
    throw error;
  }

  return { email: authResponse.user.email };
}

async function buildEnforcementView(reconcile = true): Promise<EnforcementView> {
  const auth = await isAuthenticated();
  let session = await loadActiveSession();
  if (auth && reconcile) {
    // Always reconcile with the server on popup open, even when a local
    // session exists. A stale local session (e.g. one started before a
    // restriction was selected) would otherwise keep its old policy/rules and
    // never pick up the current signed policy.
    const adopted = await adoptServerSession({ force: true });
    session = await loadActiveSession();
    if (session) {
      console.info(
        '[focusguard] reconciled active session from server',
        session.sessionId,
        adopted ? '(updated)' : '(unchanged)',
      );
      await scheduleSessionEnd(session);
    }
  } else if (session) {
    // Re-arm the end alarm on popup open in case the worker was restarted.
    await scheduleSessionEnd(session);
  }

  // Settle rules, badge and the next break alarm before reporting state, so the popup never shows a stale break.
  if (session) await applyBreakState();

  const snapshot = await currentEnforcementSnapshot();
  const { now } = await trustedNow();
  const pending = await pendingEventCount();
  const breakNow = session ? activeBreak(session.policy, now) : null;
  const breakNext = session ? nextBreakBoundary(session.policy, now) : null;
  const remainingSeconds = session ? Math.max(0, Math.floor((Date.parse(session.scheduledEndAt) - now.getTime()) / 1000)) : 0;

  let status = snapshot.status;
  let reason = snapshot.reason;
  // Reflect a verified active policy as ok so the popup does not stay "Unknown"
  // after a successful session start/adoption when no heartbeat has run yet.
  if (session && snapshot.policyVerified && status === 'unknown') {
    status = 'ok';
  }
  if (!session && !auth) {
    status = 'unknown';
    reason = undefined;
  }

  return {
    status,
    reason,
    activeSessionId: session?.sessionId ?? null,
    goalTitle: session?.goalTitle ?? null,
    strictness: session?.strictness ?? null,
    startAt: session?.startAt ?? null,
    scheduledEndAt: session?.scheduledEndAt ?? null,
    breakStartAt: breakNow?.startAt ?? null,
    breakEndsAt: breakNow?.endAt ?? null,
    nextBreakAt: breakNext?.kind === 'break_start' ? breakNext.at : null,
    serverNow: now.toISOString(),
    remainingSeconds,
    policyVerified: snapshot.policyVerified,
    rulesInstalled: snapshot.rulesInstalled,
    pendingEvents: pending,
  };
}

async function handleStartSession(input: {
  goalId: string;
  durationMinutes: number;
  strictness: 'normal' | 'strict';
  restrictionIds: string[];
  learningResources?: Array<{ value: string; label?: string }>;
  breakPlan?: BreakPlan | null;
}): Promise<Record<string, unknown>> {
  const auth = await isAuthenticated();
  if (!auth) throw new ApiError('UNAUTHENTICATED', 'Sign in to start a session.', 401);

  const existing = await loadActiveSession();
  if (existing) throw new ApiError('CONFLICT', 'A focus session is already active.', 409);

  const prepared = await prepareSession({ ...input, deviceId: auth.deviceId });
  // Anchor the trusted clock before verifying/installing the policy.
  await reconcileWithServer(prepared.serverTime);
  const started = await startSession(prepared.session.id);
  await reconcileWithServer(started.serverTime);

  const committed = await commitSignedPolicy({
    policy: started.policy,
    signature: started.signature,
    keyId: started.keyId,
    session: {
      id: started.session.id,
      goalTitle: prepared.preview.goalTitle,
      goalDescription: prepared.preview.goalDescription,
      strictness: input.strictness,
      startAt: started.session.startAt ?? prepared.preview.startAt,
      scheduledEndAt: started.session.scheduledEndAt ?? prepared.preview.expectedEndAt,
    },
    userId: auth.userId,
    deviceId: auth.deviceId,
  });
  if (!committed.ok) {
    throw new ApiError('SESSION_STATE_INVALID', `Policy rejected: ${committed.reason}`, 400);
  }

  const active = await loadActiveSession();
  if (active) await scheduleSessionEnd(active);
  await ensureMaintenanceAlarm();
  await applyBreakState();

  await recordEvent({
    sessionId: started.session.id,
    deviceId: auth.deviceId,
    type: 'session_started',
    payload: { strictness: input.strictness, durationMinutes: input.durationMinutes, goalId: input.goalId },
  });

  return { sessionId: started.session.id, scheduledEndAt: active?.scheduledEndAt ?? null };
}

async function handleEmergencyExit(input: { reasonCategory: string; reason: string }): Promise<Record<string, unknown>> {
  const auth = await isAuthenticated();
  if (!auth) throw new ApiError('UNAUTHENTICATED', 'Sign in first.', 401);
  const session = await loadActiveSession();
  if (!session) throw new ApiError('RESOURCE_NOT_FOUND', 'No active session.', 404);

  let response;
  try {
    response = await emergencyExit(session.sessionId, {
      deviceId: auth.deviceId,
      reasonCategory: input.reasonCategory,
      reason: input.reason,
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === 'COOLDOWN_ACTIVE') {
      return { status: 'cooldown', message: error.message };
    }
    throw error;
  }

  if (response.status === 'cooldown') {
    return { status: 'cooldown', availableAt: response.availableAt, cooldownSeconds: response.cooldownSeconds };
  }

  // Verify the signed release before unlocking. A forged/unsigned release never unlocks.
  const { verifySignedRelease } = await import('@focusguard/policy-schema');
  const verification = verifySignedRelease(response.release, {
    now: (await trustedNow()).now,
    keyring: (await import('../shared/config')).verificationKeyring(),
    sessionId: session.sessionId,
    deviceId: session.deviceId,
    userId: auth.userId,
  });
  if (!verification.ok || !response.release) {
    throw new ApiError('SESSION_STATE_INVALID', `Release rejected: ${verification.ok ? 'missing release' : verification.message}`, 400);
  }

  await setItem(STORAGE_KEYS.emergencyRelease, response.release);
  const released: ActiveSession = { ...session, releasedAt: new Date().toISOString() };
  await saveActiveSession(released);
  await clearAllRules();
  await clearActiveSession();
  await recordFinish(session, (await trustedNow()).now.getTime(), true);
  await chrome.alarms.clear(CONFIG.sessionEndAlarm);
  await updateEnforcementStatus({ status: 'ok', rulesInstalled: 0, policyVerified: false, activeSessionId: null });

  await recordEvent({
    sessionId: session.sessionId,
    deviceId: session.deviceId,
    type: 'emergency_exit',
    payload: { emergencyReasonCategory: input.reasonCategory, note: 'released' },
  });

  return { status: 'released' };
}

async function handleRecordFeedback(input: {
  pageIdentity: string;
  url: string;
  domain: string;
  classifierDecision: 'allow' | 'block' | 'uncertain';
  userLabel: 'relevant' | 'irrelevant';
  note?: string;
}): Promise<void> {
  const auth = await isAuthenticated();
  const session = await loadActiveSession();
  if (!auth || !session) return;
  const { apiRequest } = await import('../shared/api');
  try {
    await apiRequest('/feedback', {
      method: 'POST',
      body: {
        sessionId: session.sessionId,
        pageIdentity: input.pageIdentity,
        url: input.url,
        domain: input.domain,
        classifierDecision: input.classifierDecision,
        userLabel: input.userLabel,
        ...(input.note ? { note: input.note } : {}),
      },
    });
  } catch {
    // Feedback is best-effort; never block the user on it.
  }
  // Answering the "is this part of your goal?" question is not a wrong decision.
  if (input.classifierDecision === 'uncertain') return;
  await recordEvent({
    sessionId: session.sessionId,
    deviceId: session.deviceId,
    type: 'decision_marked_wrong',
    payload: { domain: input.domain, note: input.userLabel },
  });
}

async function handleGetBlockContext(url: string): Promise<BlockContext | null> {
  const session = await loadActiveSession();
  if (!session) return null;
  const domain = hostnameFromUrl(url) ?? '';
  await countSetAside(session.sessionId);
  // Manual blocks arrive via DNR redirect with reason=manual_block.
  return buildBlockContext(
    session,
    'block',
    'manual_block',
    'This site is on your block list.',
    domain,
    normalizePageIdentity(url),
    url,
    true,
    false,
  );
}

async function dispatch(request: WorkerRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  switch (request.type) {
    case 'signIn':
      return handleSignIn(request);
    case 'getPopupState': {
      const view = await buildEnforcementView();
      const auth = await isAuthenticated();
      const state: PopupState = {
        ...view,
        authenticated: Boolean(auth),
        email: auth?.email ?? null,
        lastFinished: await loadLastFinished(),
      };
      return state;
    }
    case 'getEnforcementView':
      return buildEnforcementView();
    case 'peekEnforcementView':
      return buildEnforcementView(false);
    case 'startSession':
      return handleStartSession(request);
    case 'emergencyExit':
      return handleEmergencyExit(request);
    case 'classifyPage': {
      const session = await loadActiveSession();
      if (!session) return { block: false } satisfies ClassifyPageResult;
      const verdict = await evaluatePageForGoal(session, request.signals);
      if (!verdict) return { block: false } satisfies ClassifyPageResult;
      if ('ask' in verdict) return { block: false, ask: verdict.ask } satisfies ClassifyPageResult;
      await countSetAside(session.sessionId);
      const contextId = await storeBlockContext(verdict.block);
      return { block: true, contextId } satisfies ClassifyPageResult;
    }
    case 'recordFeedback':
      return handleRecordFeedback(request);
    case 'flushEvents':
      return { accepted: await flushEvents() };
    case 'heartbeat':
      await sendHeartbeat();
      return { ok: true };
    case 'getBlockContext': {
      const tabId = sender.tab?.id;
      let url = request.url;
      if (tabId !== undefined) {
        const remembered = await takeNavigation(tabId);
        if (remembered) url = remembered;
      }
      return handleGetBlockContext(url);
    }
    case 'closeTab':
      if (sender.tab?.id !== undefined) await chrome.tabs.remove(sender.tab.id);
      return { ok: true };
    case 'dismissFinished':
      await dismissFinished();
      return { ok: true };
    case 'unlocked':
      return { ok: true };
    default:
      throw new ApiError('VALIDATION_ERROR', 'Unknown message type.', 400);
  }
}

// ---------------------------------------------------------------------------
// Lifecycle wiring
// ---------------------------------------------------------------------------

const EXTENSION_PAGE_ONLY = new Set<WorkerRequest['type']>([
  'signIn',
  'getPopupState',
  'startSession',
  'emergencyExit',
  'flushEvents',
  'heartbeat',
  'getBlockContext',
  'dismissFinished',
  'unlocked',
]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isWorkerRequest(message)) return false;
  if (sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false, error: { code: 'FORBIDDEN', message: 'Untrusted sender.' } } satisfies WorkerResponse);
    return false;
  }
  if (
    EXTENSION_PAGE_ONLY.has(message.type) &&
    !sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`)
  ) {
    sendResponse({ ok: false, error: { code: 'FORBIDDEN', message: 'Message not allowed from a page.' } } satisfies WorkerResponse);
    return false;
  }
  const type = message.type ?? 'unknown';
  console.info('[focusguard] message received', type);
  dispatch(message, sender)
    .then((data) => {
      console.info('[focusguard] message handled', type);
      sendResponse({ ok: true, data } satisfies WorkerResponse);
    })
    .catch((error: unknown) => {
      const code = error instanceof ApiError ? error.code : 'INTERNAL_ERROR';
      const text = error instanceof Error ? error.message : 'Unexpected error';
      console.warn('[focusguard] message failed', type, code, text);
      sendResponse({ ok: false, error: { code, message: text } } satisfies WorkerResponse);
    });
  return true; // async
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === CONFIG.sessionEndAlarm) {
    await handleSessionEnd();
  } else if (alarm.name === CONFIG.breakAlarm) {
    await applyBreakState();
  } else if (alarm.name === CONFIG.maintenanceAlarm) {
    await restoreEnforcement();
    // Re-check the trusted end time every minute. This both reschedules the end
    // alarm after a clock change and completes the session even if the one-shot
    // alarm was lost or the clock was moved backwards.
    const session = await loadActiveSession();
    if (session) await handleSessionEnd();
    await applyBreakState();
    await sendHeartbeat();
    await safeFlushEvents();
  }
});

chrome.webNavigation.onBeforeNavigate.addListener(
  (details) => {
    if (details.frameId !== 0) return;
    if (details.url.startsWith('http://') || details.url.startsWith('https://')) {
      void rememberNavigation(details.tabId, details.url);
    }
  },
  { url: [{ urlMatches: '^https?://.*' }] },
);

// SPAs (YouTube etc.) change pages without a document load; the content
// script's isolated history hooks cannot see the page's own pushState, so the
// browser's webNavigation event triggers a fresh check.
chrome.webNavigation.onHistoryStateUpdated.addListener(
  (details) => {
    if (details.frameId !== 0) return;
    if (!details.url.startsWith('http://') && !details.url.startsWith('https://')) return;
    void rememberNavigation(details.tabId, details.url);
    void chrome.tabs.sendMessage(details.tabId, { type: 'recheck' }).catch(() => undefined);
  },
  { url: [{ urlMatches: '^https?://.*' }] },
);

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const nav = await getItem<PendingNav>(NAV_KEY, {});
  if (nav[String(tabId)]) {
    delete nav[String(tabId)];
    await setItem(NAV_KEY, nav);
  }
});

chrome.runtime.onInstalled.addListener(async (details) => {
  await ensureMaintenanceAlarm();
  await restoreEnforcement();
  if (details.reason === 'install' || details.reason === 'update') {
    // Reinstall rules and report degraded status honestly if anything is off.
    const result = await restoreEnforcement();
    if (result.degraded) {
      await updateEnforcementStatus({ status: 'degraded', reason: result.degraded });
    }
  }
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureMaintenanceAlarm();
  await restoreEnforcement();
  const session = await loadActiveSession();
  if (session) await scheduleSessionEnd(session);
  await applyBreakState();
  await sendHeartbeat();
  await safeFlushEvents();
});

// Top-level: on every worker wake, attempt to restore enforcement and reconcile.
void (async () => {
  await ensureMaintenanceAlarm();
  await restoreEnforcement();
  const session = await loadActiveSession();
  if (session) await scheduleSessionEnd(session);
  await applyBreakState();
})();

