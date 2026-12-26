import {
  planBreaks,
  type ActiveSessionResponse,
  type BreakPlan,
  type CompletionMode,
  type FocusSession,
  type PlannedBreak,
} from '@focusguard/contracts';

/**
 * Pure restoration and scheduling helpers for an active focus session.
 *
 * The backend session row is the source of truth. Nothing here reads browser
 * storage or keeps a rival client-side timer: every derived value is computed
 * from the server timestamps and persisted session fields, so a remount,
 * refresh or navigation away and back restores the same session.
 */

export const SESSION_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSessionId(value: string | null | undefined): value is string {
  return typeof value === 'string' && SESSION_UUID_PATTERN.test(value);
}

export function sessionPath(sessionId: string): string {
  return `/sessions/${sessionId}`;
}

/**
 * Finds the original active session to resume from `/sessions/active`.
 * Ended, configuring or malformed entries never produce a redirect.
 */
export function resumeHrefForActiveSession(
  response: Pick<ActiveSessionResponse, 'session'> | null | undefined,
): string | null {
  const session = response?.session;
  if (!session || session.status !== 'active' || !isSessionId(session.id)) return null;
  return sessionPath(session.id);
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export type SessionTimeline = {
  active: boolean;
  startsAtMs: number | null;
  endsAtMs: number | null;
  totalSeconds: number;
  elapsedSeconds: number;
  remainingSeconds: number;
  /** True when an active session's committed end time has passed and the server should finalize it. */
  dueForFinalization: boolean;
};

/**
 * Authoritative timing for a session at a given instant. Remaining time only
 * depends on the server's scheduledEndAt, never on when this page mounted.
 */
export function sessionTimeline(
  session: Pick<FocusSession, 'status' | 'startAt' | 'scheduledEndAt' | 'durationMinutes' | 'maxDurationMinutes'>,
  nowMs: number,
): SessionTimeline {
  const startsAtMs = parseTime(session.startAt);
  const endsAtMs = parseTime(session.scheduledEndAt);
  const active = session.status === 'active';
  const totalSeconds =
    startsAtMs !== null && endsAtMs !== null
      ? Math.max(0, Math.floor((endsAtMs - startsAtMs) / 1000))
      : Math.max(0, (session.maxDurationMinutes ?? session.durationMinutes) * 60);
  const remainingSeconds =
    active && endsAtMs !== null ? Math.max(0, Math.floor((endsAtMs - nowMs) / 1000)) : 0;
  const effectiveNowMs = endsAtMs === null ? nowMs : Math.min(nowMs, endsAtMs);
  const elapsedSeconds =
    startsAtMs === null
      ? 0
      : Math.max(0, Math.floor((effectiveNowMs - startsAtMs) / 1000));
  return {
    active,
    startsAtMs,
    endsAtMs,
    totalSeconds,
    elapsedSeconds,
    remainingSeconds,
    dueForFinalization: active && endsAtMs !== null && nowMs >= endsAtMs,
  };
}

/**
 * Planned breaks are the same pure windows the backend signs into the policy:
 * computed once from the committed start/end and the persisted break plan.
 */
export function plannedBreaksForSession(
  session: Pick<FocusSession, 'startAt' | 'scheduledEndAt' | 'breakPlan'>,
): PlannedBreak[] {
  const plan = session.breakPlan as BreakPlan | null | undefined;
  const startsAtMs = parseTime(session.startAt);
  const endsAtMs = parseTime(session.scheduledEndAt);
  if (!plan || startsAtMs === null || endsAtMs === null || endsAtMs <= startsAtMs) return [];
  return planBreaks(new Date(startsAtMs), new Date(endsAtMs), plan);
}

export type BreakPhase = 'completed' | 'active' | 'upcoming';

export type BreakSchedule = {
  breaks: PlannedBreak[];
  activeBreak: PlannedBreak | null;
  nextBreak: PlannedBreak | null;
  upcoming: PlannedBreak[];
};

export function breakPhase(window: PlannedBreak, nowMs: number): BreakPhase {
  const startsAtMs = parseTime(window.startAt);
  const endsAtMs = parseTime(window.endAt);
  if (startsAtMs === null || endsAtMs === null) return 'upcoming';
  if (nowMs >= endsAtMs) return 'completed';
  if (nowMs >= startsAtMs) return 'active';
  return 'upcoming';
}

export function breakScheduleForSession(
  session: Pick<FocusSession, 'startAt' | 'scheduledEndAt' | 'breakPlan'>,
  nowMs: number,
): BreakSchedule {
  const breaks = plannedBreaksForSession(session);
  let activeBreak: PlannedBreak | null = null;
  let nextBreak: PlannedBreak | null = null;
  const upcoming: PlannedBreak[] = [];
  for (const window of breaks) {
    const phase = breakPhase(window, nowMs);
    if (phase === 'active') activeBreak = window;
    if (phase === 'upcoming') {
      if (!nextBreak) nextBreak = window;
      upcoming.push(window);
    }
  }
  return { breaks, activeBreak, nextBreak, upcoming };
}

export function isTaskCompletionMode(mode: CompletionMode | string | null | undefined): boolean {
  return mode === 'task_completion' || mode === 'combined';
}

type TaskSession = Pick<
  FocusSession,
  'status' | 'completionMode' | 'taskCompletedAt' | 'deviceId'
>;

/**
 * Whether a report request should be sent at all. Persisted taskCompletedAt
 * blocks duplicates after refresh/remount, and the in-flight busy guard blocks
 * double clicks within one render.
 */
export function canReportTaskCompletion(session: TaskSession | null | undefined, busy = false): boolean {
  if (!session || busy) return false;
  if (session.status !== 'active') return false;
  if (!isTaskCompletionMode(session.completionMode)) return false;
  if (session.taskCompletedAt) return false;
  if (!session.deviceId) return false;
  return true;
}

export type TaskCompletionView = {
  isTaskMode: boolean;
  reported: boolean;
  reportedAt: string | null;
  canReport: boolean;
  buttonLabel: string;
  message: string;
};

/**
 * Restorable task-completion state derived from the server session. A
 * combined session can be active with taskCompletedAt already recorded; that
 * state is shown after a reload instead of inviting a duplicate report.
 */
export function taskCompletionView(
  session: TaskSession,
  options: { busy?: boolean; feedback?: string } = {},
): TaskCompletionView {
  const isTaskMode = isTaskCompletionMode(session.completionMode);
  const reportedAt = session.taskCompletedAt ?? null;
  const reported = Boolean(reportedAt);
  const busy = Boolean(options.busy);
  const canReport = canReportTaskCompletion(session, busy);
  const feedback = options.feedback?.trim() ?? '';
  let message = feedback;
  if (!message && reported) {
    message =
      session.completionMode === 'combined'
        ? 'Objective recorded. This session ends once at least half the committed time has been served.'
        : 'Objective reported complete.';
  }
  return {
    isTaskMode,
    reported,
    reportedAt,
    canReport,
    buttonLabel: busy ? 'Reporting...' : reported ? 'Objective reported' : 'Report objective done',
    message,
  };
}
