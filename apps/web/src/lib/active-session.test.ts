import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ActiveSessionResponse, FocusSession } from '@focusguard/contracts';
import {
  breakPhase,
  breakScheduleForSession,
  canReportTaskCompletion,
  isSessionId,
  plannedBreaksForSession,
  resumeHrefForActiveSession,
  sessionPath,
  sessionTimeline,
  taskCompletionView,
} from './active-session.ts';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SESSION_ID = '22222222-2222-4222-8222-222222222222';
const DEVICE_ID = '33333333-3333-4333-8333-333333333333';
const START = '2026-12-26T10:00:00.000Z';
const END = '2026-12-26T11:00:00.000Z';

function baseSession(overrides: Partial<FocusSession> = {}): FocusSession {
  return {
    id: SESSION_ID,
    goalId: null,
    goalTitle: 'Study database normalisation',
    activityType: 'study',
    activityTitle: 'Database normalisation',
    activityDescription: 'Revise 1NF, 2NF and 3NF',
    deviceId: DEVICE_ID,
    status: 'active',
    strictness: 'strict',
    completionMode: 'fixed_duration',
    maxDurationMinutes: null,
    breakPlan: null,
    durationMinutes: 60,
    startAt: START,
    scheduledEndAt: END,
    actualEndAt: null,
    taskCompletedAt: null,
    completedReason: null,
    createdAt: START,
    ...overrides,
  };
}

function activeResponse(session: FocusSession | null): ActiveSessionResponse {
  return {
    session,
    policy: null,
    signature: null,
    keyId: null,
    serverTime: START,
  };
}

describe('active session restoration', () => {
  it('resumes the original active session id and never invents a route for an ended or invalid session', () => {
    const href = resumeHrefForActiveSession(activeResponse(baseSession()));
    assert.equal(href, `/sessions/${SESSION_ID}`);
    assert.equal(href, sessionPath(SESSION_ID));

    // Navigating away/back and refreshing always resolves back to the same id.
    const returned = resumeHrefForActiveSession(activeResponse(baseSession({ goalTitle: 'Updated title' })));
    assert.equal(returned, href);

    // The server's status wins: completed, unlocked and configuring sessions are not resumed.
    assert.equal(resumeHrefForActiveSession(activeResponse(baseSession({ status: 'completed' }))), null);
    assert.equal(resumeHrefForActiveSession(activeResponse(baseSession({ status: 'unlocked' }))), null);
    assert.equal(resumeHrefForActiveSession(activeResponse(baseSession({ status: 'configuring' }))), null);
    assert.equal(resumeHrefForActiveSession(activeResponse(baseSession({ status: 'ready' }))), null);
    assert.equal(resumeHrefForActiveSession(activeResponse(null)), null);
    assert.equal(resumeHrefForActiveSession(null), null);
    assert.equal(resumeHrefForActiveSession(undefined), null);
    assert.equal(
      resumeHrefForActiveSession(activeResponse(baseSession({ id: 'not-a-uuid', status: 'active' }))),
      null,
    );
    assert.equal(isSessionId(SESSION_ID), true);
    assert.equal(isSessionId('not-a-uuid'), false);
    assert.equal(isSessionId(undefined), false);
  });

  it('keeps the countdown anchored to server timestamps across remounts and other pages', () => {
    const session = baseSession();
    const startMs = Date.parse(START);
    assert.equal(sessionTimeline(session, startMs).remainingSeconds, 3600);
    assert.equal(sessionTimeline(session, startMs).elapsedSeconds, 0);

    // Twenty minutes later, opening the session on another page or after a refresh
    // shows twenty minutes less, not a fresh timer.
    const twentyMinutesLater = startMs + 20 * 60_000;
    const firstView = sessionTimeline(session, twentyMinutesLater);
    const remountedView = sessionTimeline(session, twentyMinutesLater);
    assert.deepEqual(firstView, remountedView);
    assert.equal(firstView.remainingSeconds, 2400);
    assert.equal(firstView.elapsedSeconds, 1200);
    assert.equal(firstView.dueForFinalization, false);

    // At and after the server end time the timer is exhausted and finalization is due.
    const atEnd = sessionTimeline(session, Date.parse(END));
    assert.equal(atEnd.remainingSeconds, 0);
    assert.equal(atEnd.elapsedSeconds, 3600);
    assert.equal(atEnd.dueForFinalization, true);
    const afterEnd = sessionTimeline(session, Date.parse(END) + 5 * 60_000);
    assert.equal(afterEnd.remainingSeconds, 0);
    assert.equal(afterEnd.elapsedSeconds, 3600);
    assert.equal(afterEnd.dueForFinalization, true);

    // An already-finalized session carries no remaining time even if the browser
    // clock is earlier, and never asks to finalize again.
    const completed = sessionTimeline(baseSession({ status: 'completed' }), startMs + 60_000);
    assert.equal(completed.remainingSeconds, 0);
    assert.equal(completed.dueForFinalization, false);
  });

  it('restores planned breaks from the persisted session fields, unchanged by navigation', () => {
    const session = baseSession({ breakPlan: { focusMinutes: 20, breakMinutes: 5 } });
    const first = plannedBreaksForSession(session);
    const afterNavigation = plannedBreaksForSession({ ...session });
    assert.deepEqual(afterNavigation, first);
    assert.equal(first.length, 2);
    assert.deepEqual(first[0], {
      startAt: '2026-12-26T10:20:00.000Z',
      endAt: '2026-12-26T10:25:00.000Z',
    });
    assert.deepEqual(first[1], {
      startAt: '2026-12-26T10:45:00.000Z',
      endAt: '2026-12-26T10:50:00.000Z',
    });

    // No plan or missing committed timing means no scheduled breaks.
    assert.deepEqual(plannedBreaksForSession(baseSession()), []);
    assert.deepEqual(plannedBreaksForSession(baseSession({ startAt: null })), []);

    const beforeBreak = breakScheduleForSession(session, Date.parse('2026-12-26T10:10:00.000Z'));
    assert.equal(beforeBreak.activeBreak, null);
    assert.deepEqual(beforeBreak.nextBreak, first[0]);
    assert.deepEqual(beforeBreak.upcoming, first);

    const duringFirst = breakScheduleForSession(session, Date.parse('2026-12-26T10:22:00.000Z'));
    assert.deepEqual(duringFirst.activeBreak, first[0]);
    assert.deepEqual(duringFirst.nextBreak, first[1]);
    assert.deepEqual(duringFirst.upcoming, [first[1]]);
    assert.equal(breakPhase(first[0]!, Date.parse('2026-12-26T10:22:00.000Z')), 'active');

    const duringSecond = breakScheduleForSession(session, Date.parse('2026-12-26T10:47:00.000Z'));
    assert.deepEqual(duringSecond.activeBreak, first[1]);
    assert.equal(duringSecond.nextBreak, null);
    assert.equal(breakPhase(first[0]!, Date.parse('2026-12-26T10:47:00.000Z')), 'completed');

    const afterBreaks = breakScheduleForSession(session, Date.parse(END));
    assert.equal(afterBreaks.activeBreak, null);
    assert.equal(afterBreaks.nextBreak, null);
    assert.equal(afterBreaks.upcoming.length, 0);
  });

  it('restores persisted task-completion state and blocks duplicate reports', () => {
    const freshTask = baseSession({ completionMode: 'task_completion', maxDurationMinutes: 90 });
    assert.equal(canReportTaskCompletion(freshTask), true);
    const freshView = taskCompletionView(freshTask);
    assert.equal(freshView.isTaskMode, true);
    assert.equal(freshView.reported, false);
    assert.equal(freshView.canReport, true);
    assert.equal(freshView.buttonLabel, 'Report objective done');
    assert.equal(freshView.message, '');

    // A double click while the request is in flight is blocked.
    assert.equal(canReportTaskCompletion(freshTask, true), false);
    const busyView = taskCompletionView(freshTask, { busy: true });
    assert.equal(busyView.canReport, false);
    assert.equal(busyView.buttonLabel, 'Reporting...');

    // A combined session stays active after reporting; the persisted timestamp is
    // enough to restore the completed state after a refresh without a local cache.
    const reportedAt = '2026-12-26T10:12:00.000Z';
    const reportedCombined = baseSession({
      completionMode: 'combined',
      maxDurationMinutes: 90,
      taskCompletedAt: reportedAt,
    });
    assert.equal(canReportTaskCompletion(reportedCombined), false);
    const restoredView = taskCompletionView(reportedCombined);
    assert.equal(restoredView.reported, true);
    assert.equal(restoredView.reportedAt, reportedAt);
    assert.equal(restoredView.canReport, false);
    assert.equal(restoredView.buttonLabel, 'Objective reported');
    assert.match(restoredView.message, /Objective recorded/);

    // Ended sessions, fixed-duration sessions and missing devices cannot report.
    assert.equal(canReportTaskCompletion({ ...freshTask, status: 'completed' }), false);
    assert.equal(canReportTaskCompletion(baseSession({ completionMode: 'fixed_duration' })), false);
    assert.equal(canReportTaskCompletion({ ...freshTask, deviceId: null }), false);
    assert.equal(taskCompletionView(baseSession({ completionMode: 'fixed_duration' })).isTaskMode, false);
  });

  it('never consults browser storage to override server session state', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const guarded = new Proxy(
      {},
      {
        get() {
          throw new Error('localStorage must not be read for active session restoration');
        },
      },
    );
    Object.defineProperty(globalThis, 'localStorage', { value: guarded, configurable: true });
    try {
      const serverSession = baseSession({
        id: OTHER_SESSION_ID,
        status: 'completed',
        completionMode: 'combined',
        taskCompletedAt: null,
      });
      // A stale browser entry cannot make a completed session active or reportable.
      assert.equal(resumeHrefForActiveSession(activeResponse(serverSession)), null);
      assert.equal(canReportTaskCompletion(serverSession), false);
      assert.equal(taskCompletionView(serverSession).canReport, false);
      assert.equal(
        resumeHrefForActiveSession(activeResponse(baseSession({ id: OTHER_SESSION_ID }))),
        `/sessions/${OTHER_SESSION_ID}`,
      );
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});
