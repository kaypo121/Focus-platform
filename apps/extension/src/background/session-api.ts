import type {
  BreakPlan,
  EnforcementStatus,
  StartSessionResponse,
  PrepareSessionResponse,
  EmergencyExitResponse,
} from '@focusguard/contracts';
import { apiRequest } from '../shared/api';

/** Backend session lifecycle calls used by the popup and service worker. */

export function prepareSession(input: {
  goalId: string;
  durationMinutes: number;
  strictness: 'normal' | 'strict';
  restrictionIds: string[];
  learningResources?: Array<{ value: string; label?: string }>;
  breakPlan?: BreakPlan | null;
  deviceId: string;
}): Promise<PrepareSessionResponse> {
  return apiRequest<PrepareSessionResponse>('/sessions/prepare', {
    method: 'POST',
    body: input,
    idempotencyKey: crypto.randomUUID(),
  });
}

export function startSession(sessionId: string): Promise<StartSessionResponse> {
  return apiRequest<StartSessionResponse>(`/sessions/${sessionId}/start`, {
    method: 'POST',
    idempotencyKey: crypto.randomUUID(),
  });
}

export function completeSession(sessionId: string, deviceId: string, endedAt: string): Promise<unknown> {
  return apiRequest(`/sessions/${sessionId}/complete`, {
    method: 'POST',
    body: { deviceId, endedAt, reason: 'elapsed' },
  });
}

export function emergencyExit(
  sessionId: string,
  input: { deviceId: string; reasonCategory: string; reason: string },
): Promise<EmergencyExitResponse> {
  return apiRequest<EmergencyExitResponse>(`/sessions/${sessionId}/emergency-exit`, {
    method: 'POST',
    body: input,
    idempotencyKey: crypto.randomUUID(),
  });
}

export function acknowledgeSessionDevice(
  sessionId: string,
  input: { deviceId: string; policyVersion: number; enforcementStatus: EnforcementStatus },
): Promise<unknown> {
  return apiRequest(`/sessions/${sessionId}/ack`, {
    method: 'POST',
    body: input,
  });
}