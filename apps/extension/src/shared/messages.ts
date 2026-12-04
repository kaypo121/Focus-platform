/**
 * Runtime message protocol between the popup, content script, block page and the
 * service worker. Keeping the union in one place prevents drift and lets each
 * side narrow on `type`.
 */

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
  scheduledEndAt: string | null;
  serverNow: string;
  remainingSeconds: number;
  policyVerified: boolean;
  rulesInstalled: number;
  pendingEvents: number;
};

export type PopupState = EnforcementView & {
  authenticated: boolean;
  email: string | null;
};

/** Requests the service worker handles. */
export type WorkerRequest =
  | { type: 'signIn'; email: string; password: string }
  | { type: 'getPopupState' }
  | { type: 'getEnforcementView' }
  | { type: 'startSession'; goalId: string; durationMinutes: number; strictness: 'normal' | 'strict'; restrictionIds: string[] }
  | { type: 'emergencyExit'; reasonCategory: string; reason: string }
  | { type: 'classifyPage'; signals: PageSignals }
  | { type: 'recordOverride'; pageIdentity: string; url: string; domain: string }
  | { type: 'recordFeedback'; pageIdentity: string; url: string; domain: string; classifierDecision: 'allow' | 'block' | 'uncertain'; userLabel: 'relevant' | 'irrelevant'; note?: string }
  | { type: 'flushEvents' }
  | { type: 'heartbeat' }
  | { type: 'getBlockContext'; url: string }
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