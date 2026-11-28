import type { SessionPolicy, SignedPolicy } from '@focusguard/policy-schema';
import type { EnforcementStatus } from '@focusguard/contracts';

/** Authenticated user + tokens + the registered device, persisted locally. */
export type AuthState = {
  userId: string;
  email: string;
  displayName: string | null;
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  deviceId: string;
  deviceType: 'chrome_extension' | 'edge_extension';
};

/**
 * The committed session as the extension persists it. The signed policy is the
 * only thing the engine trusts; the surrounding metadata is for recovery and UI.
 */
export type ActiveSession = {
  sessionId: string;
  userId: string;
  deviceId: string;
  strictness: 'normal' | 'strict';
  goalTitle: string;
  goalDescription: string;
  startAt: string;
  scheduledEndAt: string;
  policy: SessionPolicy;
  signature: string;
  keyId: string;
  /** Set once a verified emergency release unlocks the session. */
  releasedAt?: string;
  /** Local wall-clock time when the policy was installed and verified. */
  installedAt: string;
};

export type EnforcementSnapshot = {
  status: EnforcementStatus;
  /** Required for `degraded`/`permissions_revoked`. */
  reason?: string;
  rulesInstalled: number;
  policyVerified: boolean;
  permissionsOk: boolean;
  activeSessionId: string | null;
  updatedAt: string;
};

export type QueuedEvent = {
  id: string;
  sessionId: string;
  deviceId: string;
  type:
    | 'session_prepared'
    | 'session_started'
    | 'session_completed'
    | 'emergency_exit'
    | 'page_decision'
    | 'block_shown'
    | 'override_used'
    | 'decision_marked_wrong'
    | 'enforcement_degraded'
    | 'tamper_detected';
  occurredAt: string;
  payload: Record<string, unknown>;
};

export type CachedClassification = {
  decision: 'allow' | 'block';
  category: string;
  confidence: number;
  reason: string;
  source: 'rule' | 'cache' | 'llm' | 'heuristic' | 'fallback';
  modelVersion: string;
  cachedAt: string;
  cachedUntil: string;
};

export type OverrideGrant = {
  pageIdentity: string;
  grantedAt: string;
};

export type SignedPolicyEnvelope = SignedPolicy;