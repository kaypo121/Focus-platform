/**
 * Runtime message protocol between the popup, content script, block page and the
 * service worker. Keeping the union in one place prevents drift and lets each
 * side narrow on `type`.
 */

import { breakPlanSchema, type BreakPlan } from '@focusguard/contracts';
import type { EnforcementDiagnostics } from './types';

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
  diagnostics: EnforcementDiagnostics;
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
  | { type: 'startSession'; goalId: string; durationMinutes: number; strictness: 'normal' | 'strict'; restrictionIds: string[]; learningResources?: Array<{ value: string; label?: string }>; breakPlan?: BreakPlan | null }
  | { type: 'emergencyExit'; reasonCategory: string; reason: string }
  | { type: 'classifyPage'; signals: PageSignals }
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
  /** True when the block came from an explicit manual rule. */
  manual: boolean;
  /** True when the block came from the AI classifier ("Wrong call? Tell us" available). */
  aiBlock: boolean;
  pageIdentity: string;
  domain: string;
  targetUrl: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBoundedString(value: unknown, max: number, min = 0): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max;
}

function isPageSignals(value: unknown): value is PageSignals {
  if (!isRecord(value)) return false;
  if (!isBoundedString(value.url, 2048)) return false;
  if (value.title !== undefined && !isBoundedString(value.title, 300)) return false;
  if (value.textExtract !== undefined && !isBoundedString(value.textExtract, 1200)) return false;
  if (value.video !== undefined) {
    if (!isRecord(value.video)) return false;
    const video = value.video;
    if (video.videoId !== undefined && !isBoundedString(video.videoId, 32)) return false;
    if (video.title !== undefined && !isBoundedString(video.title, 300)) return false;
    if (video.channel !== undefined && !isBoundedString(video.channel, 160)) return false;
    if (video.description !== undefined && !isBoundedString(video.description, 600)) return false;
  }
  return true;
}

function isBreakPlanOrNull(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return breakPlanSchema.safeParse(value).success;
}

/**
 * Structural validation of every runtime message. The type field alone is not
 * enough: handlers rely on these shapes, and a malformed message from another
 * extension context must be rejected before it reaches them.
 */
export function isWorkerRequest(value: unknown): value is WorkerRequest {
  if (!isRecord(value) || typeof value.type !== 'string') return false;
  switch (value.type) {
    case 'signIn':
      return isBoundedString(value.email, 254, 1) && isBoundedString(value.password, 128, 1);
    case 'getPopupState':
    case 'getEnforcementView':
    case 'peekEnforcementView':
    case 'flushEvents':
    case 'heartbeat':
    case 'closeTab':
    case 'dismissFinished':
    case 'unlocked':
      return true;
    case 'startSession':
      return (
        typeof value.goalId === 'string' &&
        value.goalId.length > 0 &&
        value.goalId.length <= 64 &&
        typeof value.durationMinutes === 'number' &&
        Number.isFinite(value.durationMinutes) &&
        (value.strictness === 'normal' || value.strictness === 'strict') &&
        Array.isArray(value.restrictionIds) &&
        value.restrictionIds.length <= 100 &&
        value.restrictionIds.every((id) => isBoundedString(id, 64, 1)) &&
        (value.learningResources === undefined ||
          (Array.isArray(value.learningResources) &&
            value.learningResources.length <= 50 &&
            value.learningResources.every(
              (resource) =>
                isRecord(resource) &&
                isBoundedString(resource.value, 2048, 1) &&
                (resource.label === undefined || isBoundedString(resource.label, 120)),
            ))) &&
        isBreakPlanOrNull(value.breakPlan)
      );
    case 'emergencyExit':
      return (
        isBoundedString(value.reasonCategory, 64, 1) &&
        isBoundedString(value.reason, 500, 1)
      );
    case 'classifyPage':
      return isPageSignals(value.signals);
    case 'recordFeedback':
      return (
        isBoundedString(value.pageIdentity, 512) &&
        isBoundedString(value.url, 2048, 1) &&
        isBoundedString(value.domain, 253) &&
        (value.classifierDecision === 'allow' ||
          value.classifierDecision === 'block' ||
          value.classifierDecision === 'uncertain') &&
        (value.userLabel === 'relevant' || value.userLabel === 'irrelevant') &&
        (value.note === undefined || isBoundedString(value.note, 500))
      );
    case 'getBlockContext':
      return isBoundedString(value.url, 2048);
    default:
      return false;
  }
}