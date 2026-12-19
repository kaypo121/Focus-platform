'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { breakPlanLabel, type FocusSession, type SessionSummary } from '@focusguard/contracts';
import { statusLabel, statusTone, strictnessLabel } from '@/lib/labels';
import { COMPLETION_MODE_LABELS } from '@focusguard/contracts';
import { apiRequest } from '@/lib/api';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';
import { Countdown } from '@/components/countdown';

/**
 * Session detail / completion summary.
 *
 * Reads the server-authoritative session and its event-derived summary. The
 * countdown is derived from the committed end time, and the page re-checks the
 * server so a session that has just elapsed shows as completed.
 */
export default function SessionPage() {
  const authed = useRequireAuth();
  const params = useParams<{ id: string }>();
  const sessionId = params.id;

  const [session, setSession] = useState<FocusSession | null>(null);
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [taskBusy, setTaskBusy] = useState(false);
  const [taskMessage, setTaskMessage] = useState('');

  const load = useCallback(async () => {
    if (!sessionId) return;
    setError('');
    try {
      const [s, sum] = await Promise.all([
        apiRequest<FocusSession>(`/sessions/${sessionId}`),
        apiRequest<SessionSummary>(`/sessions/${sessionId}/summary`),
      ]);
      setSession(s);
      setSummary(sum);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!authed) return;
    void load();
    const id = window.setInterval(() => void load(), 20_000);
    return () => window.clearInterval(id);
  }, [authed, load]);

  if (!authed) return <AuthLoading />;

  if (loading) {
    return (
      <div className="empty">
        <span className="spinner" aria-label="Loading" />
      </div>
    );
  }

  if (!session) {
    return (
      <div className="stack">
        <h1>Session</h1>
        {error && <p className="error-text">{error}</p>}
        <div className="card empty">
          <p>This session could not be found.</p>
          <Link href="/history" className="button sm mt">
            Back to history
          </Link>
        </div>
      </div>
    );
  }

  const active = session.status === 'active';
  const taskMode = session.completionMode === 'task_completion' || session.completionMode === 'combined';

  async function reportTaskDone(): Promise<void> {
    if (!session?.deviceId) return;
    setTaskBusy(true);
    setError('');
    try {
      const result = await apiRequest<{ completed: boolean; message: string }>(`/sessions/${sessionId}/task-completion`, {
        method: 'POST',
        body: { deviceId: session.deviceId },
      });
      setTaskMessage(result.message);
      if (result.completed) await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setTaskBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="row between">
        <div>
          <h1>{session.goalTitle}</h1>
          <div className="row" style={{ gap: 8 }}>
            <span className={`pill ${session.strictness === 'strict' ? 'strict' : ''}`}>{strictnessLabel(session.strictness)}</span>
            <span className={`pill ${statusTone(session.status)}`}>{statusLabel(session.status)}</span>
            <span className="pill">{COMPLETION_MODE_LABELS[session.completionMode]}</span>
            <span className="muted small">{session.durationMinutes} minutes{session.breakPlan ? ` · ${breakPlanLabel(session.breakPlan)}` : ''}</span>
          </div>
        </div>
        <Link href="/history" className="button ghost sm">
          History
        </Link>
      </div>

      {error && <p className="error-text">{error}</p>}

      {active ? (
        <div className="card">
          <p className="label faint small">Remaining</p>
          <Countdown endAt={session.scheduledEndAt} />
          <p className="hint">
            Ends {session.scheduledEndAt ? new Date(session.scheduledEndAt).toLocaleString() : '—'}. You chose this
            end time, and everything opens again by itself.
            {session.strictness === 'strict' ? ' Strict: no pausing, shortening or editing.' : ''}
          </p>
          <p className="hint">
            Enforcement runs in the browser extension. Keep it enabled for protection to continue.
          </p>
          {taskMode && (
            <div className="mt">
              <button className="button primary" type="button" onClick={() => void reportTaskDone()} disabled={taskBusy || !session.deviceId}>
                {taskBusy ? 'Reporting...' : 'Report objective done'}
              </button>
              <p className="hint small">
                {session.completionMode === 'combined'
                  ? 'This session ends once at least half the committed time is served AND you report the objective done.'
                  : 'This session ends as soon as you report the objective done.'}
              </p>
              {taskMessage && <p className="success-text">{taskMessage}</p>}
            </div>
          )}
        </div>
      ) : (
        <div className="card">
          <p className="label faint small">Outcome</p>
          <h2 className="mb">
            {summary?.completionStatus === 'completed'
              ? 'Session completed'
              : summary?.completionStatus === 'unlocked'
                ? 'Ended early'
                : 'Session not finished'}
          </h2>
          <div className="grid grid-3">
            <div className="stat">
              <span className="label">Focused time</span>
              <span className="value">{formatDuration(summary?.focusedSeconds ?? 0)}</span>
              <span className="hint">Behavioural indicator</span>
            </div>
            <div className="stat">
              <span className="label">Pages set aside</span>
              <span className="value">{summary?.blocks ?? 0}</span>
            </div>
            <div className="stat">
              <span className="label">Overrides used</span>
              <span className="value">{summary?.overrides ?? 0}</span>
            </div>
          </div>
          {summary && summary.uncertain > 0 && (
            <p className="hint">{summary.uncertain} page decisions were uncertain and allowed with a prompt.</p>
          )}
        </div>
      )}

      <div className="card">
        <h2>Session details</h2>
        <div className="grid grid-2">
          <div>
            <p className="label faint small">Started</p>
            <p className="small">{session.startAt ? new Date(session.startAt).toLocaleString() : 'Not started'}</p>
          </div>
          <div>
            <p className="label faint small">Scheduled end</p>
            <p className="small">
              {session.scheduledEndAt ? new Date(session.scheduledEndAt).toLocaleString() : '—'}
            </p>
          </div>
          <div>
            <p className="label faint small">Actual end</p>
            <p className="small">{session.actualEndAt ? new Date(session.actualEndAt).toLocaleString() : '—'}</p>
          </div>
          <div>
            <p className="label faint small">Ended by</p>
            <p className="small">{session.completedReason ?? 'In progress'}</p>
          </div>
        </div>
      </div>

      {summary?.emergencyRelease && (
        <div className="card">
          <h2>You stopped early</h2>
          <p className="muted small">
            Reason: {summary.emergencyRelease.reasonCategory.replace(/_/g, ' ')} · stopped{' '}
            {new Date(summary.emergencyRelease.releasedAt).toLocaleString()}. Stopping early is part of your history, not a mark against you.
          </p>
        </div>
      )}

      {summary && summary.overrideLog.length > 0 && (
        <div className="card">
          <h2>Pages you opened anyway</h2>
          <p className="hint">
            Each time you said a page was part of your goal. If the same site keeps appearing, the classifier is
            probably wrong about it.
          </p>
          <ul className="list">
            {summary.overrideLog.map((item) => (
              <li key={`${item.at}-${item.domain}`}>
                <strong className="mono">{item.domain}</strong>
                <span className="muted small">{new Date(item.at).toLocaleTimeString()}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {summary && summary.behavioural.topBlockedDomains.length > 0 && (
        <div className="card">
          <h2>Sites set aside most</h2>
          <ul className="list">
            {summary.behavioural.topBlockedDomains.map((item) => (
              <li key={item.domain}>
                <strong className="mono">{item.domain}</strong>
                <span className="muted small">{item.count} blocks</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
