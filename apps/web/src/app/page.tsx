'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { ActiveSessionResponse, AnalyticsHistoryResponse, AnalyticsSummaryResponse, Device, SessionHistoryResponse } from '@focusguard/contracts';
import { apiRequest } from '@/lib/api';
import { useRequireAuth, AuthLoading } from '@/lib/require-auth';
import { SessionDial } from '@/components/countdown';
import { DayDots, Meter, Ring, RingsArt, WeekBars } from '@/components/visuals';

export default function DashboardPage() {
  const authed = useRequireAuth();
  const [active, setActive] = useState<ActiveSessionResponse | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [summary, setSummary] = useState<AnalyticsSummaryResponse | null>(null);
  const [history, setHistory] = useState<SessionHistoryResponse | null>(null);
  const [trend, setTrend] = useState<AnalyticsHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [a, d, s, h, t] = await Promise.all([
        apiRequest<ActiveSessionResponse>('/sessions/active'),
        apiRequest<{ devices: Device[] }>('/devices'),
        apiRequest<AnalyticsSummaryResponse>('/analytics/summary'),
        apiRequest<SessionHistoryResponse>('/sessions/history', { query: { limit: 5 } }),
        apiRequest<AnalyticsHistoryResponse>('/analytics/history'),
      ]);
      setTrend(t);
      setActive(a);
      setDevices(d.devices);
      setSummary(s);
      setHistory(h);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authed) void load();
  }, [authed, load]);

  if (!authed) return <AuthLoading />;

  const session = active?.session ?? null;
  const extension = devices.find((d) => d.type === 'chrome_extension' || d.type === 'edge_extension');
  const current = summary?.current;
  const weeks = [...(trend?.weeks ?? [])]
    .reverse()
    .map((w) => ({ label: new Date(w.weekStart).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), value: w.focusedSeconds }));

  return (
    <div className="stack">
      <div className="row between">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">Your focus at a glance.</p>
        </div>
        <button className="button sm" type="button" onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {error && <p className="error-text">{error}</p>}

      {/* Active session hero */}
      <div className="card hero">
        <RingsArt />
        {session ? (
          <div className="hero-body">
            <SessionDial endAt={session.scheduledEndAt} durationMinutes={session.durationMinutes} />
            <div>
              <p className="faint small">Current goal</p>
              <h2 className="hero-title">{session.goalTitle}</h2>
              <div className="row" style={{ gap: 8 }}>
                <span className={`pill ${session.strictness === 'strict' ? 'strict' : ''}`}>{session.strictness}</span>
                <span className="pill ok">{session.status}</span>
              </div>
              <p className="hint">Ends at {session.scheduledEndAt ? new Date(session.scheduledEndAt).toLocaleTimeString() : '—'}</p>
            </div>
          </div>
        ) : (
          <div className="hero-body">
            <Ring value={0} size={200} stroke={14}>
              <div className="dial-time">Ready</div>
              <div className="dial-sub">no session</div>
            </Ring>
            <div>
              <h2 className="hero-title">Pick one thing to work on.</h2>
              <p className="muted">Set a goal and a duration. The extension blocks pages that do not serve it.</p>
              <Link href="/sessions/new" className="button primary mt">
                Start a session
              </Link>
            </div>
          </div>
        )}
      </div>

      {/* Protection + quick stats */}
      <div className="grid grid-3">
        <div className="card stat">
          <span className="label">Protection</span>
          <span className="value">
            <span className={`pill ${extension?.enforcementStatus === 'ok' ? 'ok' : extension ? 'warn' : 'danger'}`}>
              {extension?.enforcementStatus ?? 'no device'}
            </span>
          </span>
          <span className="hint">{extension ? `Last seen ${extension.lastSeenAt ? new Date(extension.lastSeenAt).toLocaleString() : 'never'}` : 'Install the extension to enable protection.'}</span>
        </div>
        <div className="card stat">
          <span className="label">Focused this week</span>
          <span className="value">{formatDuration(current?.focusedSeconds ?? 0)}</span>
          <Meter value={weeklyGoalProgress(current?.focusedSeconds ?? 0)} tone="secondary" />
          <span className="hint">of a 10h reference. Behavioural indicator.</span>
        </div>
        <div className="card stat">
          <span className="label">Sessions completed</span>
          <span className="value">{current?.sessionsCompleted ?? 0}</span>
          <DayDots active={summary?.activeDays ?? 0} />
          <span className="hint">{summary?.activeDays ?? 0} of 7 days active</span>
        </div>
      </div>

      {/* Weekly trend */}
      {weeks.length > 0 && (
        <div className="card">
          <h2>Focused time by week</h2>
          <WeekBars data={weeks} />
        </div>
      )}

      {/* Recent sessions */}
      <div className="card">
        <div className="row between mb">
          <h2 className="mb">Recent sessions</h2>
          <Link href="/history" className="button ghost sm">
            View all
          </Link>
        </div>
        {history && history.items.length > 0 ? (
          <ul className="list">
            {history.items.map((item) => (
              <li key={item.id}>
                <div>
                  <strong>{item.goalTitle}</strong>
                  <span className="muted small"> · {item.durationMinutes} min · {item.strictness}</span>
                </div>
                <span className={`pill ${item.completionStatus === 'completed' ? 'ok' : item.completionStatus === 'unlocked' ? 'warn' : ''}`}>
                  {item.completionStatus}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty">No sessions yet.</div>
        )}
      </div>

      {/* Classifier quality */}
      {summary && (
        <div className="card">
          <h2>Classifier quality</h2>
          <div className="grid grid-3">
            <div className="stat">
              <span className="label">Uncertain rate</span>
              <span className="value">{pct(summary.classifier.uncertainRate)}</span>
              <Meter value={summary.classifier.uncertainRate} tone="warn" />
            </div>
            <div className="stat">
              <span className="label">Override rate</span>
              <span className="value">{pct(summary.classifier.overrideRate)}</span>
              <Meter value={summary.classifier.overrideRate} tone="secondary" />
            </div>
            <div className="stat">
              <span className="label">Avg latency</span>
              <span className="value">{Math.round(summary.classifier.avgLatencyMs)} ms</span>
            </div>
          </div>
          <p className="hint">These are operational metrics, not a productivity score.</p>
        </div>
      )}

      {loading && (
        <div className="empty">
          <span className="spinner" aria-label="Loading" />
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

function weeklyGoalProgress(seconds: number): number {
  return seconds / (10 * 3600);
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}