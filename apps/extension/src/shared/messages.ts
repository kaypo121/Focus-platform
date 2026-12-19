/**
 * Runtime message protocol between the popup, content script, block page and the
 * service worker. Keeping the union in one place prevents drift and lets each
 * side narrow on `type`.
 */

import type { BreakPlan } from '@focusguard/contracts';

export type PageSignals = {
  url: string;
  title?: string;
  textExtract?: string;
  video?: {
    videoId?: string;
    title?: string;
    channel?: string;
    description?: string;
  };
};

export type EnforcementView = {
  status: 'ok' | 'degraded' | 'permissions_revoked' | 'offline' | 'unknown';
  reason?: string;
  activeSessionId: string | null;
  goalTitle: string | null;
  strictness: 'normal' | 'strict' | null;
  startAt: string | null;
  scheduledEndAt: string | null;
  /** Start and end of the planned break the session is on right now, or null. */
  breakStartAt: string | null;
  breakEndsAt: string | null;
  /** Start of the next planned break, or null when none is left. */
  nextBreakAt: string | null;
  serverNow: string;
  remainingSeconds: number;
  policyVerified: boolean;
  rulesInstalled: number;
  pendingEvents: number;
};

/** The last session that ended on this device, kept so the popup can show a finish moment. */
export type FinishedSession = {
  sessionId: string;
  goalTitle: string;
  minutes: number;
  plannedMinutes: number;
  /** Pages set aside during the session (manual and AI). */
  setAside: number;
  /** True when the session was released before its committed end. */
  early: boolean;
  endedAt: string;
};

export type PopupState = EnforcementView & {
  authenticated: boolean;
  email: string | null;
  lastFinished: FinishedSession | null;
};

/** Sent to the content script when the classifier could not decide (PRD FR-C3). */
export type UncertainAsk = {
  goalTitle: string;
  domain: string;
  pageIdentity: string;
  url: string;
  /** How long the question stays on screen; comes from the signed policy. */
  seconds: number;
};

export type ClassifyPageResult = { block: true; contextId: string } | { block: false; ask?: UncertainAsk };

/** Requests the service worker handles. */
export type WorkerRequest =
  | { type: 'signIn'; email: string; password: string }
  | { type: 'getPopupState' }
  | { type: 'getEnforcementView' }
  /** Same view without the server round trip; for pages that poll (the pause page). */
  | { type: 'peekEnforcementView' }
  | { type: 'startSession'; goalId: string; durationMinutes: number; strictness: 'normal' | 'strict'; restrictionIds: string[]; breakPlan?: BreakPlan | null }
  | { type: 'emergencyExit'; reasonCategory: string; reason: string }
  | { type: 'classifyPage'; signals: PageSignals }
  | { type: 'recordOverride'; pageIdentity: string; url: string; domain: string }
  | { type: 'recordFeedback'; pageIdentity: string; url: string; domain: string; classifierDecision: 'allow' | 'block' | 'uncertain'; userLabel: 'relevant' | 'irrelevant'; note?: string }
  | { type: 'flushEvents' }
  | { type: 'heartbeat' }
  | { type: 'getBlockContext'; url: string }
  | { type: 'closeTab' }
  | { type: 'dismissFinished' }
  | { type: 'unlocked' };

/** Responses from the service worker. */
export type WorkerResponse =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string } };

export type BlockContext = {
  decision: 'block' | 'uncertain';
  reasonCode: string;
  detail?: string;
  goalTitle: string;
  goalDescription: string;
  strictness: 'normal' | 'strict';
  /** True when the block came from an explicit manual rule (no AI override). */
  manual: boolean;
  /** True when the block came from the AI classifier (override allowed). */
  aiBlock: boolean;
  pageIdentity: string;
  domain: string;
  targetUrl: string;
};

export function isWorkerRequest(value: unknown): value is WorkerRequest {
  return typeof value === 'object' && value !== null && 'type' in value;
}